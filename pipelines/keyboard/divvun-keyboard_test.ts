import { deepEqual, equal, ok } from "node:assert/strict"
import type { CommandStep, Step } from "~/builder/pipeline.ts"
import { makeTempDir } from "~/util/temp.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:giellalt/keyboard-fao.git")
Deno.env.delete("BUILDKITE_PLUGINS")

const builder = await import("~/builder.ts")
const { createCiPipeline } = await import("~/cli.ts")

function commandSteps(steps: Step[]): CommandStep[] {
  return steps.flatMap((step) => {
    if ("group" in step) return commandSteps(step.steps)
    return "command" in step ? [step as CommandStep] : []
  })
}

/**
 * The steps of keyboard-fao's main build, which the pipeline generates in its
 * checkout, when its bundle has `targets`, or has no targets folder.
 */
async function steps(targets?: string[]): Promise<CommandStep[]> {
  builder.env.repoName = "keyboard-fao"
  builder.env.repoPath = "giellalt/keyboard-fao"
  builder.env.branch = "main"
  builder.env.tag = undefined
  builder.env.pullRequest = "false"

  using checkout = await makeTempDir({ prefix: "keyboard-" })
  const bundle = `${checkout.path}/fao.kbdgen`
  await Deno.mkdir(`${bundle}/layouts`, { recursive: true })
  if (targets) {
    await Deno.mkdir(`${bundle}/targets`)
    for (const target of targets) {
      await Deno.writeTextFile(`${bundle}/targets/${target}.yaml`, "")
    }
  }
  const cwd = Deno.cwd()
  Deno.chdir(checkout.path)
  try {
    return commandSteps((await createCiPipeline()).steps)
  } finally {
    Deno.chdir(cwd)
  }
}

const MACOS = [
  "divvun-actions run divvun-keyboard-macos",
  "divvun-actions run divvun-keyboard-deploy-macos",
]
const MACOS_OUTTO = "divvun-actions run divvun-keyboard-macos outto"
const WINDOWS_OUTTO = "divvun-actions run divvun-keyboard-windows outto"
const PUBLISH = [
  "divvun-actions run divvun-keyboard-deploy-outto",
  "divvun-actions run keyboard-pahkat-publish",
]

const commands = (all: CommandStep[]) => all.map((step) => step.command)

/** What the publishing steps wait for, which must all be in the pipeline. */
function publishedBuilds(all: CommandStep[]) {
  const keys = new Set(all.map((step) => step.key))
  return PUBLISH.map((command) => {
    const waits = all.find((step) => step.command === command)!.depends_on
    for (const key of [waits ?? []].flat()) ok(keys.has(key as string))
    return waits
  })
}

Deno.test("a keyboard is built for the desktop platforms it has targets for", async () => {
  const both = await steps(["android", "ios", "macos", "windows"])
  deepEqual(commands(both), [...MACOS, WINDOWS_OUTTO, MACOS_OUTTO, ...PUBLISH])
  for (const waits of publishedBuilds(both)) {
    deepEqual(waits, ["build-windows-outto", "build-macos-outto"])
  }
  // A failed build is seen, and what did build is published anyway.
  for (const step of both) {
    const publishes = PUBLISH.includes(step.command as string)
    equal(step.allow_dependency_failure === true, publishes)
    if (step.key) equal(step.soft_fail, undefined)
  }

  const macos = await steps(["android", "ios", "macos"])
  deepEqual(commands(macos), [...MACOS, MACOS_OUTTO, ...PUBLISH])
  for (const waits of publishedBuilds(macos)) {
    deepEqual(waits, ["build-macos-outto"])
  }

  const windows = await steps(["windows"])
  deepEqual(commands(windows), [WINDOWS_OUTTO, ...PUBLISH])
})

Deno.test("a phone-only keyboard passes with a step that says it builds nothing", async () => {
  const all = await steps(["android", "ios"])
  equal(all.length, 1)
  ok(String(all[0].command).startsWith("echo 'fao.kbdgen has neither"))
})

Deno.test("a bundle without targets is left to the build steps to refuse", async () => {
  equal((await steps()).length, 6)
})
