import { deepStrictEqual, match, ok, rejects, throws } from "node:assert/strict"
import * as path from "@std/path"
import { type CommandStep, validatePipeline } from "~/builder/pipeline.ts"
import type { PackageList, Planned } from "~/pipelines/tts-engine.ts"
import { commandRequiresTrustedContext } from "~/util/privileged_action.ts"
import { makeTempDir } from "~/util/temp.ts"
import { isTrustedReleaseContext } from "~/util/trusted_context.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:divvun/divvun-tts-engine.git")
Deno.env.delete("BUILDKITE_PLUGINS")

const builder = await import("~/builder.ts")
const { createCiPipeline } = await import("~/cli.ts")
const {
  describe,
  runTtsEngineInstallers,
  runTtsEnginePlan,
  runTtsEnginePublish,
  textVersion,
} = await import("~/pipelines/tts-engine.ts")

const ENGINE = "1.1.0-dev.20261225T120000Z+build.5"
/** That of the release whose signed checksums testdata/ has. */
const TEXT = "1.1.0-dev.20261225T001103Z+build.747"
const TEXT_COMMIT = "1bbaf2085daebc00606b9007198d0a1506200f89"
const VOICES = "1.1.0-dev.20261225T000000Z"
const MODEL_URL = "https://models.example/smi.drb"

const LIST: PackageList = {
  version: "1.1.0",
  engine: {
    package: "divvun-tts",
    outtoId: "no.divvun.tts-engine",
    name: "Divvun TTS Engine",
    license: "MIT",
  },
  model: {
    package: "tts-model-smi",
    outtoId: "no.divvun.tts-model",
    name: "Divvun TTS Model",
    version: VOICES,
    license: "MIT",
    url: MODEL_URL,
    // Of "the model".
    sha256: "36cc7e3d6f6200756c81e18470827e9dac1c602fcd87761cbb0b8f015611c098",
  },
  languages: [{
    package: "tts-text-sma",
    outtoId: "no.divvun.tts-text-sma",
    name: "Divvun TTS - Åarjelsaemien Text",
    code: "sma",
    tag: "sma",
    english: "South Sami",
  }],
  voices: {
    version: VOICES,
    license: "MIT",
    speakers: [{
      package: "voice-sma-aanna",
      outtoId: "no.divvun.tts-voice-sma-aanna",
      name: "Divvun TTS - Aanna",
      speaker: "Aanna",
      language: "sma",
    }],
  },
}

type Build = {
  owner?: string
  branch?: string
  tag?: string
  pullRequest?: string
}

function setBuild(build: Build = {}) {
  builder.env.repoName = "divvun-tts-engine"
  builder.env.repoPath = `${build.owner ?? "divvun"}/divvun-tts-engine`
  builder.env.branch = build.branch ?? "main"
  builder.env.tag = build.tag
  builder.env.pullRequest = build.pullRequest ?? "false"
  builder.env.buildNumber = "5"
  builder.env.buildTimestamp = "2026-12-25T12:00:00.000Z"
}

// Stand-ins for what the steps run. Each writes its command line down in $LOG.
const COMMANDS: Record<string, string> = {
  "buildkite-agent": `case "$1 $2" in
  "artifact upload")
    mkdir -p "$ARTIFACTS/$(dirname "$3")"
    cp "$3" "$ARTIFACTS/$3" ;;
  "artifact download")
    mkdir -p "$4/$(dirname "$3")"
    cp "$ARTIFACTS/$3" "$4/$3" ;;
esac`,
  curl: `while [ "$1" != --output ]; do shift; done
case "$3" in
  *.drb*) printf 'the model' > "$2" ;;
  *) cp "$TESTDATA/\${3##*/}" "$2" ;;
esac`,
  outto: 'echo "outto 0.1.0+build.9999"',
  deno: `echo "signer \${DIVVUN_OUTTO_SIGNER:-none}" >> "$LOG"
while [ "$1" != --output ]; do shift; done
echo installer > "$2"`,
  rsigncode: 'exit "\${UNSIGNED:-0}"',
}

type Job = {
  log: () => string[]
  /** The path of an artifact, uploaded or to be found so. */
  artifact: (name: string) => string
}

/**
 * Run `body` in a checkout with `list`, with only stand-ins to run and a
 * Pahkat server that has `published`.
 */
async function inJob(
  { list = LIST, published, env = {} }: {
    list?: PackageList
    published?: Record<string, string>
    env?: Record<string, string>
  },
  body: (job: Job) => Promise<void>,
) {
  await using dir = await makeTempDir({ prefix: "tts-engine-test-" })
  const root = await Deno.realPath(dir.path)
  const at = (...parts: string[]) => path.join(root, ...parts)
  await Deno.mkdir(at("bin"))
  for (const [name, script] of Object.entries(COMMANDS)) {
    await Deno.writeTextFile(
      at("bin", name),
      `#!/bin/sh\nset -eu\necho "${name} $*" >> "$LOG"\n${script}\n`,
      { mode: 0o755 },
    )
  }
  await Deno.mkdir(at("checkout/installer"), { recursive: true })
  await Deno.writeTextFile(
    at("checkout/installer/packages.json"),
    JSON.stringify(list),
  )
  await Deno.writeTextFile(at("log"), "")
  await Deno.mkdir(at("artifacts"))

  const variables: Record<string, string> = {
    ...env,
    PATH: `${at("bin")}:${Deno.env.get("PATH")}`,
    LOG: at("log"),
    ARTIFACTS: at("artifacts"),
    TESTDATA: path.fromFileUrl(
      new URL("testdata/tts-textproc-sma", import.meta.url),
    ),
  }
  const before = Object.keys(variables).map((name) =>
    [name, Deno.env.get(name)] as const
  )
  const cwd = Deno.cwd()
  const { fetch } = globalThis
  globalThis.fetch = (_url, init) => {
    if (published == null) throw new Error("The server is not to be asked")
    const { query } = JSON.parse(init!.body as string) as { query: string }
    const data = Object.fromEntries(
      [...query.matchAll(/(p\d+): packageByKey\([^)]*key: "([^"]+)"\)/g)].map(
        ([, alias, id]) => [
          alias,
          id in published ? { latest: { version: published[id] } } : null,
        ],
      ),
    )
    return Promise.resolve(Response.json({ data }))
  }
  Deno.chdir(at("checkout"))
  for (const [name, value] of Object.entries(variables)) {
    Deno.env.set(name, value)
  }
  try {
    await body({
      log: () => Deno.readTextFileSync(at("log")).trim().split("\n"),
      artifact: (name) => at("artifacts", name),
    })
  } finally {
    Deno.chdir(cwd)
    globalThis.fetch = fetch
    for (const [name, value] of before) {
      if (value === undefined) Deno.env.delete(name)
      else Deno.env.set(name, value)
    }
  }
}

const exists = (file: string) => Deno.stat(file).then(() => true, () => false)

const plannedIn = async (job: Job) => (JSON.parse(
  await Deno.readTextFile(job.artifact("tts-engine-plan.json")),
) as Planned[])

async function plan(job: Job, planned: Planned[]) {
  await Deno.writeTextFile(
    job.artifact("tts-engine-plan.json"),
    JSON.stringify(planned),
  )
}

const posix = { ignore: Deno.build.os === "windows" }

const EVERYTHING: Planned[] = [
  { package: "divvun-tts", version: ENGINE },
  { package: "tts-text-sma", version: TEXT, commit: TEXT_COMMIT },
  { package: "tts-model-smi", version: VOICES },
  { package: "voice-sma-aanna", version: VOICES },
]

Deno.test("every build makes the installers, and only main publishes them", async () => {
  for (
    const [build, signed, publishes] of [
      [{}, true, true],
      [{ tag: "v1.1.0" }, true, false],
      [{ branch: "feature" }, false, false],
      [{ pullRequest: "7" }, false, false],
      // A fork of the repository, under its name.
      [{ owner: "someone" }, false, false],
    ] as const
  ) {
    setBuild(build)
    const pipeline = await createCiPipeline()
    validatePipeline(pipeline)
    const steps = new Map(
      (pipeline.steps as CommandStep[]).map((step) => [step.key!, step]),
    )
    const what = JSON.stringify(build)
    deepStrictEqual([...steps.keys()], [
      "build",
      "plan",
      "installers",
      ...(publishes ? ["publish"] : []),
    ], what)
    const { label, depends_on, agents } = steps.get("installers")!
    deepStrictEqual(
      label,
      `Installers (${signed ? "signed" : "unsigned"})`,
      what,
    )
    deepStrictEqual(depends_on, ["build", "plan"])
    deepStrictEqual(agents, { queue: "windows" })
    for (const [key, { command }] of steps) {
      deepStrictEqual(
        [command ?? []].flat().some(commandRequiresTrustedContext),
        key === "publish",
        key,
      )
    }
  }
})

Deno.test("the repository is trusted, on main and version tags alone", async () => {
  const openbao = await Deno.readTextFile(
    new URL("../deploy/openbao.sh", import.meta.url),
  )
  const pipelines = /^PIPELINES=\(([^)]*)\)/m.exec(openbao)![1].split(/\s+/)
  ok(pipelines.includes("divvun-tts-engine"))
  for (
    const [build, trusted] of [
      [{}, true],
      [{ tag: "v1.1.0" }, true],
      [{ branch: "feature" }, false],
      [{ pullRequest: "7" }, false],
      [{ owner: "someone" }, false],
    ] as const
  ) {
    setBuild(build)
    deepStrictEqual(isTrustedReleaseContext(builder.env), trusted)
  }
})

Deno.test("a text package's version is above that of the installs before it", () => {
  deepStrictEqual(
    textVersion(LIST, "1.0.0-dev.20261225T001103Z+build.747"),
    TEXT,
  )
  deepStrictEqual(
    textVersion(LIST, "0.1.0-dev.20261225T001101Z+build.328"),
    "1.1.0-dev.20261225T001101Z+build.328",
  )
  throws(() => textVersion(LIST, "1.0.0-foo"), /gives 1\.1\.0-foo/)
})

Deno.test({
  name: "main makes what Pahkat lacks, and no voices without the model",
  ...posix,
  fn: async () => {
    setBuild()
    const published = { "divvun-tts": "1.1.0-dev.20261201T000000Z+build.1" }
    const upToDate = {
      ...published,
      "tts-text-sma": TEXT,
      "voice-sma-aanna": VOICES,
    }

    // The model alone is missing, and is fetched and checked.
    await inJob({ published: upToDate }, async (job) => {
      await runTtsEnginePlan()
      deepStrictEqual(await plannedIn(job), [EVERYTHING[0], EVERYTHING[2]])
      deepStrictEqual(
        await Deno.readTextFile(
          job.artifact("tts-engine-bundles/tts-model-smi.drb"),
        ),
        "the model",
      )
      ok(!job.log().some((line) => line.includes("annotate")))
    })

    // Nobody has put the model anywhere yet.
    const list = { ...LIST, model: { ...LIST.model, url: null } }
    await inJob({ list, published: upToDate }, async (job) => {
      await runTtsEnginePlan()
      deepStrictEqual(await plannedIn(job), [EVERYTHING[0]])
      match(
        job.log().find((line) => line.includes("annotate"))!,
        /--style warning .*model and the 1 voices are left out of this build/,
      )
    })
  },
})

Deno.test({
  name: "a model or a text processor that is not the one expected is refused",
  ...posix,
  fn: async () => {
    const other = (model: Partial<PackageList["model"]>) => ({
      ...LIST,
      model: { ...LIST.model, ...model },
    })
    const published = { "tts-text-sma": TEXT }
    setBuild()
    await inJob(
      { list: other({ sha256: "0".repeat(64) }), published },
      async (job) => {
        await rejects(runTtsEnginePlan(), /has the SHA-256 .* says it is 0{64}/)
        ok(!await exists(job.artifact("tts-engine-plan.json")))
      },
    )
    await inJob(
      { list: other({ url: "http://models.example/smi.drb" }), published },
      () => rejects(runTtsEnginePlan(), /is not an https:\/\/ address/),
    )
    // The stand-in for curl gives another file than the signed list names. A
    // build that does not publish asks Pahkat nothing, and makes them all.
    setBuild({ branch: "feature" })
    await inJob({}, async (job) => {
      await rejects(
        runTtsEnginePlan(),
        /tts-textproc-sma_\S+\.drb is not the file that giellalt\/lang-sma's/,
      )
      ok(
        job.log().some((line) =>
          line.endsWith(
            "https://github.com/giellalt/lang-sma/releases/download/tts-textproc-sma/dev-latest/tts-textproc-sma_1.0.0-dev.20261225T001103Z%2Bbuild.747_noarch-all.drb",
          )
        ),
      )
    })
  },
})

/** Leave what the steps before the installers' leave. */
async function prepare(job: Job) {
  await plan(job, EVERYTHING)
  for (
    const file of [
      "target/release/divvun_tts_engine.dll",
      "tts-engine-bundles/tts-text-sma.drb",
      "tts-engine-bundles/tts-model-smi.drb",
    ]
  ) {
    await Deno.mkdir(path.dirname(job.artifact(file)), { recursive: true })
    await Deno.writeTextFile(job.artifact(file), "")
  }
}

Deno.test({
  name: "the installers are signed on main, checked, and publishable",
  ...posix,
  fn: async () => {
    setBuild()
    await inJob({}, async (job) => {
      await prepare(job)
      await runTtsEngineInstallers()
      const made = job.log().filter((line) => line.startsWith("deno "))
      const payloads = [
        "target/release/divvun_tts_engine.dll",
        "tts-engine-bundles/tts-text-sma.drb",
        "tts-engine-bundles/tts-model-smi.drb",
        null,
      ]
      deepStrictEqual(made.length, EVERYTHING.length)
      for (const [i, { package: id, version }] of EVERYTHING.entries()) {
        ok(
          made[i].startsWith(
            `deno run -A build/main.ts installer --package ${id} --version ${version} `,
          ),
          made[i],
        )
        deepStrictEqual(
          /--payload \S+?\/\.tts-engine-[^/]+\/(\S+)/.exec(made[i])?.[1] ??
            null,
          payloads[i],
        )
        match(made[i], / --sign call %DIVVUN_OUTTO_SIGNER% sign /)
        ok(
          await exists(
            job.artifact(`pahkat/${id}/${id}_${version}_windows.exe.pahkat`),
          ),
          id,
        )
      }
      const checked = job.log().filter((l) => l.startsWith("rsigncode verify"))
      deepStrictEqual(checked.length, EVERYTHING.length)
    })
    await inJob({ env: { UNSIGNED: "1" } }, async (job) => {
      await prepare(job)
      await rejects(runTtsEngineInstallers(), /rsigncode .*exited with code 1/)
      ok(!await exists(job.artifact("pahkat")))
    })
  },
})

Deno.test({
  name: "a branch's installers are named unsigned",
  ...posix,
  fn: async () => {
    setBuild({ branch: "feature" })
    await inJob({}, async (job) => {
      await prepare(job)
      await runTtsEngineInstallers()
      ok(!job.log().some((line) => /--sign|rsigncode/.test(line)))
      ok(!await exists(job.artifact("pahkat")))
      for (const { package: id, version } of EVERYTHING) {
        ok(
          await exists(
            job.artifact(`${id}_${version}_windows.UNSIGNED.exe`),
          ),
          id,
        )
      }
    })
  },
})

Deno.test("each package says what it needs, and each release has a licence", async () => {
  const dependencies = async (id: string) =>
    (await describe(LIST, { package: id, version: VOICES })).metadata
      .dependencies
  deepStrictEqual(await dependencies("divvun-tts"), undefined)
  deepStrictEqual(await dependencies("tts-model-smi"), {
    "main/divvun-tts": null,
  })
  deepStrictEqual(await dependencies("voice-sma-aanna"), {
    "main/tts-model-smi": null,
    "main/tts-text-sma": null,
  })

  const voice = await describe(LIST, EVERYTHING[3])
  deepStrictEqual(voice.outtoId, "no.divvun.tts-voice-sma-aanna")
  deepStrictEqual(voice.metadata.languages, ["sma"])
  deepStrictEqual(voice.metadata.tags, ["cat:text-to-speech"])
  await rejects(
    describe(LIST, { package: "voice-sma-other", version: VOICES }),
    /has no package voice-sma-other/,
  )
  await rejects(
    describe(
      { ...LIST, engine: { ...LIST.engine, license: null } },
      EVERYTHING[0],
    ),
    /gives divvun-tts no licence/,
  )
})

Deno.test({
  name: "publishing stops before the first release, or has nothing to do",
  ...posix,
  fn: async () => {
    const [engine, , , voice] = EVERYTHING
    const list = { ...LIST, voices: { ...LIST.voices, license: null } }
    setBuild()
    await inJob({ list, published: {} }, async (job) => {
      await plan(job, [engine, voice])
      await rejects(runTtsEnginePublish(), /gives voice-sma-aanna no licence/)
      deepStrictEqual(job.log().length, 1, "only the plan is fetched")
    })
    // Another run of the step published them all.
    const published = Object.fromEntries(
      EVERYTHING.map((p) => [p.package, p.version]),
    )
    await inJob({ published }, async (job) => {
      await plan(job, EVERYTHING)
      await runTtsEnginePublish()
      deepStrictEqual(job.log().length, 1)
    })
    setBuild({ tag: "v1.1.0" })
    await inJob({}, () => rejects(runTtsEnginePublish(), /from main only/))
  },
})
