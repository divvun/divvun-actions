import * as path from "@std/path"
import * as toml from "@std/toml"
import * as builder from "~/builder.ts"
import { BuildkitePipeline, CommandStep } from "~/builder/pipeline.ts"
import { versions } from "~/docker/versions.ts"
import * as targetModule from "~/target.ts"
import { assetFileName, assetStem } from "~/util/asset_name.ts"
import { GitHub } from "~/util/github.ts"
import { createSignedChecksums, release } from "~/util/hash.ts"
import { downloadBinary, downloadBinaryCmd } from "~/util/artifact_download.ts"
import { Tar, versionAsDev, Zip } from "~/util/shared.ts"
import { makeTempDir } from "~/util/temp.ts"

// What outto is built, tested and signed for. outto only ships for desktop.
const MACOS_TARGETS = ["aarch64-apple-darwin", "x86_64-apple-darwin"]
const TARGETS = ["x86_64-pc-windows-msvc", ...MACOS_TARGETS]

/**
 * Both macOS targets' binaries joined into one. An installer, its inner app
 * and its uninstaller are copies of the outto that made them, so this is the
 * one to make installers with that start on every Mac. `outto build --pkg`
 * makes packages for one architecture and needs that one's own archive.
 */
const UNIVERSAL_TARGET = "universal-apple-darwin"

// All four binaries form the toolkit: `outto` is the build CLI, the other
// three are payloads it embeds into installers it generates.
const BINARIES = ["outto", "outto-gui", "outto-uninstall"] as const
const PLATFORM_BINARY = {
  windows: "outto-sfx",
  macos: "outto-sfx-macos",
} as const

function command(input: CommandStep): CommandStep {
  return {
    ...input,
    plugins: [
      ...(input.plugins ?? []),
      `ssh://git@github.com/divvun/divvun-actions.git#${targetModule.gitHash}`,
    ],
  }
}

function queue(target: string): string {
  if (target.includes("windows")) return "windows"
  if (target.includes("apple")) return "macos"
  throw new Error(`Unknown queue for target: ${target}`)
}

function binariesFor(target: string): readonly string[] {
  const sfx = target.includes("windows")
    ? PLATFORM_BINARY.windows
    : PLATFORM_BINARY.macos
  return [...BINARIES, sfx]
}

function binaryPath(target: string, name: string): string {
  const ext = target.includes("windows") ? ".exe" : ""
  return `target/${target}/release/${name}${ext}`
}

/**
 * The arguments of the `rcodesign` that joins one of the macOS targets'
 * binaries, found under `dir`, into a universal one at `output`. It copies
 * each architecture's whole, signature included, so what was signed and
 * notarised for one stays so.
 */
function joinArgs(name: string, dir: string, output: string): string[] {
  return [
    "macho-universal-create",
    "--output",
    output,
    ...MACOS_TARGETS.map((target) => path.join(dir, binaryPath(target, name))),
  ]
}

/** Whether `name` goes in an archive's bin/ or, a helper of outto's, libexec/. */
function archiveDir(name: string): "bin" | "libexec" {
  return name === "outto" ? "bin" : "libexec"
}

/**
 * Make an installer with the universal binaries, and install, update and
 * uninstall with it on this architecture and, under Rosetta, on Intel.
 */
function createUniversalCheckStep(): CommandStep {
  const toolkit = `target/${UNIVERSAL_TARGET}/toolkit`
  const names = binariesFor(UNIVERSAL_TARGET)
  return command({
    key: `check-${UNIVERSAL_TARGET}`,
    label: "Install, update and uninstall",
    agents: { queue: "macos" },
    command: [
      ...MACOS_TARGETS.flatMap((target) =>
        names.map((name) => downloadBinaryCmd(binaryPath(target, name)))
      ),
      `mkdir -p ${toolkit}/bin ${toolkit}/libexec`,
      ...names.flatMap((name) => {
        const output = `${toolkit}/${archiveDir(name)}/${name}`
        return [
          `rcodesign ${joinArgs(name, ".", output).join(" ")}`,
          `chmod +x ${output}`,
        ]
      }),
      `scripts/check-macos-installer.sh ${toolkit} arm64 x86_64`,
    ],
    depends_on: MACOS_TARGETS.map((target) => `build-${target}`),
  })
}

function createSignStep(
  target: string,
  buildKey: string,
): CommandStep {
  const isWindows = target.includes("windows")
  const names = binariesFor(target)

  const steps: string[] = []
  for (const name of names) {
    // Same helper the upload uses, so the two cannot drift. Buildkite records
    // artifact paths with forward slashes whichever agent uploaded them, so a
    // Windows target is not a reason to build a backslash path here.
    const src = binaryPath(target, name)
    const signed = `signed/${src}`
    const signCmd = isWindows
      ? `divvun-actions sign ${src}`
      : `divvun-actions run macos-sign ${src}`

    steps.push(
      `echo '--- Downloading ${name} (unsigned)'`,
      downloadBinaryCmd(src),
      `echo '--- Signing ${name}'`,
      signCmd,
      `mkdir -p signed/target/${target}/release`,
      `mv ${src} ${signed}`,
      `buildkite-agent artifact upload ${signed}`,
    )
  }

  return command({
    key: `sign-${target}`,
    label: "Sign",
    agents: { queue: "linux" },
    command: steps,
    depends_on: buildKey,
  })
}

// outto compiles this in as the version its binaries report.
const BUILD_VERSION_ENV = "OUTTO_BUILD_VERSION"

export async function pipelineOutto(): Promise<BuildkitePipeline> {
  const isRelease = builder.env.tag?.match(/^v/)
  const isMainBranch = builder.env.branch === "main"
  const env = { [BUILD_VERSION_ENV]: await outtoBuildVersion() }

  const steps: BuildkitePipeline["steps"] = []
  const publishDependKeys: string[] = []

  for (const target of TARGETS) {
    const isWindows = target.includes("windows")
    const buildKey = `build-${target}`
    const groupSteps: CommandStep[] = []

    // outto requires nightly + -Zbuild-std=std because [profile.release]
    // sets panic = "immediate-abort". The Windows image has only the nightly
    // that docker/versions.ts pins, and the macOS agents one they call nightly.
    const nightly = isWindows ? versions.rustNightly : "nightly"
    const buildCmd =
      `cargo +${nightly} build --release --workspace -Zbuild-std=std --target ${target}`

    const uploadCmds = binariesFor(target).map((name) =>
      `buildkite-agent artifact upload ${binaryPath(target, name)}`
    )

    if (isWindows) {
      // Images from before 24 December 2026 have another nightly.
      const installCmd =
        `rustup toolchain install ${nightly} --component rust-src --no-self-update`
      groupSteps.push(command({
        key: buildKey,
        label: "Build",
        command: [installCmd, buildCmd, ...uploadCmds],
        agents: { queue: queue(target) },
        env,
      }))

      // outto-core is platform-neutral; outto-windows admin tests are
      // marked #[ignore] and skipped here.
      groupSteps.push(command({
        key: `test-${target}`,
        label: "Test",
        command: [
          installCmd,
          `cargo +${nightly} test -p outto-core`,
          `cargo +${nightly} test -p outto-windows`,
        ],
        agents: { queue: queue(target) },
        depends_on: buildKey,
      }))
    } else {
      groupSteps.push(command({
        key: buildKey,
        label: "Build",
        command: [buildCmd, ...uploadCmds],
        agents: { queue: queue(target) },
        env,
      }))

      // The agents are Apple silicon and run Intel's tests under Rosetta.
      groupSteps.push(command({
        key: `test-${target}`,
        label: "Test",
        command: [
          `rustup target add --toolchain nightly ${target}`,
          `cargo +nightly test --target ${target} -p outto-core -p outto-macos -p outto-cli`,
        ],
        agents: { queue: queue(target) },
        depends_on: buildKey,
      }))
    }

    if (isRelease || isMainBranch) {
      publishDependKeys.push(`sign-${target}`)
      groupSteps.push(createSignStep(target, buildKey))
    }

    steps.push({
      group: target,
      steps: groupSteps,
    })
  }

  steps.push({
    group: UNIVERSAL_TARGET,
    steps: [createUniversalCheckStep()],
  })

  if (isRelease || isMainBranch) {
    publishDependKeys.push(`check-${UNIVERSAL_TARGET}`)
    steps.push(
      command({
        label: `Publish (${isRelease ? "Release" : "Dev"})`,
        command: "divvun-actions run outto-publish",
        agents: { queue: "linux" },
        depends_on: publishDependKeys,
        env,
      }),
    )
  }

  return { steps }
}

// Resolve a crate's version, following `version.workspace = true` inheritance
// to the workspace root Cargo.toml's [workspace.package].
async function readCrateVersion(crateTomlPath: string): Promise<string> {
  // deno-lint-ignore no-explicit-any
  const crate = toml.parse(await Deno.readTextFile(crateTomlPath)) as any
  const version = crate?.package?.version
  if (typeof version === "string") {
    return version
  }
  if (version?.workspace === true) {
    // deno-lint-ignore no-explicit-any
    const root = toml.parse(await Deno.readTextFile("Cargo.toml")) as any
    const workspaceVersion = root?.workspace?.package?.version
    if (typeof workspaceVersion === "string") {
      return workspaceVersion
    }
  }
  throw new Error(`Could not determine version from ${crateTomlPath}`)
}

/**
 * The version of this build's binaries: a release's tag without its `v`,
 * else the crate version as a dev version,
 * `0.1.0-dev.<timestamp>+build.<n>`. The pipeline works it out once, so
 * that the binaries the build steps compile and the archive names the
 * publish step gives them agree.
 */
async function outtoBuildVersion(): Promise<string> {
  if (builder.env.tag?.match(/^v/)) {
    return builder.env.tag.slice(1)
  }
  return versionAsDev(
    await readCrateVersion("crates/cli/Cargo.toml"),
    builder.env.buildTimestamp,
    builder.env.buildNumber,
  )
}

export async function runOuttoPublish() {
  const isRelease = builder.env.tag?.match(/^v/)
  const isMainBranch = builder.env.branch === "main"

  if (!isRelease && !isMainBranch) {
    throw new Error("outto-publish requires a version tag or main branch")
  }

  if (!builder.env.repo) {
    throw new Error("No repo found, cannot publish")
  }

  using tempDir = await makeTempDir()

  // Fetch every signed binary for every target, from signed/target/...
  for (const target of TARGETS) {
    for (const name of binariesFor(target)) {
      await downloadBinary(`signed/${binaryPath(target, name)}`, tempDir.path)
    }
  }

  // Version comes from crates/cli/Cargo.toml — that's the publishable CLI.
  // A dev build's is the one the pipeline compiled into its binaries.
  let version: string
  if (isRelease) {
    version = builder.env.tag!
  } else {
    version = Deno.env.get(BUILD_VERSION_ENV) ?? await outtoBuildVersion()
  }

  const signedDir = path.join(tempDir.path, "signed")
  for (const name of binariesFor(UNIVERSAL_TARGET)) {
    const output = path.join(signedDir, binaryPath(UNIVERSAL_TARGET, name))
    await Deno.mkdir(path.dirname(output), { recursive: true })
    await builder.exec("rcodesign", joinArgs(name, signedDir, output))
  }

  using archivePath = await makeTempDir({ prefix: "outto-" })
  const allArtifacts: string[] = []

  for (const target of [...TARGETS, UNIVERSAL_TARGET]) {
    const isWindows = target.includes("windows")
    const ext = isWindows ? ".exe" : ""
    const names = binariesFor(target)

    // Mirror the build-release script layout: outto in bin/, runtime
    // helpers in libexec/. Consumers can drop this into a system PATH.
    const stagingDir = assetStem("outto", target, version)
    await Deno.mkdir(path.join(stagingDir, "bin"), { recursive: true })
    await Deno.mkdir(path.join(stagingDir, "libexec"), { recursive: true })

    for (const name of names) {
      const src = path.join(signedDir, binaryPath(target, name))

      if (!isWindows) {
        await Deno.chmod(src, 0o755)
      }

      const dest = path.join(stagingDir, archiveDir(name), `${name}${ext}`)

      await Deno.copyFile(src, dest)
    }

    const archiveExt = isWindows ? "zip" : "tgz"
    const outPath = path.join(
      archivePath.path,
      assetFileName("outto", target, version, archiveExt),
    )

    if (isWindows) {
      await Zip.create([stagingDir], outPath)
    } else {
      await Tar.createFlatTgz([stagingDir], outPath)
    }

    allArtifacts.push(outPath)
  }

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
      { draft: false, prerelease: true, name: `v${version}` },
    )
  }
}
