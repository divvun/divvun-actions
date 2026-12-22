// What the pipelines of WinDivvun and MacDivvun, the programs that give
// Windows and macOS their spell checking, have in common: what version a
// build is, and how it is published.
//
// Every build makes the installer. A trusted one also signs it and publishes
// it, on GitHub and as a Pahkat package, whose channel is told by the version
// alone:
//
//   main            2.0.0-dev.<time>+build.<n>   dev, and dev-latest on GitHub
//   v2.0.0-beta.1   2.0.0-beta.1                 testing, a GitHub prerelease
//   v2.0.0          2.0.0                        stable, which everybody gets
//
// Neither program can be tried on CI's machines as its users run it, so a
// version is tried from dev or testing, which reach only those who ask for
// them (`pahkat install main/windivvun --channel testing`), before it is
// tagged as stable.

import * as path from "@std/path"
import * as toml from "@std/toml"
import { requireOutto } from "~/actions/outto/lib.ts"
import * as builder from "~/builder.ts"
import type { CommandStep } from "~/builder/pipeline.ts"
import * as target from "~/target.ts"
import { ExpectedError } from "~/util/error.ts"
import { GitHub } from "~/util/github.ts"
import { createSignedChecksums, release } from "~/util/hash.ts"
import {
  type Arch,
  type Artifact,
  type ArtifactKind,
  downloadArtifacts,
  isPahkatVersion,
  type Metadata,
  type PahkatRelease,
  publishRelease,
  versionInName,
} from "~/util/pahkat.ts"
import { uploadPahkatArtifact } from "~/util/pahkat_artifacts.ts"
import { versionAsDev } from "~/util/shared.ts"
import { makeTempDir } from "~/util/temp.ts"
import {
  isTrustedReleaseContext,
  isTrustedTag,
  trustedReleaseMode,
} from "~/util/trusted_context.ts"

/** The GitHub release main's builds replace. */
const DEV_TAG = "dev-latest"

export type SystemSpeller = {
  /**
   * Its package in Pahkat's main. It is the old index's id, by which Pahkat's
   * upgrade job finds what replaces an old install.
   */
  id: string
  name: string
  description: string
  kind: Exclude<ArtifactKind, "box">
  arch: Arch[]
  /** Its installer is named `<id>_<version>_<ending>`. */
  ending: "windows.exe" | "macos.app.zip"
  /** Its installer's outto manifest, in the repository. */
  manifest: string
  /** The version its sources give. */
  version: () => Promise<string>
  license: () => Promise<Pick<Metadata, "license" | "licenseUrl">>
}

/** `input` with the divvun-actions plugin, at this build's own commit. */
export function command(input: CommandStep): CommandStep {
  return {
    ...input,
    plugins: [
      ...(input.plugins ?? []),
      `ssh://git@github.com/divvun/divvun-actions.git#${target.gitHash}`,
    ],
  }
}

/** Whether this build may sign, and so make an installer to publish. */
export function signs(): boolean {
  return isTrustedReleaseContext(builder.env)
}

/**
 * Refuse an outto that is too old, and, for an installer to publish, one built
 * by hand. That has no build number to tell its age by, so `requireOutto` lets
 * it through.
 */
export async function requirePublishedOutto(): Promise<void> {
  await requireOutto()
  if (!signs()) return
  const version = (await builder.output("outto", ["--version"])).stdout.trim()
  if (!/\+build\.\d+$/.test(version)) {
    throw ExpectedError.create(
      `This agent has ${version}, which has no build number, so it was built ` +
        `by hand. An installer to publish has to be made with a build from ` +
        `outto's dev-latest release`,
    )
  }
}

/**
 * The version of this build: a release tag's, which has to be of the version
 * the sources give, or else a dev version. Every step of a build gets the
 * same one.
 */
export async function buildVersion(speller: SystemSpeller): Promise<string> {
  const sources = await speller.version()
  const { tag, buildTimestamp, buildNumber } = builder.env
  if (!isTrustedTag(builder.env)) {
    return versionAsDev(sources, buildTimestamp, buildNumber)
  }
  const version = tag!.replace(/^v/, "")
  const base = (version: string) => version.split(/[-+]/, 1)[0]
  if (!isPahkatVersion(version) || base(version) !== base(sources)) {
    throw ExpectedError.create(
      `The tag ${tag} is not a release of ${speller.name} ${sources}, the ` +
        `version its sources give. That is v${base(sources)}, or for one to ` +
        `try first v${base(sources)}-beta.1`,
    )
  }
  return version
}

/**
 * The name of this build's installer. An unsigned one has `.UNSIGNED.` in it,
 * which the publishing steps refuse, and do not look for either.
 */
export function installerName(speller: SystemSpeller, version: string): string {
  const ending = signs()
    ? speller.ending
    : speller.ending.replace(".", ".UNSIGNED.")
  return `${speller.id}_${version}_${ending}`
}

/**
 * Upload the installer `file`, for the publishing steps when it is signed and
 * for a person to download when it is not. The file may be moved.
 */
export async function uploadInstaller(speller: SystemSpeller, file: string) {
  if (signs()) await uploadPahkatArtifact(speller.id, file)
  else await builder.uploadArtifacts(file)
}

/** The steps that publish the installer, once those keyed `after` have run. */
export function publishSteps(
  speller: SystemSpeller,
  after: string[],
): CommandStep[] {
  if (trustedReleaseMode(builder.env) == null) return []
  return [
    command({
      key: "publish",
      label: `Publish on GitHub (${releaseTag()})`,
      agents: { queue: "linux" },
      depends_on: after,
      command: `divvun-actions run ${speller.id}-publish`,
      concurrency: 1,
      concurrency_group: `${speller.id}/releases`,
    }),
    command({
      key: "pahkat-publish",
      label: "Publish on Pahkat",
      agents: { queue: "linux" },
      depends_on: "publish",
      command: `divvun-actions run ${speller.id}-pahkat-publish`,
    }),
  ]
}

function releaseTag(): string {
  return builder.env.tag || DEV_TAG
}

async function downloadInstaller(
  speller: SystemSpeller,
  dir: string,
): Promise<Artifact> {
  const manifest = toml.parse(await Deno.readTextFile(speller.manifest)) as {
    package: { id: string; min_macos_version?: string }
  }
  const [installer] = await downloadArtifacts(speller.id, [{
    name: `*_${speller.ending}`,
    kind: speller.kind,
    outtoId: manifest.package.id,
    arch: speller.arch,
    minOsVersion: manifest.package.min_macos_version,
  }], dir)
  return installer
}

/** Publish this build's installer on GitHub, with signed checksums. */
export async function publishOnGitHub(speller: SystemSpeller) {
  using dir = await makeTempDir({ prefix: `${speller.id}-github-` })
  const installer = await downloadInstaller(speller, dir.path)
  const version = versionInName(installer.path, speller.id)
  const { checksumFile, signatureFile } = await createSignedChecksums(
    [path.basename(installer.path)],
    await builder.ciKey(),
    release(builder.env, { tag: releaseTag(), version }),
    path.dirname(installer.path),
  )
  const files = [installer.path, checksumFile, signatureFile]

  const gh = new GitHub(builder.env.repo)
  const name = `v${version}`
  if (builder.env.tag) {
    const prerelease = version.includes("-")
    await gh.createRelease(builder.env.tag, files, {
      latest: !prerelease,
      prerelease,
      name,
    })
  } else {
    await gh.updateRelease(DEV_TAG, files, {
      draft: false,
      prerelease: true,
      name,
    })
  }
}

/** The Pahkat release of this build's installer, downloaded into `dir`. */
export async function pahkatRelease(
  speller: SystemSpeller,
  dir: string,
): Promise<PahkatRelease> {
  const installer = await downloadInstaller(speller, dir)
  return {
    package: speller.id,
    version: versionInName(installer.path, speller.id),
    tag: releaseTag(),
    metadata: {
      names: { en: speller.name },
      descriptions: { en: speller.description },
      authors: ["Divvun"],
      ...await speller.license(),
      tags: ["cat:speller-engines"],
    },
    artifacts: [installer],
  }
}

/** Publish this build's installer as its package in Pahkat's main. */
export async function publishOnPahkat(speller: SystemSpeller) {
  using dir = await makeTempDir({ prefix: `${speller.id}-pahkat-` })
  await publishRelease(await pahkatRelease(speller, dir.path))
}
