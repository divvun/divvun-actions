import { deepEqual, equal, notEqual, ok } from "node:assert/strict"
import * as path from "@std/path"
import * as toml from "@std/toml"
import * as uuid from "@std/uuid"
import { OuttoBuilder } from "~/util/outto.ts"
import { makeTempDir } from "~/util/temp.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:giellalt/keyboard-sjd.git")

const { generateKbdInnoFromBundle } = await import("./iss.ts")
const { keyboardPackageId, loadWindowsLayouts } = await import("./layouts.ts")
const { addLayoutToOuttoManifest } = await import("./outto.ts")

const encoder = new TextEncoder()
const KBDGEN_NAMESPACE = await uuid.v5.generate(
  uuid.NAMESPACE_DNS,
  encoder.encode("divvun.no"),
)

async function writeFixtureBundle(root: string): Promise<string> {
  const bundle = path.join(root, "sjd.kbdgen")
  await Deno.mkdir(path.join(bundle, "layouts"), { recursive: true })
  await Deno.mkdir(path.join(bundle, "targets"), { recursive: true })
  await Deno.writeTextFile(
    path.join(bundle, "project.yaml"),
    [
      "organisation: Divvun",
      "copyright: Divvun",
      "locales:",
      "  en:",
      "    name: Kildin Sami",
      "    description: Kildin Sami keyboards",
    ].join("\n") + "\n",
  )
  await Deno.writeTextFile(
    path.join(bundle, "targets", "windows.yaml"),
    [
      "appName: Kildin Sami Keyboards",
      "version: 1.0.0",
      "build: 1",
      "url: https://divvun.no",
      "uuid: 11111111-2222-3333-4444-555555555555",
    ].join("\n") + "\n",
  )
  await Deno.writeTextFile(
    path.join(bundle, "layouts", "sjd-Cyrl-RU.yaml"),
    [
      "format: 4",
      "displayNames:",
      "  sjd-Cyrl-RU: Кӣллт са̄мь",
      "hardware:",
      "  windows: {}",
    ].join("\n") + "\n",
  )
  await Deno.writeTextFile(
    path.join(bundle, "layouts", "myv.yaml"),
    [
      "format: 4",
      "displayNames:",
      "  myv: Эрзянь",
      "targets:",
      "  windows:",
      "    id: myv.wi/1",
      "    locale: myv-Cyrl-RU",
      "hardware:",
      "  default: {}",
    ].join("\n") + "\n",
  )
  return bundle
}

Deno.test("loadWindowsLayouts names DLLs per toolchain and derives outto-convention product codes", async () => {
  using dir = await makeTempDir({ prefix: "layouts-test-" })
  const bundle = await writeFixtureBundle(dir.path)
  equal(keyboardPackageId(bundle), "no.divvun.keyboard.sjd")

  const v4Layouts = await loadWindowsLayouts(bundle, "v4")
  const prodLayouts = await loadWindowsLayouts(bundle, "production")

  const v4Sjd = v4Layouts.find((l) => l.locale === "sjd-Cyrl-RU")!
  const prodSjd = prodLayouts.find((l) => l.locale === "sjd-Cyrl-RU")!
  equal(v4Sjd.kbdId, "divvunkbd-sjd-Cyrl-RU")
  equal(v4Sjd.dllName, "divvunkbd-sjd-Cyrl-RU.dll")
  equal(prodSjd.kbdId, "kbdsjd-C")
  equal(prodSjd.dllName, "kbdsjd-C.dll")

  // Both toolchains derive the same outto-convention braced GUID product code
  // and retire both legacy Inno ({oldGuid) and previous outto ({oldGuid}) codes.
  const expectedGuid = await uuid.v5.generate(
    KBDGEN_NAMESPACE,
    encoder.encode("no.divvun.keyboard.sjd.sjd-Cyrl-RU"),
  )
  const expectedLegacyGuid = await uuid.v5.generate(
    KBDGEN_NAMESPACE,
    encoder.encode("kbdsjd-C"),
  )
  notEqual(expectedGuid, expectedLegacyGuid)
  for (const layout of [v4Sjd, prodSjd]) {
    equal(layout.guid, expectedGuid)
    equal(layout.productCode, `{${expectedGuid}}`)
    equal(layout.legacyGuid, expectedLegacyGuid)
    equal(layout.legacyProductCode, `{${expectedLegacyGuid}`)
    deepEqual(layout.retiredProductCodes, [
      `{${expectedLegacyGuid}`,
      `{${expectedLegacyGuid}}`,
    ])
  }

  // Explicit id is sanitized to the characters kbdl.metadata allows.
  const v4Myv = v4Layouts.find((l) => l.locale === "myv")!
  equal(v4Myv.kbdId, "divvunkbd-myvwi1")
  equal(v4Myv.dllName, "divvunkbd-myvwi1.dll")
  equal(v4Myv.languageCode, "myv-Cyrl-RU")
  const expectedMyvGuid = await uuid.v5.generate(
    KBDGEN_NAMESPACE,
    encoder.encode("no.divvun.keyboard.sjd.myvwi1"),
  )
  equal(v4Myv.productCode, `{${expectedMyvGuid}}`)
})

Deno.test("outto manifest retires both legacy product codes and installs the new braced GUID", async () => {
  using dir = await makeTempDir({ prefix: "outto-layout-test-" })
  const bundle = await writeFixtureBundle(dir.path)
  const payloadDir = path.join(dir.path, "payload")
  await Deno.mkdir(payloadDir)

  const [layout] = (await loadWindowsLayouts(bundle, "v4")).filter((l) =>
    l.locale === "sjd-Cyrl-RU"
  )
  const oBuilder = new OuttoBuilder(payloadDir, "windows")
    .id(keyboardPackageId(bundle))
    .name("Kildin Sami Keyboards")
    .version("1.0.0")
    .publisher("Divvun")
    .url("https://divvun.no")
    .privileges("admin")
    .architecture("any")
    .defaultDir("#{pf}/Kildin Sami Keyboards")

  const enableArgs = addLayoutToOuttoManifest(
    oBuilder,
    layout,
    "Kildin Sami Keyboards",
  )
  equal(
    enableArgs,
    `keyboard_enable -g "${layout.productCode}" -t "${layout.languageCode}"`,
  )

  const configPath = path.join(dir.path, "outto.toml")
  await oBuilder.write(configPath)
  const parsed = toml.parse(await Deno.readTextFile(configPath)) as {
    run: Array<{ phase: string; arguments: string }>
  }
  const afterInstall = parsed.run.filter((r) => r.phase === "after_install")
    .map((r) => r.arguments)
  const beforeUninstall = parsed.run.filter((r) =>
    r.phase === "before_uninstall"
  ).map((r) => r.arguments)

  deepEqual(afterInstall, [
    `keyboard_uninstall "{${layout.legacyGuid}"`,
    `keyboard_uninstall "{${layout.legacyGuid}}"`,
    `keyboard_install -t "sjd-Cyrl-RU" -g "${layout.productCode}" -d divvunkbd-sjd-Cyrl-RU.dll -n "Кӣллт са̄мь"`,
  ])
  deepEqual(beforeUninstall, [
    `keyboard_uninstall "${layout.productCode}"`,
  ])
})

Deno.test("Inno Setup script keeps legacy product code, legacy uninstall GUID, and kbd<...> DLL", async () => {
  using dir = await makeTempDir({ prefix: "iss-layout-test-" })
  const bundle = await writeFixtureBundle(dir.path)
  const payloadDir = path.join(dir.path, "payload")
  await Deno.mkdir(payloadDir)

  const layouts = await loadWindowsLayouts(bundle, "production")
  const sjd = layouts.find((l) => l.locale === "sjd-Cyrl-RU")!
  const issPath = await generateKbdInnoFromBundle(bundle, payloadDir, [sjd])
  const iss = await Deno.readTextFile(issPath)

  ok(iss.includes(`-g ""{{${sjd.legacyGuid}""`))
  ok(iss.includes("-d kbdsjd-C.dll"))
  ok(iss.includes(`keyboard_uninstall ""${sjd.legacyGuid}""`))
})
