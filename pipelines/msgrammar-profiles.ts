// The profiles by which Divvun MS Office Proofing knows the builds of Word, a
// Pahkat package of their own, so that a new Word needs no new add-in.
//
// The add-in reads the file from a folder that anybody may be able to write
// to, and takes it only with the CI key's signature beside it, for a release
// whose tag begins with word-profiles/. So it is signed twice: here, as the
// file, and by publishRelease, as the package. docs/spec/proofing.md in the
// add-in's repository says what it checks, proofing.profile-file.

import * as path from "@std/path"
import * as toml from "@std/toml"
import { makeOuttoInstaller, windowsOuttoSigning } from "~/actions/outto/lib.ts"
import * as builder from "~/builder.ts"
import type { CommandOptions } from "~/builder/buildkite/mod.ts"
import type { CommandStep } from "~/builder/pipeline.ts"
import { command, requirePublishedOutto } from "~/pipelines/system-speller.ts"
import * as targetModule from "~/target.ts"
import { ExpectedError } from "~/util/error.ts"
import { createSignedChecksums, release } from "~/util/hash.ts"
import logger from "~/util/log.ts"
import { OuttoBuilder } from "~/util/outto.ts"
import {
  downloadArtifacts,
  latestDevRelease,
  type Metadata,
  PAHKAT_REPOSITORY,
  publishRelease,
  versionInName,
} from "~/util/pahkat.ts"
import { uploadPahkatArtifact } from "~/util/pahkat_artifacts.ts"
import { versionAsDev } from "~/util/shared.ts"
import { makeTempDir } from "~/util/temp.ts"

const PACKAGE_ID = "msproofing-word-profiles"
/** Its name in full, by which the add-in's package depends on it. */
export const WORD_PROFILES_PACKAGE = `${PAHKAT_REPOSITORY}/${PACKAGE_ID}`
/** The key of the step that publishes them. */
export const WORD_PROFILES_PUBLISH = "word-profiles-publish"
const OUTTO_ID = "no.divvun.msproofing.word-profiles"
/** What the signature says, which the add-in looks for. */
const TAG = "word-profiles/dev-latest"
const PROFILES = "word-profiles.json"
const FILES = [PROFILES, "BLAKE3SUMS", "BLAKE3SUMS.minisig"]
/** The directory the signed files are uploaded under. */
const SIGNED = "word-profiles"

/** The version the repository gives its profiles, raised when any changes. */
async function edition(): Promise<string> {
  const text = await Deno.readTextFile("profiles/edition.json")
  return (JSON.parse(text) as { version: string }).version
}

/** This build's version of them. Every step of a build gets the same one. */
async function version(): Promise<string> {
  const { buildTimestamp, buildNumber } = builder.env
  return versionAsDev(await edition(), buildTimestamp, buildNumber)
}

/**
 * Whether the server has this edition of the profiles. If it cannot be asked,
 * they are published again, which changes nothing for the add-in.
 */
async function isPublished(): Promise<boolean> {
  try {
    const latest = await latestDevRelease(
      WORD_PROFILES_PACKAGE,
      "windows",
      "x86_64",
    )
    return latest?.version.split(/[-+]/, 1)[0] === await edition()
  } catch (e) {
    logger.warning(`Cannot tell which profiles of Word are published: ${e}`)
    return false
  }
}

/** The steps that publish the profiles, once `after` has run, if need be. */
export async function wordProfilesSteps(after: string): Promise<CommandStep[]> {
  if (await isPublished()) return []
  return [
    command({
      key: "word-profiles-sign",
      label: `Word's profiles ${await edition()}: make and sign`,
      agents: { queue: "linux" },
      depends_on: after,
      command: "divvun-actions run word-profiles-sign",
    }),
    command({
      key: "word-profiles-installer",
      label: "Word's profiles: installer (signed)",
      agents: { queue: "windows" },
      depends_on: "word-profiles-sign",
      command: "divvun-actions run word-profiles-installer",
    }),
    command({
      key: WORD_PROFILES_PUBLISH,
      label: "Word's profiles: publish on Pahkat",
      agents: { queue: "linux" },
      depends_on: "word-profiles-installer",
      command: "divvun-actions run word-profiles-publish",
    }),
  ]
}

/** Run the repository's own tool, which makes the profiles and their file. */
export async function profileTool(
  args: string[],
  options?: CommandOptions,
): Promise<void> {
  await builder.exec("cargo", [
    "run",
    "--release",
    "--locked",
    "-p",
    "divvun-msproofing-profile",
    "--",
    ...args,
  ], options)
}

/**
 * Make the file of every profile in the repository and sign it, and read it
 * back as the add-in will.
 */
export async function runWordProfilesSign() {
  using dir = await makeTempDir({ prefix: "word-profiles-" })
  const signed = path.join(dir.path, SIGNED)
  await Deno.mkdir(signed)
  const dev = await version()
  await profileTool(["bundle", signed, dev])
  await createSignedChecksums(
    [PROFILES],
    await builder.ciKey(),
    release(builder.env, { tag: TAG, version: dev }),
    signed,
  )
  await profileTool(["verify", signed])
  for (const file of FILES) {
    await builder.uploadArtifacts(`${SIGNED}/${file}`, { cwd: dir.path })
  }
}

/** The manifest of the installer that packages the signed files in `stage`. */
export function wordProfilesManifest(
  stage: string,
  version: string,
): OuttoBuilder {
  const installer = new OuttoBuilder(stage, "windows")
    .id(OUTTO_ID)
    .name("Divvun MS Office Proofing: Word versions")
    .version(version)
    .publisher("Divvun")
    .url("https://divvun.no/")
    .privileges("admin")
    .architecture("any")
    .defaultDir("#{commonappdata}/Divvun/WordProfiles")
    .upgradePolicy("overwrite")
    // Word reads the files once, when it starts, and has them open only then.
    .restartManager(false)
    .removeAppDirOnUninstall(true)
  for (const source of FILES) {
    installer.file({ source, dest: "#{app}", overwrite: "always" })
  }
  return installer
}

export async function runWordProfilesInstaller() {
  await requirePublishedOutto()
  const dev = await version()
  using stage = await makeTempDir({ prefix: "word-profiles-outto-" })
  await builder.downloadArtifacts(`${SIGNED}/*`, stage.path)
  const sourceDir = path.join(stage.path, SIGNED)
  const configPath = path.join(sourceDir, "outto.toml")
  await wordProfilesManifest(sourceDir, dev).write(configPath)
  const installer = await makeOuttoInstaller({
    configPath,
    sourceDir,
    outputPath: path.resolve(`${PACKAGE_ID}_${dev}_noarch-windows.exe`),
    target: "windows",
    ...windowsOuttoSigning(
      path.join(targetModule.projectPath, "bin/divvun-actions.bat"),
    ),
  })
  await builder.exec("rsigncode", ["verify", "--in", installer.path])
  await uploadPahkatArtifact(PACKAGE_ID, installer.path)
}

/** The licence Cargo.toml gives the workspace, which Pahkat asks for. */
export async function workspaceLicense(): Promise<Pick<Metadata, "license">> {
  const { workspace } = toml.parse(await Deno.readTextFile("Cargo.toml")) as {
    workspace: { package: { license?: string } }
  }
  const license = workspace.package.license
  if (!license) {
    throw ExpectedError.create(
      "Cargo.toml's workspace.package has no license, and a Pahkat package needs one",
    )
  }
  return { license }
}

export async function runWordProfilesPublish() {
  using dir = await makeTempDir({ prefix: "word-profiles-pahkat-" })
  const artifacts = await downloadArtifacts(PACKAGE_ID, [{
    name: "*_noarch-windows.exe",
    kind: "outto-windows",
    outtoId: OUTTO_ID,
  }], dir.path)
  await publishRelease({
    package: PACKAGE_ID,
    version: versionInName(artifacts[0].path, PACKAGE_ID),
    tag: TAG,
    metadata: {
      names: { en: "Divvun MS Office Proofing: Word versions" },
      descriptions: {
        en:
          "Lets Divvun's proofing in Microsoft Word work in new versions of Word",
      },
      authors: ["Divvun"],
      ...await workspaceLicense(),
      tags: ["cat:speller-engines"],
    },
    artifacts,
  })
}
