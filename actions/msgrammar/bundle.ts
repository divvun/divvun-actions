import * as path from "@std/path"
import * as toml from "@std/toml"
import * as builder from "~/builder.ts"
import { makeOuttoInstaller, windowsOuttoSigning } from "~/actions/outto/lib.ts"
import sign from "~/services/windows-codesign.ts"
import * as target from "~/target.ts"
import { makeTempDir } from "~/util/temp.ts"

export const MSGRAMMAR_TARGET = "x86_64-pc-windows-msvc"
/**
 * What the product's files are named for. Its repository has the name in
 * crates/msgrammar-core/src/name.rs and its scripts: change them together.
 */
export const MSGRAMMAR_PRODUCT = "divvun-msproofing"
export const MSGRAMMAR_PAYLOADS = [
  "divvun_msproofing_addin.dll",
  "divvun-msproofing-worker.exe",
  "divvun-msproofing-install.exe",
  "divvun-msproofing-probe.exe",
] as const
/** The build step's record of what it checked and built. */
export const MSGRAMMAR_BUILD_RECORD = "divvun-msproofing-build.json"
/** What is installed. The rest is for whoever looks into a fault. */
const INSTALLED = [
  "divvun_msproofing_addin.dll",
  "divvun-msproofing-worker.exe",
] as const
/** Writes what the installed files need beside them. */
const PREPARER = "divvun-msproofing-install.exe"
const LICENSES = ["LICENSE-APACHE", "LICENSE-MIT"] as const
/** The product's own manifest of its installer, in its repository. */
const MANIFEST = "installer/outto.toml"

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

type Manifest = { package: { id: string; version: string } }

async function readManifest(): Promise<Manifest> {
  return toml.parse(await Deno.readTextFile(MANIFEST)) as Manifest
}

/** The id outto and Pahkat know the installed product by. */
export async function msgrammarOuttoId(): Promise<string> {
  return (await readManifest()).package.id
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
  for (const name of INSTALLED) {
    const file = path.join(stage.path, name)
    await Deno.copyFile(path.join(opts.payloadDir, name), file)
    if (opts.signed) await sign(file)
    hashes[name] = await sha256(file)
  }
  // It records the worker's hash, so it comes after the signing.
  await builder.exec(path.join(opts.payloadDir, PREPARER), [
    "machine",
    stage.path,
  ])
  for (const name of LICENSES) {
    await Deno.copyFile(name, path.join(stage.path, name))
  }
  const outto = await readManifest()
  outto.package.version = opts.version
  const configPath = path.join(stage.path, "outto.toml")
  await Deno.writeTextFile(configPath, toml.stringify(outto))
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
