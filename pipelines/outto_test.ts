import { deepEqual, equal, ok } from "node:assert/strict"
import type { CommandStep, Step } from "~/builder/pipeline.ts"
import { makeTempDir } from "~/util/temp.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:divvun/outto.git")
Deno.env.delete("BUILDKITE_PLUGINS")

const builder = await import("~/builder.ts")
const { createCiPipeline } = await import("~/cli.ts")
const { versions } = await import("~/docker/versions.ts")

const TARGETS = [
  "x86_64-pc-windows-msvc",
  "aarch64-apple-darwin",
  "x86_64-apple-darwin",
]

function commandSteps(steps: Step[]): CommandStep[] {
  return steps.flatMap((step) => {
    if ("group" in step) return commandSteps(step.steps)
    return "command" in step ? [step as CommandStep] : []
  })
}

// The pipeline is generated in an outto checkout, and reads its version there.
async function steps(
  build: { pullRequest?: string } = {},
): Promise<Map<string, { step: CommandStep; script: string }>> {
  builder.env.repoName = "outto"
  builder.env.repoPath = "divvun/outto"
  builder.env.branch = "main"
  builder.env.tag = undefined
  builder.env.pullRequest = build.pullRequest ?? "false"

  using checkout = await makeTempDir({ prefix: "outto-" })
  await Deno.mkdir(`${checkout.path}/crates/cli`, { recursive: true })
  await Deno.writeTextFile(
    `${checkout.path}/crates/cli/Cargo.toml`,
    '[package]\nname = "outto-cli"\nversion = "0.1.0"\n',
  )
  const cwd = Deno.cwd()
  Deno.chdir(checkout.path)
  try {
    const all = commandSteps((await createCiPipeline()).steps)
    return new Map(all.map((step) => [
      step.key ?? step.label ?? "",
      { step, script: [step.command ?? []].flat().join("\n") },
    ]))
  } finally {
    Deno.chdir(cwd)
  }
}

Deno.test("outto is built, tested and signed for Windows and both kinds of Mac", async () => {
  const all = await steps()
  for (const target of TARGETS) {
    ok(all.get(`build-${target}`)?.script.includes(`--target ${target}`))
    ok(all.has(`test-${target}`))
    ok(all.has(`sign-${target}`))
  }
  ok(
    all.get("test-x86_64-apple-darwin")!.script.includes(
      "cargo +nightly test --target x86_64-apple-darwin",
    ),
  )
})

Deno.test("outto is built and tested on Windows with the image's nightly", async () => {
  const all = await steps()
  const nightly = versions.rustNightly
  for (const key of ["build", "test"]) {
    const { script } = all.get(`${key}-x86_64-pc-windows-msvc`)!
    ok(script.startsWith(`rustup toolchain install ${nightly} `))
    ok(script.includes(`cargo +${nightly} ${key} `))
    ok(!script.includes("+nightly "))
  }
})

Deno.test("a universal installer is tried before anything is published", async () => {
  const { step, script } = (await steps()).get("check-universal-apple-darwin")!
  deepEqual(step.agents, { queue: "macos" })
  deepEqual(step.depends_on, [
    "build-aarch64-apple-darwin",
    "build-x86_64-apple-darwin",
  ])
  for (
    const [dir, name] of [
      ["bin", "outto"],
      ["libexec", "outto-gui"],
      ["libexec", "outto-uninstall"],
      ["libexec", "outto-sfx-macos"],
    ]
  ) {
    ok(
      script.includes(
        "rcodesign macho-universal-create --output " +
          `target/universal-apple-darwin/toolkit/${dir}/${name} ` +
          `target/aarch64-apple-darwin/release/${name} ` +
          `target/x86_64-apple-darwin/release/${name}\n`,
      ),
      `${name} is not joined in:\n${script}`,
    )
  }
  ok(
    script.endsWith(
      "scripts/check-macos-installer.sh target/universal-apple-darwin/toolkit arm64 x86_64",
    ),
  )

  const publish = (await steps()).get("Publish (Dev)")!
  deepEqual(publish.step.depends_on, [
    ...TARGETS.map((target) => `sign-${target}`),
    "check-universal-apple-darwin",
  ])
})

Deno.test("a pull request to outto tries the universal installer and signs nothing", async () => {
  const all = await steps({ pullRequest: "7" })
  ok(all.has("check-universal-apple-darwin"))
  for (const key of all.keys()) {
    equal(/sign|publish/i.test(key), false, key)
  }
})
