import { deepStrictEqual, ok, strictEqual } from "node:assert/strict"
import {
  type CommandStep,
  type Step,
  validatePipeline,
} from "~/builder/pipeline.ts"
import { makeTempDir } from "~/util/temp.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:divvun/divvun-runtime.git")
Deno.env.delete("BUILDKITE_PLUGINS")

const builder = await import("~/builder.ts")
const { createCiPipeline } = await import("~/cli.ts")

function commandSteps(steps: Step[]): CommandStep[] {
  return steps.flatMap((step) => {
    if ("group" in step) return commandSteps(step.steps)
    return "command" in step ? [step as CommandStep] : []
  })
}

async function steps(tag?: string): Promise<CommandStep[]> {
  builder.env.repoName = "divvun-runtime"
  builder.env.repoPath = "divvun/divvun-runtime"
  builder.env.branch = "main"
  builder.env.tag = tag
  builder.env.pullRequest = "false"

  // The pipeline is generated in a divvun-runtime checkout.
  using checkout = await makeTempDir({ prefix: "divvun-runtime-" })
  await Deno.writeTextFile(
    `${checkout.path}/Cargo.toml`,
    '[package]\nversion = "0.4.0"\n',
  )
  const cwd = Deno.cwd()
  Deno.chdir(checkout.path)
  try {
    const pipeline = await createCiPipeline()
    validatePipeline(pipeline)
    return commandSteps(pipeline.steps)
  } finally {
    Deno.chdir(cwd)
  }
}

Deno.test("the library and the CLI are built for both kinds of Mac", async () => {
  for (const tag of [undefined, "v0.4.0"]) {
    const all = await steps(tag)
    for (const target of ["aarch64-apple-darwin", "x86_64-apple-darwin"]) {
      for (
        const [key, artifact] of [
          [`lib-build-${target}`, `libdivvun_runtime-${target}.tar.xz`],
          [`cli-build-${target}`, `divvun-runtime-unsigned-${target}`],
        ]
      ) {
        const step = all.find((step) => step.key === key)
        ok(step, `${key} for tag ${tag}`)
        const commands = [step.command].flat()
        ok(commands.includes(`rustup target add ${target}`))
        strictEqual(
          commands.at(-1),
          `buildkite-agent artifact upload ${artifact}`,
        )
        deepStrictEqual(step.env, { MACOSX_DEPLOYMENT_TARGET: "11.0" })
        deepStrictEqual(step.agents, { queue: "macos" })
      }
    }
  }
})
