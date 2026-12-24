import { deepEqual, equal, rejects } from "node:assert/strict"
import type { CommandStep, Step } from "~/builder/pipeline.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:divvun/kbdgen.git")
Deno.env.delete("BUILDKITE_PLUGINS")

const builder = await import("~/builder.ts")
const { createCiPipeline } = await import("~/cli.ts")
const { kbdgenPrerelease } = await import("~/actions/kbdgen/v4.ts")
const { runKbdgenPublish } = await import("./v4.ts")

function commandSteps(steps: Step[]): CommandStep[] {
  return steps.flatMap((step) => {
    if ("group" in step) return commandSteps(step.steps)
    return "command" in step ? [step as CommandStep] : []
  })
}

async function publishStep(branch: string, pullRequest = "false") {
  builder.env.repoName = "kbdgen"
  builder.env.repoPath = "divvun/kbdgen"
  builder.env.branch = branch
  builder.env.tag = undefined
  builder.env.pullRequest = pullRequest
  return commandSteps((await createCiPipeline()).steps).find((step) =>
    step.command === "divvun-actions run kbdgen-publish"
  )
}

Deno.test("kbdgen's main and v4 branches each replace their own prerelease", async () => {
  for (const [branch, tag] of [["main", "dev-latest"], ["v4", "v4-latest"]]) {
    const step = await publishStep(branch)
    equal(step?.label, `Publish (${tag})`)
    equal(step?.concurrency_group, `kbdgen/${tag}`)
    equal(
      (step?.depends_on as string[]).includes(
        "sign-windows-x86_64-pc-windows-msvc",
      ),
      true,
    )
    equal(kbdgenPrerelease()?.tag, tag)
  }
  deepEqual(
    [await publishStep("feature"), await publishStep("main", "7")],
    [undefined, undefined],
  )
  await rejects(runKbdgenPublish(), /needs a push to the main or v4 branch/)
})
