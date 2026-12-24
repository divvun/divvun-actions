import { deepEqual } from "node:assert/strict"
import type { CommandStep } from "~/builder/pipeline.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:divvun/apertium-build.git")
Deno.env.delete("BUILDKITE_PLUGINS")

const builder = await import("~/builder.ts")
const { createCiPipeline } = await import("~/cli.ts")
const { TOOLS } = await import("./mod.ts")

async function stepKeys(branch: string, pullRequest = "false") {
  builder.env.repoName = "apertium-build"
  builder.env.repoPath = "divvun/apertium-build"
  builder.env.branch = branch
  builder.env.tag = undefined
  builder.env.pullRequest = pullRequest
  return (await createCiPipeline()).steps.flatMap((step) =>
    (step as CommandStep).key ?? []
  )
}

Deno.test("Apertium's tools are published from main alone", async () => {
  deepEqual(await stepKeys("main"), ["build", "publish"])
  deepEqual(await stepKeys("other"), ["build"])
  deepEqual(await stepKeys("main", "1"), ["build"])
})

Deno.test("the Dockerfile builds and gives out every tool", async () => {
  const dockerfile = await Deno.readTextFile(
    new URL("Dockerfile", import.meta.url),
  )
  const args = [...dockerfile.matchAll(/^ARG (\w+)_VERSION \1_SHA256$/gm)]
  const trees = [...dockerfile.matchAll(/^COPY --from=(\S+) \/out \/\1$/gm)]
  const names = Object.keys(TOOLS)
  deepEqual(
    args.map(([, name]) => name),
    names.map((name) => name.replaceAll("-", "_").toUpperCase()),
  )
  deepEqual(trees.map(([, name]) => name), names)
})
