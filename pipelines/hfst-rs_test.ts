import { equal, ok } from "node:assert/strict"
import type { CommandStep, Step } from "~/builder/pipeline.ts"
import { makeTempDir } from "~/util/temp.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:divvun/hfst-rs.git")
Deno.env.delete("BUILDKITE_PLUGINS")

const builder = await import("~/builder.ts")
const { createCiPipeline } = await import("~/cli.ts")

function commandSteps(steps: Step[]): CommandStep[] {
  return steps.flatMap((step) => {
    if ("group" in step) return commandSteps(step.steps)
    return "command" in step ? [step as CommandStep] : []
  })
}

// The pipeline is generated in an hfst-rs checkout, and reads the wasm-bindgen
// pin from it.
async function steps(
  build: { tag?: string; pullRequest?: string } = {},
): Promise<CommandStep[]> {
  builder.env.repoName = "hfst-rs"
  builder.env.repoPath = "divvun/hfst-rs"
  builder.env.branch = "main"
  builder.env.tag = build.tag
  builder.env.pullRequest = build.pullRequest ?? "false"

  using checkout = await makeTempDir({ prefix: "hfst-rs-" })
  const wasm = `${checkout.path}/crates/hfst-wasm`
  await Deno.mkdir(wasm, { recursive: true })
  await Deno.writeTextFile(
    `${wasm}/Cargo.toml`,
    '[dependencies]\nwasm-bindgen = "=0.2.118"\n',
  )
  const cwd = Deno.cwd()
  Deno.chdir(checkout.path)
  try {
    return commandSteps((await createCiPipeline()).steps)
  } finally {
    Deno.chdir(cwd)
  }
}

const running = (action: string) => (step: CommandStep) =>
  step.command === `divvun-actions run ${action}`

function waitsFor(step: CommandStep, key: string): boolean {
  return [step.depends_on ?? []].flat().some((dependency) =>
    typeof dependency === "string"
      ? dependency === key
      : dependency.step === key
  )
}

Deno.test("a pull request runs hfst-rs's test suite under its ci nextest profile", async () => {
  const checks = (await steps({ pullRequest: "9" })).find((step) =>
    step.key === "checks"
  )
  ok(checks)
  ok(
    [checks.command].flat().includes(
      "cargo nextest run --locked --workspace --profile ci",
    ),
  )
})

Deno.test("a pull request runs clippy over hfst-rs without default features", async () => {
  const checks = (await steps({ pullRequest: "9" })).find((step) =>
    step.key === "checks"
  )
  ok(checks)
  const command = [checks.command].flat()
  for (
    const run of [
      "cargo clippy --locked --workspace --all-targets --no-default-features",
      "cargo clippy --locked -p hfst --all-targets --no-default-features",
      "cargo clippy --locked -p hfst-cli --no-default-features",
    ]
  ) {
    ok(command.includes(run), run)
  }
})

Deno.test("dev-latest and a tools release wait for hfst-rs's checks", async () => {
  for (const tag of [undefined, "v0.2.0"]) {
    const publish = (await steps({ tag })).find(running("hfst-rs-publish"))
    ok(publish, `a publish step for tag ${tag}`)
    ok(waitsFor(publish, "checks"), `tag ${tag} publishes after the checks`)
  }
})

Deno.test("a package tag runs that package's checks, not the workspace's", async () => {
  const all = await steps({ tag: "python/v0.3.0" })
  equal(all.some((step) => step.key === "checks"), false)
  const publish = all.find(running("hfst-rs-pypi-publish"))
  ok(publish)
  ok(waitsFor(publish, "python-typecheck"))
})
