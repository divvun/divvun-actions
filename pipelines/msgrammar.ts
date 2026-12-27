import * as path from "@std/path"
import * as toml from "@std/toml"
import { parse as parseVersion } from "@std/semver"
import * as builder from "~/builder.ts"
import {
  bundleMsgrammar,
  MSGRAMMAR_BUILD_RECORD,
  MSGRAMMAR_PAYLOADS,
  MSGRAMMAR_PRODUCT,
  MSGRAMMAR_TARGET,
  msgrammarOuttoId,
  sha256,
} from "~/actions/msgrammar/bundle.ts"
import type { BuildkitePipeline, CommandStep } from "~/builder/pipeline.ts"
import { isNightly, nightlySteps } from "~/pipelines/msgrammar-nightly.ts"
import {
  WORD_PROFILES_PACKAGE,
  WORD_PROFILES_PUBLISH,
  wordProfilesSteps,
  workspaceLicense,
} from "~/pipelines/msgrammar-profiles.ts"
import * as targetModule from "~/target.ts"
import { assetStem, assetTarget } from "~/util/asset_name.ts"
import { GitHub } from "~/util/github.ts"
import {
  downloadArtifacts,
  publishRelease,
  versionInName,
} from "~/util/pahkat.ts"
import { uploadPahkatArtifact } from "~/util/pahkat_artifacts.ts"
import { versionAsDev } from "~/util/shared.ts"
import { makeTempDir } from "~/util/temp.ts"

const BUILD = `check-build-${MSGRAMMAR_TARGET}`
const PACKAGE = `installer-${MSGRAMMAR_TARGET}`
const INSTALLER = `${MSGRAMMAR_PRODUCT}_${assetTarget(MSGRAMMAR_TARGET)}.exe`
/** The GitHub release main's builds replace. */
const DEV_TAG = "dev-latest"

export function msgrammarReleaseMode(): "release" | "dev" | null {
  if (builder.env.pullRequest && builder.env.pullRequest !== "false") {
    return null
  }
  if (builder.env.tag) {
    if (!builder.env.tag.startsWith("v")) return null
    try {
      parseVersion(builder.env.tag.slice(1))
      return "release"
    } catch {
      return null
    }
  }
  return builder.env.branch === "main" ? "dev" : null
}

function command(input: CommandStep): CommandStep {
  return {
    ...input,
    plugins: [
      `ssh://git@github.com/divvun/divvun-actions.git#${targetModule.gitHash}`,
    ],
  }
}

export async function pipelineMsgrammar(): Promise<BuildkitePipeline> {
  const mode = msgrammarReleaseMode()
  if (mode === "dev" && isNightly()) return { steps: nightlySteps() }
  const steps: BuildkitePipeline["steps"] = [
    command({
      key: BUILD,
      label: "Windows x64: check, test, build",
      agents: { queue: "windows" },
      command: "pwsh -NoProfile -File scripts/buildkite.ps1",
      timeout_in_minutes: 45,
      // Two Windows containers share one host, and Cargo spawns a job per core
      // in each; running two builds at once exhausts memory.
      concurrency: 1,
      concurrency_group: "divvun-msproofing/windows-build",
      env: {
        CARGO_BUILD_JOBS: "4",
      },
    }),
    command({
      key: PACKAGE,
      label: `Windows x64: outto installer (${mode ? "signed" : "unsigned"})`,
      agents: { queue: "windows" },
      depends_on: BUILD,
      command: "divvun-actions run divvun-msproofing-installer",
      timeout_in_minutes: 30,
    }),
  ]
  if (mode) {
    steps.push(command({
      key: "publish",
      label: `Publish (${mode === "release" ? "Release" : "dev-latest"})`,
      agents: { queue: "linux" },
      depends_on: [BUILD, PACKAGE],
      command: "divvun-actions run divvun-msproofing-publish",
      concurrency: 1,
      concurrency_group: "divvun-msproofing/releases",
    }))
  }
  // There are no stable releases on Pahkat yet, so a tag publishes none.
  if (mode === "dev") {
    // The server refuses a package that depends on one it does not have.
    const profiles = await wordProfilesSteps(BUILD)
    steps.push(
      ...profiles,
      command({
        key: "pahkat-publish",
        label: "Publish on Pahkat (dev)",
        agents: { queue: "linux" },
        depends_on: profiles.length > 0
          ? ["publish", WORD_PROFILES_PUBLISH]
          : ["publish"],
        command: "divvun-actions run divvun-msproofing-pahkat-publish",
      }),
    )
  }
  return { steps }
}

export async function msgrammarVersion(): Promise<string> {
  const cargo = toml.parse(await Deno.readTextFile("Cargo.toml")) as {
    workspace: { package: { version: string } }
  }
  const base = cargo.workspace.package.version
  parseVersion(base)
  if (msgrammarReleaseMode() === "release") {
    const tagged = builder.env.tag!.slice(1)
    if (tagged !== base) {
      throw new Error(`Tag ${tagged} does not match Cargo version ${base}`)
    }
    return tagged
  }
  return versionAsDev(base, builder.env.buildTimestamp, builder.env.buildNumber)
}

export async function runMsgrammarInstaller() {
  const version = await msgrammarVersion()
  using downloaded = await makeTempDir({ prefix: "msgrammar-binaries-" })
  for (const name of [...MSGRAMMAR_PAYLOADS, MSGRAMMAR_BUILD_RECORD]) {
    await builder.exec("buildkite-agent", [
      "artifact",
      "download",
      // The path of an artifact, not of a file: Buildkite's has forward
      // slashes on Windows too, where path.join's has not.
      `target/${MSGRAMMAR_TARGET}/release/${name}`,
      downloaded.path,
      "--step",
      BUILD,
    ])
  }
  const signed = msgrammarReleaseMode() !== null
  const result = await bundleMsgrammar({
    version,
    payloadDir: path.join(
      downloaded.path,
      "target",
      MSGRAMMAR_TARGET,
      "release",
    ),
    outputPath: path.resolve(
      signed ? INSTALLER : INSTALLER.replace(".exe", ".UNSIGNED.exe"),
    ),
    signed,
  })
  if (msgrammarReleaseMode() === "dev") {
    await uploadPahkatArtifact(MSGRAMMAR_PRODUCT, result.installer, {
      name: `${MSGRAMMAR_PRODUCT}_${version}_windows.exe`,
      keep: true,
    })
  }
  for (const file of Object.values(result)) await builder.uploadArtifacts(file)
}

/** Publish the installer of this build of main on Pahkat's dev channel. */
export async function runMsgrammarPahkatPublish() {
  if (msgrammarReleaseMode() !== "dev") {
    throw new Error("Only a build of main is published on Pahkat, as dev")
  }
  using dir = await makeTempDir({ prefix: "msgrammar-pahkat-" })
  const artifacts = await downloadArtifacts(MSGRAMMAR_PRODUCT, [{
    name: "*_windows.exe",
    kind: "outto-windows",
    outtoId: await msgrammarOuttoId(),
    arch: ["x86_64"],
    // Windows 11, which its installer asks for too.
    minOsVersion: "10.0.22000",
  }], dir.path)
  await publishRelease({
    package: MSGRAMMAR_PRODUCT,
    version: versionInName(artifacts[0].path, MSGRAMMAR_PRODUCT),
    tag: DEV_TAG,
    metadata: {
      names: { en: "Divvun MS Office Proofing" },
      descriptions: {
        en:
          "Spelling and grammar checking in Microsoft Word for the languages whose proofing tools are installed",
      },
      authors: ["Divvun"],
      ...await workspaceLicense(),
      tags: ["cat:speller-engines"],
      dependencies: { [WORD_PROFILES_PACKAGE]: null },
    },
    artifacts,
  })
}

export async function verifyMsgrammarInstaller(
  artifacts: string,
  expectedVersion?: string,
): Promise<string> {
  const record = JSON.parse(
    await Deno.readTextFile(
      path.join(artifacts, INSTALLER.replace(".exe", ".build.json")),
    ),
  )
  if (
    record.signed !== true || record.commit !== builder.env.commit ||
    record.target !== MSGRAMMAR_TARGET ||
    (expectedVersion !== undefined && record.version !== expectedVersion)
  ) {
    throw new Error("Installer provenance does not match this signed build")
  }
  parseVersion(record.version)
  if (
    await sha256(path.join(artifacts, INSTALLER)) !== record.installer_sha256 ||
    await sha256(
        path.join(artifacts, INSTALLER.replace(".exe", ".outto.toml")),
      ) !== record.manifest_sha256
  ) {
    throw new Error("Installer or manifest checksum does not match provenance")
  }
  return record.version
}

export async function runMsgrammarPublish() {
  const mode = msgrammarReleaseMode()
  if (!mode || !builder.env.repo) {
    throw new Error(
      "divvun-msproofing publication requires main or a version tag, outside a pull request",
    )
  }
  const expectedVersion = mode === "release"
    ? await msgrammarVersion()
    : undefined
  using artifacts = await makeTempDir({ prefix: "msgrammar-publish-" })
  const names = [
    INSTALLER,
    INSTALLER.replace(".exe", ".outto.toml"),
    INSTALLER.replace(".exe", ".build.json"),
  ]
  for (const name of names) {
    await builder.exec("buildkite-agent", [
      "artifact",
      "download",
      name,
      artifacts.path,
      "--step",
      PACKAGE,
    ])
  }
  const version = await verifyMsgrammarInstaller(
    artifacts.path,
    expectedVersion,
  )
  const releaseStem = assetStem(MSGRAMMAR_PRODUCT, MSGRAMMAR_TARGET, version)
  const files: string[] = []
  for (const name of names) {
    const destination = path.join(
      artifacts.path,
      name.replace(INSTALLER.slice(0, -4), releaseStem),
    )
    await Deno.rename(path.join(artifacts.path, name), destination)
    files.push(destination)
  }
  const sums = path.join(artifacts.path, "SHA256SUMS")
  await Deno.writeTextFile(
    sums,
    (await Promise.all(
      files.map(async (file) =>
        `${await sha256(file)}  ${path.basename(file)}`
      ),
    )).join("\n") + "\n",
  )
  files.push(sums)
  const gh = new GitHub(builder.env.repo)
  if (mode === "release") {
    const prerelease = (parseVersion(version).prerelease?.length ?? 0) > 0
    await gh.createRelease(builder.env.tag!, files, {
      latest: !prerelease,
      prerelease,
      name: `v${version}`,
    })
  } else {
    await gh.updateRelease(DEV_TAG, files, {
      draft: false,
      prerelease: true,
      name: `v${version}`,
    })
  }
}
