import { deepStrictEqual, strictEqual } from "node:assert/strict"
import * as path from "@std/path"
import * as toml from "@std/toml"
import { testOuttoBuilds } from "~/util/outto_testing.ts"
import { makeTempDir } from "~/util/temp.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:giellalt/lang-sme.git")
Deno.env.delete("BUILDKITE_PLUGINS")
const { macosManifest, makeMacosBundle, windowsManifest } = await import(
  "./bundle.ts"
)

const props = {
  packageId: "proofing-sme",
  langTag: "se",
  name: "North Sami (proofing)",
  version: "1.3.6-dev.20261221T183742Z+build.2013",
  buildNumber: 2013,
  drbs: [{ name: "se", path: "build/tools/grammarcheckers/bundle.drb" }],
}

/** proofing-crk, with a file in `dir` for each of its .drbs. */
async function crkProps(dir: string) {
  const drbs = ["crk", "crk-Cans", "crk-x-macron"].map((name) => ({
    name,
    path: path.join(dir, `${name}-built.drb`),
  }))
  for (const { name, path } of drbs) await Deno.writeTextFile(path, name)
  return {
    ...props,
    packageId: "proofing-crk",
    langTag: "crk",
    drbs,
  }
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

Deno.test("the variants' .drbs go beside the language's own", async () => {
  using dir = await makeTempDir({ prefix: "proofing-variants-test-" })
  const crk = await crkProps(dir.path)
  const windows = toml.parse(
    windowsManifest("stage", { ...crk, target: "windows" }).build(),
  )
  deepStrictEqual(
    windows.files,
    ["crk.drb", "crk-Cans.drb", "crk-x-macron.drb"].map((source) => ({
      source,
      dest: "#{app}",
      overwrite: "always",
    })),
  )

  const bundle = await makeMacosBundle(dir.path, { ...crk, target: "macos" })
  strictEqual(path.basename(bundle), "no.divvun.proofing.crk.bundle")
  const resources = path.join(bundle, "Contents", "Resources")
  for (const { name } of crk.drbs) {
    strictEqual(
      await Deno.readTextFile(path.join(resources, `${name}.drb`)),
      name,
    )
  }
})

testOuttoBuilds(
  "outto builds the proofing installer",
  async (platform, dir) => {
    const crk = await crkProps(dir)
    if (platform === "windows") {
      for (const { name, path: drb } of crk.drbs) {
        await Deno.rename(drb, path.join(dir, `${name}.drb`))
      }
      return windowsManifest(dir, { ...crk, target: "windows" })
    }
    await makeMacosBundle(dir, { ...crk, target: "macos" })
    return macosManifest(dir, { ...crk, target: "macos" })
  },
)
