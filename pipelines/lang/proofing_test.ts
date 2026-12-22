import { makeTempDir } from "~/util/temp.ts"
import { deepStrictEqual, ok, rejects, strictEqual } from "node:assert/strict"
import type { CommandStep } from "~/builder/pipeline.ts"

// Only pipeline generation runs here. Tests have no network or subprocess
// permission, so artifact upload, signing, and deployment cannot execute.
Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:giellalt/lang-sjd.git")
Deno.env.delete("BUILDKITE_PLUGINS")
const builder = await import("~/builder.ts")
const { pipelineLang } = await import("./mod.ts")

/** The keys of the steps `step` waits for, and of those they do. */
function needed(steps: CommandStep[], step: CommandStep): string[] {
  const direct = [step.depends_on ?? []].flat().map((need) =>
    typeof need === "string" ? need : need.step
  )
  const all = direct.flatMap((key) => [
    key,
    ...needed(steps, steps.find((step) => step.key === key)!),
  ])
  return [...new Set(all)].sort()
}

/** What the speller release waits for, and nothing else can stop it. */
const SPELLER_RELEASE = [
  "lang-deps",
  "speller-build",
  "speller-bundle-macos",
  "speller-bundle-mobile",
  "speller-bundle-windows",
]

Deno.test("a language whose own .drb is left out builds it, to see if it passes, and ships nothing", async () => {
  const { branch, tag, repoName } = builder.env
  const cwd = Deno.cwd()
  using root = await makeTempDir({ prefix: "proofing-left-out-" })
  try {
    Deno.chdir(root.path)
    await Deno.writeTextFile(".build-config.yml", "build:\n  spellers: true\n")
    Object.assign(builder.env, {
      branch: "main",
      tag: undefined,
      repoName: "lang-mya",
    })
    const keys = (await pipelineLang()).steps.flatMap((step) =>
      "steps" in step ? step.steps as CommandStep[] : [step as CommandStep]
    ).map((step) => step.key ?? step.command)
    ok(keys.includes("proofing-build"))
    deepStrictEqual(
      keys.filter((key) => /proofing-(?:bundle|deploy|pahkat)/.test(`${key}`)),
      [],
    )
  } finally {
    Deno.chdir(cwd)
    Object.assign(builder.env, { branch, tag, repoName })
  }
})

Deno.test("a tag for a release there are no more of is refused, for the proofing one", async () => {
  const { tag, repoName } = builder.env
  try {
    builder.env.repoName = "lang-est-x-plamk"
    for (const former of ["grammar-est", "x-proofing-et"]) {
      builder.env.tag = `${former}/v1.2.3-beta.1`
      await rejects(
        pipelineLang(),
        /by the tag proofing-est-x-plamk\/v1\.2\.3-beta\.1/,
      )
    }
  } finally {
    Object.assign(builder.env, { tag, repoName })
  }
})

Deno.test("without a licence every deploy step fails, and nothing else does", async () => {
  const { branch, tag, repoName } = builder.env
  const cwd = Deno.cwd()
  using root = await makeTempDir({ prefix: "no-licence-" })
  try {
    Deno.chdir(root.path)
    await Deno.writeTextFile(
      ".build-config.yml",
      `build:
  analysers: true
  spellers: true
  grammar-checkers: true
  tts-textproc: true
  teaksta-bundle: true
`,
    )
    Object.assign(builder.env, {
      branch: "main",
      tag: undefined,
      repoName: "lang-sme",
    })
    for (const licence of [null, "GPL"]) {
      if (licence) await Deno.writeTextFile("LICENSE", licence)
      const steps = (await pipelineLang()).steps.flatMap((step) =>
        "steps" in step ? step.steps as CommandStep[] : [step as CommandStep]
      )
      const releases = steps.filter((step) =>
        /-deploy|pahkat-publish/.test(String(step.command))
      )
      strictEqual(releases.length, 6)
      for (const step of steps) {
        strictEqual(
          step.env?.DIVVUN_NO_LICENCE != null,
          !licence && releases.includes(step),
          String(step.command),
        )
      }
    }
  } finally {
    Deno.chdir(cwd)
    Object.assign(builder.env, { branch, tag, repoName })
  }
})

Deno.test("proofing DAG: grammar, spelling, disabled, main, PR and release tags", async () => {
  const cwd = Deno.cwd()
  const root = (await makeTempDir({ prefix: "proofing-dag-" })).path
  let spellerReleases = 0
  try {
    Deno.chdir(root)
    for (const source of ["speller", "grammar", "disabled"] as const) {
      await Deno.writeTextFile(
        ".build-config.yml",
        `build:
  spellers: ${source !== "disabled"}
  grammar-checkers: ${source === "grammar"}
`,
      )
      for (
        const [branch, tag, publish] of [
          ["main", undefined, true],
          ["feature", undefined, false],
          ["main", "proofing-sjd/v0.1.1", true],
          ["release", "proofing-sjd/v0.1.1", true],
          ["main", "speller-sjd/v0.1.1", false],
          ["main", "tts-textproc-sjd/v0.1.0", false],
          ["main", "teaksta-sjd/v0.1.0", false],
          ["release", "teaksta-sjd/v0.1.0", false],
          ["release", "speller-sjd/v0.1.1", false],
          ["release", "tts-textproc-sjd/v0.1.0", false],
        ] as const
      ) {
        builder.env.branch = branch
        builder.env.tag = tag
        const pipeline = await pipelineLang()
        const steps = pipeline.steps.flatMap((step) =>
          typeof step === "object" && "group" in step ? step.steps : [step]
        ) as CommandStep[]
        const enabled = publish && source !== "disabled"
        const producer = source === "grammar"
          ? "grammar-build"
          : "proofing-build"
        const proofing = steps.filter((step) =>
          step.key?.startsWith("proofing-bundle-")
        )
        strictEqual(
          proofing.length,
          enabled ? 3 : 0,
          `${source} ${branch} ${tag}`,
        )
        strictEqual(
          steps.some((step) => step.key === "proofing-build"),
          enabled && source === "speller",
        )
        if (source !== "grammar") {
          ok(!steps.some((step) => step.key === "grammar-build"))
        }
        for (const step of proofing) {
          strictEqual(step.depends_on, producer)
          ok(steps.some((producer) => producer.key === step.depends_on))
        }
        const deploy = steps.filter((step) =>
          step.command === "divvun-actions run lang-proofing-deploy"
        )
        strictEqual(deploy.length, enabled ? 1 : 0)
        // The GitHub release makes its Linux tarball from the .drbs, so the
        // step that makes the .pkt.box, which is Pahkat-3's, cannot hold it
        // up.
        for (const step of deploy) {
          const needs = step.depends_on as string[]
          ok(!needs.includes("proofing-bundle-box"), `${source} ${tag}`)
          ok(needs.includes(producer), `${source} ${tag}`)
          for (const need of needs) {
            ok(steps.some((producer) => producer.key === need), need)
          }
        }

        // Whatever makes a .drb waits for the check of the agents' tools, and
        // fails the build when it fails, but the speller release waits for
        // none of it.
        const makesDrbs = steps.filter((step) =>
          step.key === "grammar-build" || step.key === "proofing-build"
        )
        strictEqual(
          steps.filter((step) => step.key === "proofing-tools").length,
          makesDrbs.length,
        )
        for (const step of makesDrbs) {
          deepStrictEqual(step.depends_on, ["speller-build", "proofing-tools"])
        }
        for (const step of steps) {
          if (/proofing|grammar-build/.test(String(step.command))) {
            ok(!step.soft_fail, step.key)
          }
        }
        const release = steps.find((step) =>
          step.command === "divvun-actions run lang-deploy"
        )
        if (release && steps.some((step) => step.key === "speller-build")) {
          deepStrictEqual(needed(steps, release), SPELLER_RELEASE)
          spellerReleases++
        }
        ok(!steps.some((step) => /grammar-deploy/.test(String(step.command))))

        // One lang-deps step decides the dependency repos for every step
        // that builds from scratch.
        const context = `${source} ${branch} ${tag}`
        const fromScratch = steps.filter((step) =>
          step.key === "speller-build" || step.key === "tts-textproc-build"
        )
        // Spellers off: nothing builds unless a TTS release asks for it.
        const builds = source !== "disabled" ||
          tag?.startsWith("tts-textproc-") === true
        strictEqual(fromScratch.length > 0, builds, context)
        strictEqual(
          steps.filter((step) => step.key === "lang-deps").length,
          builds ? 1 : 0,
          context,
        )
        if (source === "disabled") {
          ok(!steps.some((step) => step.key?.startsWith("speller-")), context)
        }
        for (const step of fromScratch) {
          strictEqual(step.depends_on, "lang-deps", `${step.key} ${context}`)
        }
      }
    }
    ok(spellerReleases > 0)
  } finally {
    Deno.chdir(cwd)
    await Deno.remove(root, { recursive: true })
  }
})
