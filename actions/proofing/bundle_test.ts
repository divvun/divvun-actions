import { deepStrictEqual, strictEqual } from "node:assert/strict"
import * as path from "@std/path"
import * as toml from "@std/toml"
import { testOuttoBuilds } from "~/util/outto_testing.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:giellalt/lang-sme.git")
Deno.env.delete("BUILDKITE_PLUGINS")
const { macosManifest, windowsManifest } = await import("./bundle.ts")

const props = {
  packageId: "proofing-se",
  releaseId: "x-proofing-se",
  langTag: "se",
  name: "North Sami (proofing)",
  version: "1.3.6-dev.20261221T183742Z+build.2013",
  buildNumber: 2013,
  drbPath: "bundle.drb",
}

Deno.test("the proofing installers put se.drb where its readers look for it and may read it", () => {
  const windows = toml.parse(
    windowsManifest("stage", { ...props, target: "windows" }).build(),
  )
  strictEqual(
    (windows.package as Record<string, unknown>).default_dir,
    "#{commonappdata}/Divvun/Proofing",
  )
  deepStrictEqual(windows.files, [
    { source: "se.drb", dest: "#{app}", overwrite: "always" },
  ])
  deepStrictEqual(windows.dirs, [{
    path: "#{app}",
    permissions: [{ identity: "*S-1-15-2-1", access: "read_execute" }],
  }])

  const macos = toml.parse(
    macosManifest("stage", { ...props, target: "macos" }).build(),
  )
  deepStrictEqual(macos.files, [{
    source: "no.divvun.proofing.se.bundle",
    dest: "#{library}/Services",
    bundle: true,
    overwrite: "always",
  }])
})

testOuttoBuilds(
  "outto builds the proofing installer",
  async (platform, dir) => {
    if (platform === "windows") {
      await Deno.writeTextFile(path.join(dir, "se.drb"), "drb")
      return windowsManifest(dir, { ...props, target: "windows" })
    }
    await Deno.mkdir(
      path.join(dir, "no.divvun.proofing.se.bundle", "Contents"),
      { recursive: true },
    )
    return macosManifest(dir, { ...props, target: "macos" })
  },
)
