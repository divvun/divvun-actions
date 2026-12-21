import * as path from "@std/path"
import * as builder from "~/builder.ts"
import { bundleLibreOfficeOutto } from "~/actions/divvunspell-libreoffice/bundle-outto.ts"
import logger from "~/util/log.ts"
import { makeTempDir } from "~/util/temp.ts"
import { resolveExtensionVersion } from "./version.ts"
import { downloadDivvunRuntimeLib } from "./runtime-dep.ts"
import { buildOxtregMacos, MACOS_TARGETS } from "./oxtreg-build.ts"

const OXT_ARTIFACT = "divvunspell-libreoffice-macos.oxt"
const INSTALLER_ARTIFACT = "divvunspell-libreoffice-macos.app.zip"

// LibreOffice is published for both kinds of Mac, and an extension for macOS
// as a whole, so the component in the .oxt has to run on both.
export async function runLibreOfficeExtensionMacosOxt() {
  using stage = await makeTempDir({ prefix: "divvun-runtime-lib-" })
  const extracted = (target: string, ...rest: string[]) =>
    path.join(stage.path, `libdivvun_runtime-${target}`, ...rest)
  const universal = path.join(stage.path, "universal")

  await builder.group("Downloading divvun-runtime libs", async () => {
    await Deno.mkdir(universal)
    for (const target of MACOS_TARGETS) {
      const download = path.join(stage.path, target)
      await Deno.mkdir(download)
      const archivePath = await downloadDivvunRuntimeLib(target, download)
      await builder.exec("tar", ["-xJf", archivePath, "-C", stage.path])
    }
    await builder.exec("lipo", [
      "-create",
      ...MACOS_TARGETS.map((t) => extracted(t, "lib", "libdivvun_runtime.a")),
      "-output",
      path.join(universal, "libdivvun_runtime.a"),
    ])
  })

  const env = {
    RUNTIME_LIB: universal,
    RUNTIME_INC: extracted(MACOS_TARGETS[0], "include"),
  }

  await builder.group("Testing", async () => {
    await builder.exec("make", ["-C", "native", "test"], { env })
  })

  await builder.group("Building .oxt", async () => {
    await builder.exec("./make-oxt-macos.sh", [], { env })
  })

  await builder.group("Uploading .oxt", async () => {
    await Deno.rename("macos.oxt", OXT_ARTIFACT)
    await builder.uploadArtifacts(OXT_ARTIFACT)
  })
}

export async function runLibreOfficeExtensionMacosInstaller() {
  using tempDir = await makeTempDir({ prefix: "lo-macos-installer-" })

  await builder.group("Downloading .oxt", async () => {
    await builder.downloadArtifacts(OXT_ARTIFACT, tempDir.path)
  })

  const oxtPath = path.join(tempDir.path, OXT_ARTIFACT)
  const version = await resolveExtensionVersion()
  const appOutputPath = path.resolve(tempDir.path, "Divvun for LibreOffice.app")

  let oxtregPath: string
  await builder.group("Building oxtreg", async () => {
    oxtregPath = await buildOxtregMacos(tempDir.path)
  })

  let payloadPath: string
  await builder.group("Building outto installer", async () => {
    const result = await bundleLibreOfficeOutto({
      platform: "macos",
      oxtPath,
      version,
      oxtregPath: oxtregPath!,
      outputPath: appOutputPath,
    })
    payloadPath = result.payloadPath
    logger.info(`outto produced ${payloadPath}`)
  })

  await builder.group("Archiving .app", async () => {
    // ditto into the cwd so the buildkite artifact key is just the basename.
    const archivePath = path.resolve(INSTALLER_ARTIFACT)
    await builder.exec("ditto", [
      "-c",
      "-k",
      "--keepParent",
      payloadPath!,
      archivePath,
    ])
    await builder.uploadArtifacts(INSTALLER_ARTIFACT, { cwd: Deno.cwd() })
  })
}
