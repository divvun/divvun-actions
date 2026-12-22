import * as fs from "@std/fs"
import * as path from "@std/path"
import * as builder from "~/builder.ts"
import { BuildkitePipeline, CommandStep } from "~/builder/pipeline.ts"
import { phonesGroup } from "~/pipelines/divvun-runtime-phones.ts"
import * as targetModule from "~/target.ts"
import { assetFileName, assetStem } from "~/util/asset_name.ts"
import { GitHub } from "~/util/github.ts"
import { mobileRelease } from "~/util/mobile_packages.ts"
import { Tar, versionAsDev, Zip } from "~/util/shared.ts"
import { makeTempDir } from "~/util/temp.ts"
import { createSignedChecksums, release } from "~/util/hash.ts"

// Feature flags. Flip back to true when these flows are ready.
const PLAYGROUND_ENABLED = false
const MUSL_ENABLED = false

function isMuslEnabled(t: string): boolean {
  return MUSL_ENABLED || !t.includes("-musl")
}

// Main branch builds all targets for testing
const MAIN_TARGETS = [
  "aarch64-unknown-linux-musl",
  "x86_64-unknown-linux-musl",
  "x86_64-unknown-linux-gnu",
  "x86_64-pc-windows-msvc",
  "aarch64-apple-darwin",
  "x86_64-apple-darwin",
]

// The macOS that everything built for macOS runs on, LibreOffice's own minimum,
// as its extension links the library. Without it the C libraries inside are
// built for the build agent's macOS and later.
const MACOS_ENV = { MACOSX_DEPLOYMENT_TARGET: "11.0" }

// CLI release targets.
//
// The glibc Linux CLI is here, not just in MAIN_TARGETS, because publishing
// reads this list on every build — including dev-latest. While only the musl
// target named Linux and MUSL_ENABLED was false, main built a glibc CLI and
// then published nothing for Linux at all, so the Docker image could not move
// off v0.3.1 and kept a divvun-runtime from before pipelines ran in place.
const CLI_RELEASE_TARGETS = [
  // "aarch64-unknown-linux-musl",
  "x86_64-unknown-linux-musl",
  "x86_64-unknown-linux-gnu",
  "aarch64-apple-darwin",
  "x86_64-apple-darwin",
]

// Library release targets. Each artifact contains both the cdylib
// (.dylib/.so/.dll) and the staticlib (.a/.lib) for the target — consumers
// pick whichever they need. One for each kind of Mac, like every other target,
// rather than one for both: each is hundreds of megabytes, and what runs on both
// is made by joining the two with `lipo`.
const LIB_RELEASE_TARGETS = [
  "aarch64-apple-darwin",
  "x86_64-apple-darwin",
  "x86_64-pc-windows-msvc",
  "x86_64-unknown-linux-gnu",
]

// Playground release targets (just Apple Darwin for now)
const PLAYGROUND_RELEASE_TARGETS = [
  "aarch64-apple-darwin",
]

function command(input: CommandStep): CommandStep {
  return {
    ...input,
    plugins: [
      ...(input.plugins ?? []),
      `ssh://git@github.com/divvun/divvun-actions.git#${targetModule.gitHash}`,
    ],
  }
}

function os(target: string): string {
  if (target.includes("windows")) {
    return "windows"
  } else if (target.includes("apple")) {
    return "macos"
  } else if (target.includes("linux")) {
    return "linux"
  }

  throw new Error(`Unknown OS for target: ${target}`)
}

export async function pipelineDivvunRuntime() {
  // Use release targets if building a tag, otherwise main targets
  const isRelease = !!builder.env.tag?.match(/^v/)
  const isMainBranch = builder.env.branch === "main"
  const cliTargets = (isRelease ? CLI_RELEASE_TARGETS : MAIN_TARGETS).filter(
    isMuslEnabled,
  )
  const playgroundTargets = !PLAYGROUND_ENABLED
    ? []
    : (isRelease ? PLAYGROUND_RELEASE_TARGETS : MAIN_TARGETS).filter(
      isMuslEnabled,
    )

  // Load version from Cargo.toml
  const cargoTomlText = await Deno.readTextFile("Cargo.toml")
  // Grab the version with a regex because nothing in js land works.
  const versionMatch = cargoTomlText.match(/version\s*=\s*"(.*?)"/)
  const version = versionMatch?.[1]

  if (typeof version !== "string") {
    throw new Error("Could not determine version from Cargo.toml")
  }

  // The phone packages are released on their own, and their tag builds nothing
  // else.
  if (mobileRelease(builder.env.tag) != null) {
    const release: BuildkitePipeline = {
      steps: [phonesGroup(command, version)],
    }
    return release
  }

  const buildSteps: CommandStep[] = []

  for (const target of cliTargets) {
    const artifactName = `divvun-runtime${
      target.includes("windows") ? ".exe" : ""
    }`
    const targetFile = path.join("target", target, "release", artifactName)

    if (target.includes("apple")) {
      // macOS targets: Split into build and sign steps
      buildSteps.push(command({
        label: `${target} - Build`,
        key: `cli-build-${target}`,
        env: MACOS_ENV,
        command: [
          `rustup target add ${target}`,
          `./x build --target ${target}`,
          `mv ${targetFile} ./divvun-runtime-unsigned-${target}`,
          `buildkite-agent artifact upload divvun-runtime-unsigned-${target}`,
        ],
        agents: {
          queue: "macos",
        },
      }))

      buildSteps.push(command({
        label: `${target} - Sign`,
        command: [
          "echo '--- Downloading unsigned binary'",
          `buildkite-agent artifact download divvun-runtime-unsigned-${target} .`,
          "echo '--- Signing'",
          `divvun-actions run macos-sign ./divvun-runtime-unsigned-${target} '' ./playground/src-tauri/Entitlements.plist`,
          "echo '--- Uploading signed binary'",
          `mv ./divvun-runtime-unsigned-${target} ./divvun-runtime-${target}`,
          `buildkite-agent artifact upload divvun-runtime-${target}`,
        ],
        agents: {
          queue: "linux",
        },
        depends_on: `cli-build-${target}`,
      }))
    } else if (os(target) === "windows") {
      // Windows targets: Build and upload directly
      const llvmArch = target.includes("aarch64") ? "ARM64" : "x64"
      buildSteps.push(command({
        label: `build-${target}`,
        command: [
          `uv venv --python 3.12; uv pip install pyyaml setuptools; $$env:PATH = "$$PWD\\.venv\\Scripts;C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Tools\\Llvm\\${llvmArch}\\bin;C:\\MSYS2\\usr\\bin;" + $$env:PATH; .\\x.ps1 build --target ${target}; if ($$LASTEXITCODE -ne 0) { exit $$LASTEXITCODE }`,
          `Move-Item ${targetFile} .\\${artifactName}-${target}`,
          `buildkite-agent artifact upload ${artifactName}-${target}`,
        ],
        agents: {
          queue: "windows",
        },
      }))
    } else {
      // Linux targets: Build and upload directly
      buildSteps.push(command({
        label: `build-${target}`,
        command: [
          `./x build --target ${target}`,
          `mv ${targetFile} ./${artifactName}-${target}`,
          `buildkite-agent artifact upload ${artifactName}-${target}`,
        ],
        agents: {
          queue: target.includes("-musl") ? "alpine" : "linux",
        },
      }))
    }
  }

  // Library builds — always run for every lib target so failures are
  // surfaced on every build. Each archive lays out lib/ (cdylib + staticlib)
  // and include/ (headers) so consumers can drop the contents straight into a
  // sysroot-style prefix.
  const libBuildSteps: CommandStep[] = []

  for (const target of LIB_RELEASE_TARGETS) {
    const artifactName = `libdivvun_runtime-${target}.tar.xz`
    const stageDir = `libdivvun_runtime-${target}`

    if (target.includes("apple")) {
      libBuildSteps.push(command({
        label: `lib-build-${target}`,
        key: `lib-build-${target}`,
        env: MACOS_ENV,
        command: [
          `rustup target add ${target}`,
          `./x build-lib --target ${target}`,
          `mkdir -p ${stageDir}/lib ${stageDir}/include`,
          `cp target/${target}/release/libdivvun_runtime.dylib ${stageDir}/lib/`,
          `cp target/${target}/release/libdivvun_runtime.a ${stageDir}/lib/`,
          `cp bindings/c/divvun_runtime.h ${stageDir}/include/`,
          `tar -cJf ${artifactName} ${stageDir}`,
          `echo '--- ${artifactName} contents'`,
          `tar -tf ${artifactName}`,
          `buildkite-agent artifact upload ${artifactName}`,
        ],
        agents: { queue: "macos" },
      }))
    } else if (os(target) === "windows") {
      const llvmArch = target.includes("aarch64") ? "ARM64" : "x64"
      libBuildSteps.push(command({
        label: `lib-build-${target}`,
        key: `lib-build-${target}`,
        command: [
          `uv venv --python 3.12; uv pip install pyyaml setuptools; $$env:PATH = "$$PWD\\.venv\\Scripts;C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Tools\\Llvm\\${llvmArch}\\bin;C:\\MSYS2\\usr\\bin;" + $$env:PATH; .\\x.ps1 build-lib --target ${target}; if ($$LASTEXITCODE -ne 0) { exit $$LASTEXITCODE }`,
          `New-Item -ItemType Directory -Force -Path ${stageDir}/lib | Out-Null`,
          `New-Item -ItemType Directory -Force -Path ${stageDir}/include | Out-Null`,
          // Copy-Item failures are non-terminating in PowerShell, so a build
          // that left no libraries behind used to copy nothing, tar an empty
          // lib/, and publish that as a valid artifact -- consumers only found
          // out when their own link failed. The bash steps get this for free,
          // since Buildkite runs them under `set -e`. Check up front, dump the
          // output dir so the reason is in the log, and fail the step.
          `$$outDir = "target/${target}/release"; $$missing = @('divvun_runtime.dll', 'divvun_runtime.dll.lib', 'divvun_runtime.lib') | Where-Object { -not (Test-Path "$$outDir/$$_") }; if ($$missing) { Write-Host "--- build-lib produced no libraries; missing from $$outDir :"; $$missing | Write-Host; Write-Host "--- $$outDir contents"; Get-ChildItem $$outDir -ErrorAction SilentlyContinue | ForEach-Object Name | Write-Host; exit 1 }`,
          `Copy-Item -ErrorAction Stop target/${target}/release/divvun_runtime.dll ${stageDir}/lib/`,
          `Copy-Item -ErrorAction Stop target/${target}/release/divvun_runtime.dll.lib ${stageDir}/lib/`,
          `Copy-Item -ErrorAction Stop target/${target}/release/divvun_runtime.lib ${stageDir}/lib/`,
          `Copy-Item -ErrorAction Stop bindings/c/divvun_runtime.h ${stageDir}/include/`,
          `bsdtar -cJf ${artifactName} ${stageDir}`,
          `Write-Host '--- ${artifactName} contents'`,
          `bsdtar -tf ${artifactName}`,
          `buildkite-agent artifact upload ${artifactName}`,
        ],
        agents: { queue: "windows" },
      }))
    } else {
      libBuildSteps.push(command({
        label: `lib-build-${target}`,
        key: `lib-build-${target}`,
        command: [
          `./x build-lib --target ${target}`,
          `mkdir -p ${stageDir}/lib ${stageDir}/include`,
          `cp target/${target}/release/libdivvun_runtime.so ${stageDir}/lib/`,
          `cp target/${target}/release/libdivvun_runtime.a ${stageDir}/lib/`,
          `cp bindings/c/divvun_runtime.h ${stageDir}/include/`,
          `tar -cJf ${artifactName} ${stageDir}`,
          `echo '--- ${artifactName} contents'`,
          `tar -tf ${artifactName}`,
          `buildkite-agent artifact upload ${artifactName}`,
        ],
        agents: { queue: "linux" },
      }))
    }
  }

  const uiBuildSteps: CommandStep[] = []

  for (const target of playgroundTargets) {
    if (os(target) === "macos") {
      // macOS: Build and sign
      uiBuildSteps.push(command({
        label: `Playground (${target}) - Build`,
        key: `playground-build-${target}`,
        command: [
          "echo '--- Building UI'",
          `./x build-ui --target ${target}`,
          `cp -r "./target/${target}/release/bundle/macos/Divvun Runtime Playground.app" . 2>/dev/null || cp -r './target/release/bundle/macos/Divvun Runtime Playground.app' .`,
          "echo '--- Updating version'",
          `/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString ${version}" './Divvun Runtime Playground.app/Contents/Info.plist'`,
          "echo '--- Zipping unsigned app'",
          "ditto -c -k --keepParent './Divvun Runtime Playground.app' divvun-rt-playground-unsigned.zip",
          "buildkite-agent artifact upload divvun-rt-playground-unsigned.zip",
        ],
        agents: { queue: "macos" },
      }))

      // Step 2: Sign on Linux and create final artifact
      uiBuildSteps.push(command({
        label: `Playground (${target}) - Sign`,
        command: [
          "echo '--- Downloading unsigned app'",
          "buildkite-agent artifact download divvun-rt-playground-unsigned.zip .",
          "echo '--- Unzipping'",
          "unzip -q divvun-rt-playground-unsigned.zip",
          "echo '--- Signing'",
          `divvun-actions run macos-sign './Divvun Runtime Playground.app' '' ./playground/src-tauri/Entitlements.plist`,
          "echo '--- Creating final archive'",
          `bsdtar --gzip --options gzip:compression-level=9 -cf divvun-rt-playground-${target} './Divvun Runtime Playground.app'`,
          `buildkite-agent artifact upload divvun-rt-playground-${target}`,
        ],
        agents: { queue: "linux" },
        depends_on: `playground-build-${target}`,
      }))
    }

    if (os(target) === "windows") {
      const llvmArch = target.includes("aarch64") ? "ARM64" : "x64"
      uiBuildSteps.push(command({
        label: `Playground (${target}) - Build`,
        command: [
          `uv venv --python 3.12; uv pip install pyyaml setuptools; $$env:PATH = "$$PWD\\.venv\\Scripts;C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Tools\\Llvm\\${llvmArch}\\bin;C:\\MSYS2\\usr\\bin;" + $$env:PATH; echo '--- Building UI'; .\\x.ps1 build-ui --target ${target}; if ($$LASTEXITCODE -ne 0) { exit $$LASTEXITCODE }`,
          `copy ".\\playground\\src-tauri\\target\\${target}\\release\\bundle\\msi\\Divvun Runtime Playground.msi" .`,
          `ren "Divvun Runtime Playground.msi" "divvun-rt-playground-${target}.msi"`,
          `buildkite-agent artifact upload divvun-rt-playground-${target}.msi`,
        ],
        agents: { queue: "windows" },
      }))
    }

    if (os(target) === "linux") {
      uiBuildSteps.push(command({
        label: `Playground (${target}) - Build`,
        command: [
          "echo '--- Building UI'",
          `./x build-ui --target ${target}`,
          `cp ./target/${target}/release/bundle/appimage/*.AppImage ./divvun-rt-playground-${target}.AppImage`,
          `buildkite-agent artifact upload divvun-rt-playground-${target}.AppImage`,
        ],
        agents: { queue: "linux" },
      }))
    }
  }

  const groups: BuildkitePipeline["steps"] = [
    {
      group: "CLI",
      key: "cli",
      steps: buildSteps,
    },
    {
      group: "Libs",
      key: "lib",
      steps: libBuildSteps,
    },
  ]

  if (PLAYGROUND_ENABLED && uiBuildSteps.length > 0) {
    groups.push({
      group: "Playground",
      key: "playground",
      steps: uiBuildSteps,
    })
  }

  if (!isRelease) groups.push(phonesGroup(command, version))

  const pipeline: BuildkitePipeline = { steps: groups }

  if (isRelease || isMainBranch) {
    const publishDeps = ["cli", "lib"]
    if (PLAYGROUND_ENABLED && uiBuildSteps.length > 0) {
      publishDeps.push("playground")
    }
    pipeline.steps.push(
      command({
        label: `Publish (${isRelease ? "Release" : "Dev"})`,
        command: "divvun-actions run divvun-runtime-publish",
        agents: { queue: "linux" },
        depends_on: publishDeps,
      }),
    )
  }

  return pipeline
}

export async function runDivvunRuntimePublish() {
  const isRelease = !!builder.env.tag?.match(/^v/)
  const isMainBranch = builder.env.branch === "main"

  if (!isRelease && !isMainBranch) {
    throw new Error(
      "divvun-runtime-publish requires a version tag or main branch",
    )
  }

  if (!builder.env.repo) {
    throw new Error("No repo found, cannot publish")
  }

  // Resolve the publish version: tagged release uses the tag verbatim;
  // dev-latest derives a semver-compliant version from Cargo.toml + the build
  // timestamp + build number.
  let version: string
  if (isRelease) {
    version = builder.env.tag!
  } else {
    const cargoTomlText = await Deno.readTextFile("Cargo.toml")
    const versionMatch = cargoTomlText.match(/version\s*=\s*"(.*?)"/)
    const cargoVersion = versionMatch?.[1]
    if (typeof cargoVersion !== "string") {
      throw new Error("Could not determine version from Cargo.toml")
    }
    version = `v${
      versionAsDev(
        cargoVersion,
        builder.env.buildTimestamp,
        builder.env.buildNumber,
      )
    }`
  }

  const cliPublishTargets = CLI_RELEASE_TARGETS.filter(isMuslEnabled)
  const playgroundPublishTargets = PLAYGROUND_ENABLED
    ? PLAYGROUND_RELEASE_TARGETS.filter(isMuslEnabled)
    : []

  using tempDir = await makeTempDir()

  // Download CLI artifacts
  await Promise.all(
    cliPublishTargets.map((target) =>
      builder.downloadArtifacts(`divvun-runtime-${target}`, tempDir.path)
    ),
  )

  // Download playground artifacts
  await Promise.all(
    playgroundPublishTargets.map((target) => {
      if (os(target) === "linux") {
        return builder.downloadArtifacts(
          `divvun-rt-playground-${target}.AppImage`,
          tempDir.path,
        )
      }
      return builder.downloadArtifacts(
        `divvun-rt-playground-${target}`,
        tempDir.path,
      )
    }),
  )

  using archivePath = await makeTempDir({ prefix: "divvun-runtime-" })

  const allArtifacts: string[] = []

  // Move playground artifacts to archive path with version suffix.
  for (const target of playgroundPublishTargets) {
    if (os(target) === "linux") {
      const artifactName = `divvun-rt-playground-${target}.AppImage`
      const sourcePath = path.join(tempDir.path, artifactName)
      const destPath = path.join(
        archivePath.path,
        assetFileName("divvun-rt-playground", target, version, "AppImage"),
      )
      await fs.move(sourcePath, destPath, { overwrite: true })
      allArtifacts.push(destPath)
    } else {
      const artifactName = `divvun-rt-playground-${target}`
      const sourcePath = path.join(tempDir.path, artifactName)
      const destPath = path.join(
        archivePath.path,
        assetFileName("divvun-rt-playground", target, version, "tar.gz"),
      )
      await fs.move(sourcePath, destPath, { overwrite: true })
      allArtifacts.push(destPath)
    }
  }

  // Download libs and rename with version suffix.
  await Promise.all(
    LIB_RELEASE_TARGETS.map((target) =>
      builder.downloadArtifacts(
        `libdivvun_runtime-${target}.tar.xz`,
        tempDir.path,
      )
    ),
  )

  for (const target of LIB_RELEASE_TARGETS) {
    const srcName = `libdivvun_runtime-${target}.tar.xz`
    const destName = assetFileName(
      "libdivvun_runtime",
      target,
      version,
      "tar.xz",
    )
    const sourcePath = path.join(tempDir.path, srcName)
    const destPath = path.join(archivePath.path, destName)
    await fs.move(sourcePath, destPath, { overwrite: true })
    allArtifacts.push(destPath)
  }

  for (const target of cliPublishTargets) {
    const ext = target.includes("windows") ? "zip" : "tgz"
    const outPath = `${archivePath.path}/${
      assetFileName("divvun-runtime", target, version, ext)
    }`
    const inputPath = `${tempDir.path}/divvun-runtime-${target}${
      target.includes("windows") ? ".exe" : ""
    }`

    if (!target.includes("windows")) {
      await Deno.chmod(inputPath, 0o755)
    }

    const stagingDir = assetStem("divvun-runtime", target, version)
    await Deno.mkdir(stagingDir)
    await Deno.copyFile(
      inputPath,
      `${stagingDir}/divvun-runtime${target.includes("windows") ? ".exe" : ""}`,
    )

    if (target.includes("windows")) {
      await Zip.create([stagingDir], outPath)
    } else {
      await Tar.createFlatTgz([stagingDir], outPath)
    }

    allArtifacts.push(outPath)
  }

  // Create signed checksums for all artifacts
  await createSignedChecksums(
    allArtifacts.map((file) => path.basename(file)),
    await builder.ciKey(),
    release(builder.env, {
      tag: isRelease ? builder.env.tag! : "dev-latest",
      version,
    }),
    archivePath.path,
  )

  const gh = new GitHub(builder.env.repo)
  if (isRelease) {
    await gh.createRelease(
      builder.env.tag!,
      [`${archivePath.path}/*`],
      { latest: true },
    )
  } else {
    await gh.updateRelease(
      "dev-latest",
      [`${archivePath.path}/*`],
      { draft: false, prerelease: true, name: version },
    )
  }
}
