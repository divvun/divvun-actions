import { deepStrictEqual, throws } from "node:assert/strict"
import * as path from "@std/path"
import * as toml from "@std/toml"
import { makeOuttoInstaller } from "~/actions/outto/lib.ts"
import { OuttoBuilder, type OuttoPlatform } from "~/util/outto.ts"
import { makeTempDir } from "~/util/temp.ts"

function manifest(platform: OuttoPlatform): OuttoBuilder {
  return new OuttoBuilder(".", platform)
    .id("no.divvun.outto.builder-test")
    .name("OuttoBuilder test")
    .version("1.0.0")
}

function windowsManifest(): OuttoBuilder {
  return manifest("windows")
    .defaultDir("#{pf}/Divvun/BuilderTest")
    .privileges("admin")
    .architecture("x64compatible")
    .file({ source: "fixture.txt", dest: "#{app}", arch: "x64compatible" })
    .retireWindows({
      name: "Old Manager",
      inno_app_id: "1C2D3E4F-5A6B-4C7D-8E9F-A0B1C2D3E4F5",
      processes: ["OldManager.exe"],
      services: ["old-service"],
      shortcuts: ["#{commonstartup}/Old Manager.lnk"],
      registry_keys: ["HKLM\\SOFTWARE\\Divvun\\Old Manager"],
    })
    .retireWindows({ name: "Old Service", services: ["older-service"] })
}

function macosManifest(): OuttoBuilder {
  return manifest("macos")
    .defaultDir("/usr/local/divvun-builder-test")
    .privileges("admin")
    .file({ source: "fixture.txt", dest: "#{app}" })
    .launchd({
      label: "no.divvun.outto.builder-test.daemon",
      scope: "daemon",
      program: "#{app}/daemon",
      exit_timeout: 60,
    })
    .retireMacos({
      name: "Old Manager",
      paths: ["#{applications}/Old Manager.app", "/Library/Caches/Old"],
      pkg_receipts: ["no.divvun.Old"],
      launchd: [{
        label: "no.divvun.old",
        scope: "daemon",
        plist: "#{launch_daemons}/no.divvun.old.plist",
      }],
    })
}

Deno.test("OuttoBuilder writes Windows [[retire]] entries in order, and x64compatible", () => {
  const written = toml.parse(windowsManifest().build())
  const pkg = written.package as Record<string, unknown>
  deepStrictEqual(pkg.architecture, "x64compatible")
  deepStrictEqual(written.retire, [
    {
      name: "Old Manager",
      inno_app_id: "1C2D3E4F-5A6B-4C7D-8E9F-A0B1C2D3E4F5",
      processes: ["OldManager.exe"],
      services: ["old-service"],
      shortcuts: ["#{commonstartup}/Old Manager.lnk"],
      registry_keys: ["HKLM\\SOFTWARE\\Divvun\\Old Manager"],
    },
    { name: "Old Service", services: ["older-service"] },
  ])
})

Deno.test("OuttoBuilder writes macOS [[retire]] entries and a launchd exit_timeout", () => {
  const written = toml.parse(macosManifest().build())
  deepStrictEqual(written.retire, [{
    name: "Old Manager",
    paths: ["#{applications}/Old Manager.app", "/Library/Caches/Old"],
    pkg_receipts: ["no.divvun.Old"],
    launchd: [{
      label: "no.divvun.old",
      scope: "daemon",
      plist: "#{launch_daemons}/no.divvun.old.plist",
    }],
  }])
  const [job] = written.launchd as Record<string, unknown>[]
  deepStrictEqual(job.exit_timeout, 60)
})

Deno.test("OuttoBuilder leaves [[retire]] out when there is none, and keeps each platform's to itself", () => {
  const plain = manifest("windows").defaultDir("#{pf}/Divvun/BuilderTest")
  deepStrictEqual("retire" in toml.parse(plain.build()), false)
  throws(
    () => plain.retireMacos({ name: "Old", paths: ["/Library/Old"] }),
    /only valid for platform "macos"/,
  )
  throws(
    () => manifest("macos").retireWindows({ name: "Old", services: ["old"] }),
    /only valid for platform "windows"/,
  )
})

function outtoInstalled(): boolean {
  try {
    return new Deno.Command("outto", { args: ["--version"] })
      .outputSync().success
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return false
    throw e
  }
}

// The outto on PATH reads the manifest of the system it runs on, and refuses
// one it cannot parse or finds invalid.
Deno.test({
  name: "outto builds an installer from the manifest OuttoBuilder writes",
  ignore: !["windows", "darwin"].includes(Deno.build.os) || !outtoInstalled(),
  fn: async () => {
    const target = Deno.build.os === "windows" ? "windows" : "macos"
    using stage = await makeTempDir({ prefix: "outto-builder-test-" })
    using output = await makeTempDir({ prefix: "outto-builder-test-out-" })
    await Deno.writeTextFile(path.join(stage.path, "fixture.txt"), "Fixture\n")
    const configPath = path.join(output.path, "outto.toml")
    const written = target === "windows" ? windowsManifest() : macosManifest()
    await written.write(configPath)
    await makeOuttoInstaller({
      configPath,
      sourceDir: stage.path,
      outputPath: path.join(
        output.path,
        target === "windows" ? "test.exe" : "test.app",
      ),
      target,
    })
  },
})
