import * as path from "@std/path"
import * as builder from "~/builder.ts"
import { makeOuttoInstaller, windowsOuttoSigning } from "~/actions/outto/lib.ts"
import sign from "~/services/windows-codesign.ts"
import * as target from "~/target.ts"
import { OuttoBuilder } from "~/util/outto.ts"
import { makeTempDir } from "~/util/temp.ts"

export const MSGRAMMAR_TARGET = "x86_64-pc-windows-msvc"
/**
 * What the product's files are named for. Its repository has the name in
 * crates/msgrammar-core/src/name.rs and its scripts: change them together.
 */
export const MSGRAMMAR_PRODUCT = "divvun-msproofing"
/** What Windows' Installed apps lists it as. Word has its name from the DLL. */
const DISPLAY_NAME = "Divvun MS Office Proofing"
export const MSGRAMMAR_PAYLOADS = [
  "divvun_msproofing_addin.dll",
  "divvun-msproofing-worker.exe",
  "divvun-msproofing-install.exe",
  "divvun-msproofing-probe.exe",
] as const
/** The build step's record of what it checked and built. */
export const MSGRAMMAR_BUILD_RECORD = "divvun-msproofing-build.json"
const SCRIPTS = [
  "Install-WordAddin.ps1",
  "Register-WordAddin.ps1",
  "New-WordAddinPackage.ps1",
] as const

export async function sha256(file: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    await Deno.readFile(file),
  )
  return Array.from(
    new Uint8Array(digest),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("")
}

const POWERSHELL = {
  command: "#{sys}/WindowsPowerShell/v1.0/powershell.exe",
  wait: true,
  show: "hidden",
  required: true,
} as const

/** The arguments that have PowerShell run the payload's script `script`. */
function runScript(script: typeof SCRIPTS[number], ...args: string[]): string {
  return [
    "-NoProfile -NonInteractive -ExecutionPolicy Bypass",
    `-File "#{app}/${script}"`,
    ...args,
  ].join(" ")
}

export function msgrammarManifest(stage: string, version: string): string {
  const manifest = new OuttoBuilder(stage, "windows")
    // The name the product had until December 2026. By it outto knows what it
    // updates: under another, both would be in Installed apps.
    .id("no.divvun.msgrammar")
    .name(DISPLAY_NAME)
    .publisher("Divvun")
    .version(version)
    .url("https://divvun.no/")
    .architecture("x64")
    .privileges("user")
    .defaultDir("#{localappdata}/Divvun/WordAddin/setup")
    .upgradePolicy("overwrite")
    .restartManager(false)
    .removeAppDirOnUninstall(false)
    .run({
      ...POWERSHELL,
      phase: "after_install",
      arguments: runScript("Install-WordAddin.ps1"),
    })
    // With Word open, unregistering leaves the copy of the add-in that Word has
    // loaded, and the worker's of the language bundles, for a later run of the
    // script to remove. After this there is none.
    .run({
      ...POWERSHELL,
      phase: "before_uninstall",
      arguments: '-NoProfile -NonInteractive -Command "' +
        "if (Get-Process WINWORD -ErrorAction SilentlyContinue) { " +
        "[Console]::Error.WriteLine('Close Word and uninstall again.'); exit 1 }" +
        '"',
    })
    // outto does this when the add-in is uninstalled, not when it is updated.
    .run({
      ...POWERSHELL,
      phase: "before_uninstall",
      arguments: runScript("Register-WordAddin.ps1", "-Unregister"),
    })
  for (const name of [...MSGRAMMAR_PAYLOADS, ...SCRIPTS, "INSTALL.md"]) {
    manifest.file({ source: name, dest: "#{app}", overwrite: "always" })
  }
  return manifest.build()
}

type BuildRecord = {
  version: number
  commit: string
  target: string
  signed: boolean
  checks: string[]
  files: Array<{ path: string; bytes: number; sha256: string }>
}

export async function verifyMsgrammarBuild(
  payloadDir: string,
  commit: string,
): Promise<BuildRecord> {
  const record: BuildRecord = JSON.parse(
    await Deno.readTextFile(path.join(payloadDir, MSGRAMMAR_BUILD_RECORD)),
  )
  if (
    record.version !== 1 || record.commit !== commit ||
    record.target !== MSGRAMMAR_TARGET || record.signed !== false ||
    !["format", "lint", "test", "powershell", "release-build"].every((check) =>
      record.checks.includes(check)
    )
  ) {
    throw new Error("Build provenance does not match the checked Windows build")
  }
  for (const name of MSGRAMMAR_PAYLOADS) {
    const file = path.join(payloadDir, name)
    const records = record.files.filter((f) =>
      f.path === `target/${MSGRAMMAR_TARGET}/release/${name}`
    )
    if (
      records.length !== 1 || records[0].bytes <= 0 ||
      records[0].bytes !== (await Deno.stat(file)).size ||
      records[0].sha256 !== await sha256(file)
    ) {
      throw new Error(`Build artifact does not match provenance: ${name}`)
    }
  }
  return record
}

export async function bundleMsgrammar(opts: {
  version: string
  payloadDir: string
  outputPath: string
  signed: boolean
}): Promise<{ installer: string; manifest: string; provenance: string }> {
  if (!builder.env.commit) throw new Error("Build commit is unavailable")
  const sourceBuild = await verifyMsgrammarBuild(
    opts.payloadDir,
    builder.env.commit,
  )
  using stage = await makeTempDir({ prefix: "msgrammar-outto-" })
  const hashes: Record<string, string> = {}
  for (const name of MSGRAMMAR_PAYLOADS) {
    const file = path.join(stage.path, name)
    await Deno.copyFile(path.join(opts.payloadDir, name), file)
    if (opts.signed) await sign(file)
    hashes[name] = await sha256(file)
  }
  for (const name of SCRIPTS) {
    await Deno.copyFile(path.join("scripts", name), path.join(stage.path, name))
    hashes[name] = await sha256(path.join(stage.path, name))
  }
  await Deno.copyFile("docs/install.md", path.join(stage.path, "INSTALL.md"))
  const configPath = path.join(stage.path, "outto.toml")
  await Deno.writeTextFile(
    configPath,
    msgrammarManifest(stage.path, opts.version),
  )
  await makeOuttoInstaller({
    configPath,
    sourceDir: stage.path,
    outputPath: path.resolve(opts.outputPath),
    target: "windows",
    compress: true,
    ...(opts.signed
      ? windowsOuttoSigning(
        path.join(target.projectPath, "bin/divvun-actions.bat"),
      )
      : {}),
  })
  const manifest = opts.outputPath.replace(/\.exe$/, ".outto.toml")
  const provenance = opts.outputPath.replace(/\.exe$/, ".build.json")
  await Deno.copyFile(configPath, manifest)
  await Deno.writeTextFile(
    provenance,
    JSON.stringify(
      {
        version: opts.version,
        commit: builder.env.commit,
        target: MSGRAMMAR_TARGET,
        divvun_actions_revision: target.gitHash,
        signed: opts.signed,
        installer_sha256: await sha256(opts.outputPath),
        manifest_sha256: await sha256(manifest),
        payload_sha256: hashes,
        source_build: sourceBuild,
      },
      null,
      2,
    ) + "\n",
  )
  return { installer: opts.outputPath, manifest, provenance }
}
