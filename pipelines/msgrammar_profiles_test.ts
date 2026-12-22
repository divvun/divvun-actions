import { deepStrictEqual, ok, rejects, strictEqual } from "node:assert/strict"
import * as toml from "@std/toml"
import type { CommandStep } from "~/builder/pipeline.ts"
import {
  edition,
  newestProfiles,
  nothing,
  withCheckout,
} from "~/pipelines/msgrammar_testing.ts"
import { commandRequiresTrustedContext } from "~/util/privileged_action.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:divvun/divvun-msproofing.git")
Deno.env.delete("BUILDKITE_PLUGINS")
const { wordProfilesManifest, wordProfilesSteps, workspaceLicense } =
  await import("~/pipelines/msgrammar-profiles.ts")

Deno.test("only an edition of the profiles the server lacks is published", async () => {
  for (
    const [answer, count] of [
      [newestProfiles("1.0.1-dev.20261225T101500Z+build.7"), 0],
      [newestProfiles("1.0.0-dev.20261225T101500Z+build.6"), 3],
      [nothing, 3],
      [() => new Response(null, { status: 502 }), 3],
    ] as const
  ) {
    await withCheckout(edition("1.0.1"), answer, async () => {
      const steps: CommandStep[] = await wordProfilesSteps("build")
      strictEqual(steps.length, count)
      if (count === 0) return
      deepStrictEqual(steps.map((step) => step.depends_on), [
        "build",
        steps[0].key,
        steps[1].key,
      ])
      // Each signs or publishes, so an untrusted build has none of them.
      ok(
        steps.every((step) => commandRequiresTrustedContext(`${step.command}`)),
      )
    })
  }
})

Deno.test("the profiles are installed with their signature where the add-in looks", () => {
  const version = "1.0.1-dev.20261225T101500Z+build.7"
  const manifest = toml.parse(wordProfilesManifest(".", version).build())
  const pkg = manifest.package as Record<string, unknown>
  strictEqual(pkg.default_dir, "#{commonappdata}/Divvun/WordProfiles")
  strictEqual(pkg.privileges, "admin")
  strictEqual(pkg.version, version)
  deepStrictEqual(
    (manifest.files as { source: string }[]).map((file) => file.source),
    ["word-profiles.json", "BLAKE3SUMS", "BLAKE3SUMS.minisig"],
  )
})

Deno.test("neither package is published without a licence", async () => {
  const cargo = (line: string) => ({
    "Cargo.toml": `[workspace.package]\n${line}\n`,
  })
  await withCheckout(cargo('version = "0.1.0"'), nothing, async () => {
    await rejects(workspaceLicense(), /has no license/)
  })
  const license = "Apache-2.0 OR MIT"
  await withCheckout(cargo(`license = "${license}"`), nothing, async () => {
    deepStrictEqual(await workspaceLicense(), { license })
  })
})
