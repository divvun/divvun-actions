// Build the proofing packages.
//
// A proofing package holds a language's Divvun Runtime Bundles (.drb): its own,
// <tag>.drb, with spelling and, where the language has it, grammar, and one with
// spelling alone for each variant, such as crk-Cans.drb in proofing-crk. Every
// program finds a language by its .drb's name, in one place on each system:
//
//   macOS:   outto .app that installs no.divvun.proofing.<tag>.bundle, whose
//            Contents/Resources holds every .drb, into /Library/Services. The
//            consumers scan the Services dir and match the no.divvun.proofing.
//            prefix.
//   Windows: outto .exe that installs every .drb into
//            %ProgramData%\Divvun\Proofing.
//   box:     one .pkt.box for Linux, iOS and Android, holding every .drb in
//            share/divvun/proofing. On Linux the LibreOffice extension looks
//            for them there under a prefix such as /usr. The keyboards read
//            them in place, from the box, so they are stored uncompressed.
//
// The package is named for the repository, proofing-sme, and what it installs
// for the language, se. Each artifact is uploaded as a Pahkat artifact
// (util/pahkat_artifacts.ts). The GitHub release has the installers too, and
// its deploy (pipelines/lang/mod.ts) makes its own Linux .pkt.tar.zst from the
// .drbs.

import * as path from "@std/path"
import { makeOuttoInstaller } from "~/actions/outto/lib.ts"
import macosSign from "~/services/macos-codesign.ts"
import type { ProofingDrb } from "~/actions/proofing/source.ts"
import * as target from "~/target.ts"
import { APP_CODESIGN_ID, codesignBundle } from "~/util/codesign-bundle.ts"
import { uploadPahkatArtifact } from "~/util/pahkat_artifacts.ts"
import { createPktBox } from "~/util/pkt_box.ts"
import { Ditto } from "~/util/shared.ts"
import { makeTempDir } from "~/util/temp.ts"
import { OuttoBuilder } from "~/util/outto.ts"
import logger from "~/util/log.ts"

const PUBLISHER = "Universitetet i Tromsø - Norges arktiske universitet"
const PROJECT_URL = "http://divvun.no/"
/** Stable DNS-style bundle prefix the consumers match on. */
const BUNDLE_PREFIX = "no.divvun.proofing"

export type ProofingTarget = "macos" | "windows" | "box"

export type ProofingBundleProps = {
  target: ProofingTarget
  /** Package id, e.g. proofing-sme. */
  packageId: string
  /** BCP-47 tag, e.g. se. Names the install and (macOS) the bundle dir. */
  langTag: string
  /** Human-readable installer name. */
  name: string
  version: string
  buildNumber: number
  /** Every .drb of the package, each installed as <name>.drb. */
  drbs: ProofingDrb[]
  /** Every language tag they serve, `servedTags()`. */
  languages: string[]
}

export type ProofingBundleOutput = {
  /** The Buildkite artifact the payload was uploaded as. */
  payloadPath: string
  unsigned: boolean
}

export default async function proofingBundle(
  props: ProofingBundleProps,
): Promise<ProofingBundleOutput> {
  logger.debug(
    `Proofing bundle for ${props.target} ${props.langTag} v${props.version}`,
  )
  switch (props.target) {
    case "macos":
      return await buildMacOS(props)
    case "windows":
      return await buildWindows(props)
    case "box":
      return await buildBox(props)
  }
}

// ── macOS ──────────────────────────────────────────────────────────────────

function macosBundleName(props: ProofingBundleProps): string {
  return `${BUNDLE_PREFIX}.${props.langTag}.bundle`
}

/** The manifest of the installer that packages the proofing bundle in `stage`. */
export function macosManifest(
  stage: string,
  props: ProofingBundleProps,
): OuttoBuilder {
  const bundleName = macosBundleName(props)
  return new OuttoBuilder(stage, "macos")
    // outto requires a reverse-DNS package id (must contain a dot). The
    // package's own id lives in the artifact filename only; this matches the
    // bundle's CFBundleIdentifier.
    .id(`${BUNDLE_PREFIX}.${props.langTag}`)
    .name(props.name)
    .version(props.version)
    .publisher(PUBLISHER)
    .url(PROJECT_URL)
    .defaultDir(`#{library}/Services/${bundleName}`)
    .privileges("admin")
    .upgradePolicy("overwrite")
    .removeAppDirOnUninstall(true)
    .file({
      source: bundleName,
      dest: "#{library}/Services",
      bundle: true,
      overwrite: "always",
    })
}

/** Make the proofing bundle in `stage`, unsigned, and return its path. */
export async function makeMacosBundle(
  stage: string,
  props: ProofingBundleProps,
): Promise<string> {
  const bundleDir = path.join(stage, macosBundleName(props))
  const resourcesDir = path.join(bundleDir, "Contents", "Resources")
  await Deno.mkdir(resourcesDir, { recursive: true })
  await stageDrbs(resourcesDir, props)
  await Deno.writeTextFile(
    path.join(bundleDir, "Contents", "Info.plist"),
    bundleInfoPlist(props),
  )
  return bundleDir
}

async function buildMacOS(
  props: ProofingBundleProps,
): Promise<ProofingBundleOutput> {
  using stage = await makeTempDir({ prefix: "outto-proofing-mac-" })

  const bundleDir = await makeMacosBundle(stage.path, props)

  // Sign the bundle before outto packages it, so the signature is preserved.
  await codesignBundle(bundleDir, APP_CODESIGN_ID)

  const configPath = path.join(stage.path, "outto.toml")
  await macosManifest(stage.path, props).write(configPath)

  const outputName = `${props.packageId}_${props.version}_noarch-macos.app`
  const outputPath = path.resolve(outputName)

  const result = await makeOuttoInstaller({
    configPath,
    sourceDir: stage.path,
    outputPath,
    target: "macos",
  })

  // Notarise + staple the installer .app.
  await macosSign(result.path)

  // Buildkite artifact upload wants a file: ditto-zip the .app (preserves the
  // signature, xattrs and symlinks).
  const uploadPath = `${result.path}.zip`
  await Ditto.zipApp(result.path, uploadPath)
  logger.debug(`Zipped .app for upload: ${uploadPath}`)

  const artifact = await uploadPahkatArtifact(props.packageId, uploadPath)
  return { payloadPath: artifact, unsigned: false }
}

// ── Windows ──────────────────────────────────────────────────────────────────

/** The manifest of the installer that packages the .drbs in `stage`. */
export function windowsManifest(
  stage: string,
  props: ProofingBundleProps,
): OuttoBuilder {
  // Install into the shared %ProgramData%\Divvun\Proofing dir (#{commonappdata}
  // = %ProgramData%). removeAppDirOnUninstall stays false so removing one
  // language leaves the shared dir (and other languages' .drb) intact; outto
  // still removes the .drb files it tracks.
  const installer = new OuttoBuilder(stage, "windows")
    // outto requires a reverse-DNS package id (must contain a dot). The
    // package's own id lives in the artifact filename only.
    .id(`${BUNDLE_PREFIX}.${props.langTag}`)
    .name(props.name)
    .version(props.version)
    .publisher(PUBLISHER)
    .url(PROJECT_URL)
    .privileges("admin")
    .architecture("any")
    .defaultDir("#{commonappdata}/Divvun/Proofing")
    .upgradePolicy("overwrite")
    .removeAppDirOnUninstall(false)
    // Windows runs a spell check provider, such as WinDivvun, in an app
    // container, which opens only what ALL APPLICATION PACKAGES may read, and
    // %ProgramData% does not let it. By SID, as Windows translates the name.
    // The bundles inherit it, those already there included.
    .dir({
      path: "#{app}",
      permissions: [{ identity: "*S-1-15-2-1", access: "read_execute" }],
    })
  for (const { name } of props.drbs) {
    installer.file({
      source: `${name}.drb`,
      dest: "#{app}",
      overwrite: "always",
    })
  }
  return installer
}

async function buildWindows(
  props: ProofingBundleProps,
): Promise<ProofingBundleOutput> {
  using stage = await makeTempDir({ prefix: "outto-proofing-win-" })

  await stageDrbs(stage.path, props)

  const configPath = path.join(stage.path, "outto.toml")
  await windowsManifest(stage.path, props).write(configPath)

  const outputName = `${props.packageId}_${props.version}_noarch-windows.exe`
  const outputPath = path.resolve(outputName)

  // Sign command: existing divvun-actions.bat wraps signtool.
  const signCommand = `${target.projectPath}\\bin\\divvun-actions.bat sign`

  let result: { path: string; unsigned: boolean }
  try {
    result = await makeOuttoInstaller({
      configPath,
      sourceDir: stage.path,
      outputPath,
      target: "windows",
      signCommand,
    })
  } catch (err) {
    logger.warning(
      `outto build with signing failed: ${
        err instanceof Error ? err.message : String(err)
      }`,
    )
    logger.warning("Retrying outto build without signing...")
    const unsignedOutput = path.resolve(
      `${props.packageId}_${props.version}_noarch-windows.UNSIGNED.exe`,
    )
    result = await makeOuttoInstaller({
      configPath,
      sourceDir: stage.path,
      outputPath: unsignedOutput,
      target: "windows",
    })
  }

  const artifact = await uploadPahkatArtifact(props.packageId, result.path)
  return { payloadPath: artifact, unsigned: result.unsigned }
}

// ── Linux, iOS and Android ───────────────────────────────────────────────────

/** Pack the .drbs into the package's box, `archive`. */
export async function makeProofingBox(
  archive: string,
  props: ProofingBundleProps,
): Promise<void> {
  await createPktBox(archive, {
    pkg: props.packageId,
    version: props.version,
    files: props.drbs.map(({ name, path }) => ({
      path,
      at: `share/divvun/proofing/${name}.drb`,
      stored: true,
    })),
  })
}

async function buildBox(
  props: ProofingBundleProps,
): Promise<ProofingBundleOutput> {
  const outputName = `${props.packageId}_${props.version}_noarch.pkt.box`
  const outputPath = path.resolve(outputName)
  await makeProofingBox(outputPath, props)
  logger.debug(`Created the proofing box at ${outputPath}`)

  const artifact = await uploadPahkatArtifact(props.packageId, outputPath)
  return { payloadPath: artifact, unsigned: false }
}

// ── helpers ──────────────────────────────────────────────────────────────────

/** Copy the package's .drbs into `dir`, each under its own name. */
async function stageDrbs(
  dir: string,
  { drbs }: ProofingBundleProps,
): Promise<void> {
  for (const { name, path: drb } of drbs) {
    await Deno.copyFile(drb, path.join(dir, `${name}.drb`))
  }
}

/**
 * Info.plist for the proofing bundle. macOS offers a spelling language only
 * when a bundle in a Services folder names it under NSServices, as the old
 * speller bundles do (actions/speller/bundle-macos.ts), and asks the service
 * named there, MacDivvun, to check it. So NSLanguages has every tag the
 * bundle serves: MacDivvun registers a .drb's own by its name, and the
 * regional ones by the locales it records.
 */
function bundleInfoPlist(
  { langTag: tag, languages, version, buildNumber: build }: ProofingBundleProps,
): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>CFBundleDevelopmentRegion</key>
\t<string>en</string>
\t<key>CFBundleIdentifier</key>
\t<string>${BUNDLE_PREFIX}.${tag}</string>
\t<key>CFBundleName</key>
\t<string>${tag}</string>
\t<key>CFBundlePackageType</key>
\t<string>BNDL</string>
\t<key>CFBundleShortVersionString</key>
\t<string>${version}</string>
\t<key>CFBundleVersion</key>
\t<string>${build}</string>
\t<key>NSHumanReadableCopyright</key>
\t<string>See license file.</string>
\t<key>NSServices</key>
\t<array>
\t\t<dict>
\t\t\t<key>NSExecutable</key>
\t\t\t<string>MacDivvun</string>
\t\t\t<key>NSLanguages</key>
\t\t\t<array>
${languages.map((tag) => `\t\t\t\t<string>${tag}</string>`).join("\n")}
\t\t\t</array>
\t\t\t<key>NSMenuItem</key>
\t\t\t<dict/>
\t\t\t<key>NSPortName</key>
\t\t\t<string>MacDivvun</string>
\t\t\t<key>NSSpellChecker</key>
\t\t\t<string>MacDivvun</string>
\t\t</dict>
\t</array>
</dict>
</plist>`
}
