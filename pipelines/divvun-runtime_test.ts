import { deepStrictEqual, ok, rejects, strictEqual } from "node:assert/strict"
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

async function steps(
  tag?: string,
  pullRequest = "false",
): Promise<CommandStep[]> {
  builder.env.repoName = "divvun-runtime"
  builder.env.repoPath = "divvun/divvun-runtime"
  builder.env.branch = tag ?? "main"
  builder.env.tag = tag
  builder.env.pullRequest = pullRequest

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

const PHONES = ["phones-ios", "phones-android"]
const publishes = (step: CommandStep) =>
  [step.command].flat().some((command) =>
    command?.startsWith("divvun-actions run ") && command.endsWith("-publish")
  )

Deno.test("the phone packages are built and tested in every build but a release of the runtime", async () => {
  for (const build of [await steps(), await steps(undefined, "7")]) {
    const phones = build.filter((step) => PHONES.includes(step.key ?? ""))
    deepStrictEqual(phones.map((step) => step.agents), [
      { queue: "macos" },
      { queue: "linux" },
    ])
    const [ios, android] = phones.map((step) => [step.command].flat())
    for (const commands of [ios, android]) {
      ok(commands.includes("rustup component add rust-src"))
    }
    ok(ios.some((command) => command?.startsWith("./x test-ios ")))
    ok(ios.includes(
      "buildkite-agent artifact upload target/ios/DivvunRuntime-0.4.0.zip",
    ))
    ok(android.some((command) => command?.includes("-p bindings/java build ")))
    ok(android.includes("./x build-android"))
    ok(android.some((command) => command?.includes("publishToMavenLocal")))
  }
  strictEqual(
    (await steps("v0.4.0")).some((step) => PHONES.includes(step.key ?? "")),
    false,
  )
})

Deno.test({
  name: "the Android step fails with a beta NDK or one too old",
  ignore: Deno.build.os === "windows",
  async fn() {
    const android = (await steps()).find((step) => step.key === PHONES[1])
    const commands = [android?.command].flat().map((command) => command ?? "")
    const check = commands.slice(
      0,
      commands.indexOf("rustup component add rust-src"),
    )
    strictEqual(check.length, 2)
    // Buildkite reads $$ as one dollar sign when the pipeline is uploaded.
    const script = check.join("\n").replaceAll("$$", "$")
    using ndk = await makeTempDir()
    const exitCode = async (revision: string) => {
      await Deno.writeTextFile(
        `${ndk.path}/source.properties`,
        `Pkg.Desc = Android NDK\nPkg.Revision = ${revision}\nPkg.BaseRevision = 30.0.16248370\n`,
      )
      const { code } = await new Deno.Command("bash", {
        args: ["-e", "-c", script],
        env: { ANDROID_NDK_HOME: ndk.path },
        stderr: "null",
      }).output()
      return code
    }
    for (const final of ["30.0.16248370", "28.2.13676358"]) {
      strictEqual(await exitCode(final), 0, final)
    }
    for (
      const refused of [
        "30.0.16138531-beta3",
        "28.0.12433566-beta1",
        "27.3.13750724",
        "",
      ]
    ) {
      strictEqual(await exitCode(refused), 1, refused)
    }
  },
})

Deno.test("a tag mobile/v<version> builds only the phone packages, and publishes them once both have passed", async () => {
  const release = await steps("mobile/v0.4.0")
  deepStrictEqual(
    release.filter((step) => !publishes(step)).map((step) => step.key),
    PHONES,
  )
  deepStrictEqual(
    release.filter(publishes).map((step) => [step.command, step.depends_on]),
    [
      ["divvun-actions run divvun-runtime-swift-publish", PHONES],
      ["divvun-actions run divvun-runtime-maven-publish", PHONES],
    ],
  )
})

Deno.test("no other build publishes the phone packages", async () => {
  for (
    const build of [
      await steps(),
      await steps("v0.4.0"),
      await steps("mobile/v0.4.0", "7"),
    ]
  ) {
    strictEqual(
      build.some((step) =>
        [step.command].flat().some((command) =>
          /divvun-runtime-(swift|maven)-publish/.test(command ?? "")
        )
      ),
      false,
    )
  }
})

Deno.test("a mobile tag at another version than the crate's builds nothing", async () => {
  for (const tag of ["mobile/v0.4.1", "mobile/v0.4.0-rc.1"]) {
    await rejects(steps(tag), /Cargo\.toml is at 0\.4\.0/, tag)
  }
})
