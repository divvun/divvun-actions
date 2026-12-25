// The voices that read aloud in Windows, divvun/divvun-tts-engine. They are
// twelve Pahkat packages, which installer/packages.json there lists: the
// engine, the model all voices share, a text processor for each language, and
// each voice.
//
// The engine gets a new version with every build of main. A text package has
// the version of the text processor in it, the newest that its language's
// repository has released, and the model and the voices have theirs in the
// list. So those are made only when Pahkat does not have that version yet.

import * as path from "@std/path"
import { windowsOuttoSigning } from "~/actions/outto/lib.ts"
import * as builder from "~/builder.ts"
import type { BuildkitePipeline } from "~/builder/pipeline.ts"
import {
  command,
  requirePublishedOutto,
  signs,
} from "~/pipelines/system-speller.ts"
import * as targetModule from "~/target.ts"
import { downloadBinary } from "~/util/artifact_download.ts"
import { ExpectedError } from "~/util/error.ts"
import { blake3Hash, sha256Hash, signedChecksums } from "~/util/hash.ts"
import logger from "~/util/log.ts"
import {
  downloadArtifacts,
  isPahkatVersion,
  latestDevVersions,
  type Metadata,
  PAHKAT_CI_KEY,
  PAHKAT_CI_ML_DSA_KEY,
  PAHKAT_REPOSITORY,
  publishRelease,
  repositoryLicense,
  versionInName,
} from "~/util/pahkat.ts"
import { uploadPahkatArtifact } from "~/util/pahkat_artifacts.ts"
import { versionAsDev } from "~/util/shared.ts"
import { makeTempDir } from "~/util/temp.ts"
import { trustedReleaseMode } from "~/util/trusted_context.ts"

const DLL = "target/release/divvun_tts_engine.dll"
const LIST = "installer/packages.json"
/** XNNPACK's CMake files run Python, which the agents have only through uv. */
const PYTHON =
  'uv venv --python 3.12; $$env:PATH = "$$PWD\\.venv\\Scripts;" + $$env:PATH'
/** What the build makes, as the step that decides it leaves it for the rest. */
const PLAN = "tts-engine-plan.json"
/** The directory the bundles for the installers are uploaded under. */
const BUNDLES = "tts-engine-bundles"

type Package = {
  /** Its id on Pahkat. */
  package: string
  outtoId: string
  /** What Windows lists it as. */
  name: string
}

type Language = Package & { code: string; tag: string; english: string }

/** installer/packages.json, as far as it matters here. */
export type PackageList = {
  version: string
  engine: Package & { license: string | null }
  model: Package & {
    version: string
    license: string | null
    /** Where the model is, once somebody has put it there. */
    url: string | null
    sha256: string
  }
  languages: Language[]
  voices: {
    version: string
    license: string | null
    speakers: (Package & { speaker: string; language: string })[]
  }
}

export type Planned = {
  package: string
  version: string
  /** The commit of its language's repository that a text processor is of. */
  commit?: string
}

/** A package this build could make, and how to fetch the bundle in it. */
type Candidate = Planned & { fetch?: (to: string) => Promise<void> }

async function packageList(): Promise<PackageList> {
  return JSON.parse(await Deno.readTextFile(LIST))
}

/** Only main publishes, and only on the dev channel. */
function publishes(): boolean {
  return signs() && trustedReleaseMode(builder.env) === "dev"
}

export function pipelineTtsEngine(): BuildkitePipeline {
  const signed = signs() ? "signed" : "unsigned"
  return {
    steps: [
      command({
        key: "build",
        label: "Test and build",
        agents: { queue: "windows" },
        command: [
          "cargo fmt -- --check",
          "deno test --allow-read build",
          PYTHON,
          "./x.ps1 test",
          "./x.ps1 build",
          `buildkite-agent artifact upload ${DLL}`,
        ],
      }),
      command({
        key: "plan",
        label: "Fetch the model and the text processors",
        agents: { queue: "linux" },
        command: "divvun-actions run tts-engine-plan",
      }),
      command({
        key: "installers",
        label: `Installers (${signed})`,
        agents: { queue: "windows" },
        depends_on: ["build", "plan"],
        command: "divvun-actions run tts-engine-installers",
      }),
      ...(publishes()
        ? [command({
          key: "publish",
          label: "Publish on Pahkat (dev)",
          agents: { queue: "linux" },
          depends_on: "installers",
          command: "divvun-actions run tts-engine-publish",
          concurrency: 1,
          concurrency_group: "tts-engine/releases",
        })]
        : []),
    ],
  }
}

async function fetchFile(url: string, to: string): Promise<void> {
  await builder.exec("curl", [
    "--fail",
    "--location",
    "--silent",
    "--show-error",
    "--retry",
    "3",
    "--output",
    to,
    url,
  ])
}

/**
 * The text package's version: when its text processor was built and by which
 * build, on this repository's own version. The languages' repositories count
 * from 0.1.0 or 1.0.0, below the 1.0.0 that was installed before CI made any.
 */
export function textVersion(list: PackageList, source: string): string {
  const version = source.replace(/^[^-+]*/, list.version)
  if (!isPahkatVersion(version)) {
    throw new Error(`The text processor's version ${source} gives ${version}`)
  }
  return version
}

/**
 * The newest text processor `language`'s repository has released, once its
 * checksums prove to be CI's. They name the file, so this needs no token of
 * GitHub's, which a build of a branch does not have.
 */
async function textPackage(
  list: PackageList,
  language: Language,
): Promise<Candidate> {
  const name = `tts-textproc-${language.code}`
  const repo = `giellalt/lang-${language.code}`
  const tag = `${name}/dev-latest`
  const url = (file: string) =>
    `https://github.com/${repo}/releases/download/${tag}/${
      encodeURIComponent(file)
    }`

  using dir = await makeTempDir({ prefix: `${name}-` })
  const [sums, signature] = ["BLAKE3SUMS", "BLAKE3SUMS.minisig"].map((file) =>
    path.join(dir.path, file)
  )
  await fetchFile(url("BLAKE3SUMS"), sums)
  await fetchFile(url("BLAKE3SUMS.minisig"), signature)
  const { hashes, release } = await signedChecksums({
    sums,
    signature,
    what: `${repo}'s ${tag}`,
    key: PAHKAT_CI_KEY,
    mlDsaKey: PAHKAT_CI_ML_DSA_KEY,
  })
  const files = [...hashes.keys()].filter((file) => file.endsWith(".drb"))
  if (
    release.get("repo") !== repo || release.get("tag") !== tag ||
    files.length !== 1
  ) {
    throw new Error(
      `${repo}'s ${tag} is signed for ${release.get("repo")}'s ` +
        `${release.get("tag")}, with ${files.length} text processors`,
    )
  }

  const [file] = files
  return {
    package: language.package,
    version: textVersion(list, versionInName(file, name)),
    commit: release.get("commit"),
    fetch: async (to) => {
      await fetchFile(url(file), to)
      if (await blake3Hash(to) !== hashes.get(file)) {
        throw new Error(
          `${file} is not the file that ${repo}'s ${tag} lists. If the ` +
            `release was replaced just now, run this step again`,
        )
      }
    },
  }
}

async function fetchModel({ model }: PackageList, to: string): Promise<void> {
  if (!model.url!.startsWith("https://")) {
    throw ExpectedError.create(
      `model.url in ${LIST} is not an https:// address: ${model.url}`,
    )
  }
  await fetchFile(model.url!, to)
  const hash = await sha256Hash(to)
  if (hash !== model.sha256) {
    throw ExpectedError.create(
      `The model at ${model.url} has the SHA-256 ${hash}, and ${LIST} says ` +
        `it is ${model.sha256}`,
    )
  }
}

/**
 * Every package this build could make, each after those it depends on.
 * Pahkat refuses one whose dependency it lacks, so without the model there
 * are no voices either.
 */
async function candidates(list: PackageList): Promise<Candidate[]> {
  const { buildTimestamp, buildNumber } = builder.env
  const { engine, model, languages, voices } = list
  const texts: Candidate[] = []
  for (const language of languages) {
    texts.push(await textPackage(list, language))
  }
  return [
    {
      package: engine.package,
      version: versionAsDev(list.version, buildTimestamp, buildNumber),
    },
    ...texts,
    ...(model.url == null ? [] : [
      {
        package: model.package,
        version: model.version,
        fetch: (to: string) => fetchModel(list, to),
      },
      ...voices.speakers.map((speaker) => ({
        package: speaker.package,
        version: voices.version,
      })),
    ]),
  ]
}

/** Those Pahkat does not have at that version. */
async function unpublished<T extends Planned>(packages: T[]): Promise<T[]> {
  const published = await latestDevVersions(packages.map((p) => p.package))
  return packages.filter(({ package: id, version }) => {
    if (published.get(id) !== version) return true
    logger.info(`Pahkat has ${id} ${version} already`)
    return false
  })
}

/** Decide what the build makes, and fetch the bundles for it. */
export async function runTtsEnginePlan() {
  const list = await packageList()
  const all = await candidates(list)
  // A build that does not publish makes them all, to try them.
  const plan = publishes() ? await unpublished(all) : all

  using dir = await makeTempDir({ dir: Deno.cwd(), prefix: ".tts-engine-" })
  await Deno.mkdir(path.join(dir.path, BUNDLES))
  for (const { package: id, version, fetch } of plan) {
    logger.info(`Making ${id} ${version}`)
    if (fetch == null) continue
    const bundle = `${BUNDLES}/${id}.drb`
    await fetch(path.join(dir.path, bundle))
    await builder.uploadArtifacts(bundle, { cwd: dir.path })
    await Deno.remove(path.join(dir.path, bundle))
  }
  await Deno.writeTextFile(path.join(dir.path, PLAN), JSON.stringify(plan))
  await builder.uploadArtifacts(PLAN, { cwd: dir.path })

  if (list.model.url == null) {
    await builder.annotate(
      "warning",
      "tts-engine-model",
      `**The voice model and the ${list.voices.speakers.length} voices are ` +
        `left out of this build**, as ${LIST} does not say where the model ` +
        `is. Upload it, the file with the SHA-256 \`${list.model.sha256}\`, ` +
        `and set \`model.url\` there to its address. The engine and the ` +
        `text processors do not need it.`,
    )
  }
}

async function downloadPlan(dir: string): Promise<Planned[]> {
  await builder.downloadArtifacts(PLAN, dir)
  return JSON.parse(await Deno.readTextFile(path.join(dir, PLAN)))
}

/** Make the planned installers, with the repository's own command. */
export async function runTtsEngineInstallers() {
  await requirePublishedOutto()
  using dir = await makeTempDir({ dir: Deno.cwd(), prefix: ".tts-engine-" })
  const list = await packageList()
  const plan = await downloadPlan(dir.path)
  await downloadBinary(DLL, dir.path)
  const withBundle = [list.model, ...list.languages].map((p) => p.package)

  // The command signs the DLL, the uninstaller and the installer with it.
  const signing = signs()
    ? windowsOuttoSigning(
      path.join(targetModule.projectPath, "bin/divvun-actions.bat"),
    )
    : null
  for (const { package: id, version } of plan) {
    await builder.group(`${id} ${version}`, async () => {
      let payload: string | null = null
      if (id === list.engine.package) payload = path.join(dir.path, DLL)
      if (withBundle.includes(id)) {
        const bundle = `${BUNDLES}/${id}.drb`
        await downloadBinary(bundle, dir.path)
        payload = path.join(dir.path, bundle)
      }
      const installer = path.resolve(
        `${id}_${version}_windows${signing ? "" : ".UNSIGNED"}.exe`,
      )
      await builder.exec("deno", [
        "run",
        "-A",
        "build/main.ts",
        "installer",
        "--package",
        id,
        "--version",
        version,
        ...(payload ? ["--payload", payload] : []),
        "--output",
        installer,
        ...(signing ? ["--sign", signing.signCommand] : []),
      ], { env: signing?.env })
      if (payload) await Deno.remove(payload)
      if (signing) {
        await builder.exec("rsigncode", ["verify", "--in", installer])
        await uploadPahkatArtifact(id, installer)
      } else {
        await builder.uploadArtifacts(installer)
      }
    })
  }
}

/** What Pahkat is told of a planned package besides its installer. */
export async function describe(
  list: PackageList,
  { package: id, commit }: Planned,
): Promise<{ outtoId: string; metadata: Metadata }> {
  const { engine, model, languages, voices } = list
  const needs = (...packages: Package[]) =>
    Object.fromEntries(
      packages.map((p) => [`${PAHKAT_REPOSITORY}/${p.package}`, null]),
    )
  const entry = (
    pkg: Package,
    description: string,
    license: Pick<Metadata, "license" | "licenseUrl"> | string | null,
    rest: Pick<Metadata, "languages" | "dependencies"> = {},
  ) => {
    if (license == null) {
      throw ExpectedError.create(
        `${LIST} gives ${id} no licence, and Pahkat takes no release ` +
          `without one. State its SPDX identifier there`,
      )
    }
    return {
      outtoId: pkg.outtoId,
      metadata: {
        names: { en: pkg.name },
        descriptions: { en: description },
        authors: ["Divvun"],
        ...(typeof license === "string" ? { license } : license),
        tags: ["cat:text-to-speech"],
        ...rest,
      },
    }
  }

  if (id === engine.package) {
    return entry(
      engine,
      "Lets Windows read aloud with Divvun's voices, which are packages of their own",
      engine.license,
    )
  }
  if (id === model.package) {
    return entry(
      model,
      `What Divvun's voices for ${
        new Intl.ListFormat("en").format(languages.map((l) => l.english))
      } speak with`,
      model.license,
      { dependencies: needs(engine), languages: languages.map((l) => l.tag) },
    )
  }
  const text = languages.find((l) => l.package === id)
  if (text) {
    const license = await repositoryLicense({
      repo: `giellalt/lang-${text.code}`,
      commit,
    })
    return entry(
      text,
      `Prepares ${text.english} text for Divvun's voices to read aloud`,
      license,
      { dependencies: needs(engine), languages: [text.tag] },
    )
  }
  const voice = voices.speakers.find((s) => s.package === id)
  const language = languages.find((l) => l.code === voice?.language)
  if (voice == null || language == null) {
    throw new Error(`${LIST} has no package ${id}`)
  }
  return entry(
    voice,
    `The voice ${voice.speaker}, which reads ${language.english} aloud in Windows`,
    voices.license,
    { dependencies: needs(model, language), languages: [language.tag] },
  )
}

/** Publish the planned packages, each after those it depends on. */
export async function runTtsEnginePublish() {
  if (!publishes()) {
    throw ExpectedError.create(
      "The voices are published from main only, on Pahkat's dev channel",
    )
  }
  using dir = await makeTempDir({ prefix: "tts-engine-pahkat-" })
  const list = await packageList()
  // An earlier try at this step, or another build, may have published some.
  const plan = await unpublished(await downloadPlan(dir.path))
  // Everything that can be found wrong is, before anything is published.
  const releases = []
  for (const planned of plan) {
    releases.push({ ...planned, ...await describe(list, planned) })
  }

  for (const { package: id, version, outtoId, metadata } of releases) {
    using files = await makeTempDir({ prefix: `${id}-` })
    const artifacts = await downloadArtifacts(id, [{
      name: "*_windows.exe",
      kind: "outto-windows",
      outtoId,
      arch: ["x86_64"],
    }], files.path)
    const made = versionInName(artifacts[0].path, id)
    if (made !== version) {
      throw new Error(`The installer of ${id} is ${made}, not ${version}`)
    }
    await publishRelease({
      package: id,
      version,
      tag: "dev-latest",
      metadata,
      artifacts,
    })
  }
}
