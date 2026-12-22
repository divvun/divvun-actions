// Invocation wrapper for the `outto build` CLI.
//
// outto stages a source directory, reads a TOML manifest, and emits a single
// installer artifact:
//   - Windows: a self-extracting `.exe`
//   - macOS:   an `.app` bundle
//
// This module is the opt-in equivalent of actions/inno-setup/lib.ts:makeInstaller.
// It assumes `outto` is on PATH (provisioned by the builder image).

import * as path from "@std/path"
import { ExpectedError } from "~/util/error.ts"
import logger from "~/util/log.ts"

/**
 * The first build of outto whose installers are right, `<n>` in its version's
 * `+build.<n>`. An older one ignores the sections of a manifest it does not
 * know, such as [[retire]], and makes an installer that does not do what the
 * manifest says. Raise it whenever a manifest needs something newer.
 */
export const MINIMUM_OUTTO_BUILD = 42

export type OuttoTarget = "windows" | "macos"

export type MakeOuttoInstallerOpts = {
  /** Path to the outto.toml manifest (already written by OuttoBuilder.write). */
  configPath: string
  /** Staging dir whose contents will be packaged. Becomes outto's --source. */
  sourceDir: string
  /** Output artifact path (.exe on Windows, .app on macOS). */
  outputPath: string
  /** Target platform. Used to validate the output extension matches. */
  target: OuttoTarget
  /**
   * Sign command to pass to outto via -S. outto invokes this with the
   * binary/app path appended. Caller is responsible for env (e.g. signtool
   * config on Windows, rcodesign credentials on macOS).
   */
  signCommand?: string
  /** Additional environment for outto and its signing subprocesses. */
  env?: Record<string, string>
  /** Apply zstd compression to the staged payload. */
  compress?: boolean
  /** Compression level 0..22 (only meaningful when compress=true). */
  compressionLevel?: number
}

export type OuttoInstallerResult = {
  path: string
  unsigned: boolean
}

/**
 * outto currently passes its command to cmd.exe through Rust's normal argv
 * escaping. Literal quotes become backslash-quotes, which cmd does not unescape.
 * Expand quoted paths from the child environment after that escaping boundary.
 */
export function windowsOuttoSigning(signer: string): {
  signCommand: string
  env: Record<string, string>
} {
  return {
    signCommand:
      "call %DIVVUN_OUTTO_SIGNER% sign %DIVVUN_OUTTO_QUOTE%#{file}%DIVVUN_OUTTO_QUOTE%",
    env: {
      DIVVUN_OUTTO_SIGNER: `"${signer}"`,
      DIVVUN_OUTTO_QUOTE: '"',
    },
  }
}

/**
 * Refuse to build with an outto older than MINIMUM_OUTTO_BUILD. It is
 * whichever one the agent's image was made with. Ones from before
 * 20 October 2026 have no `--version`, and one built by hand has no build
 * number, so it is taken as it is.
 */
export async function requireOutto(): Promise<void> {
  const { code, stdout } = await new Deno.Command("outto", {
    args: ["--version"],
    stderr: "null",
  }).output()
  const version = code === 0
    ? new TextDecoder().decode(stdout).trim()
    : "an outto without --version"
  const build = version.match(/\+build\.(\d+)$/)?.[1]
  if (code !== 0 || (build && Number(build) < MINIMUM_OUTTO_BUILD)) {
    throw ExpectedError.create(
      `This agent has ${version}, which is too old: it would leave out parts ` +
        `of the installer without a word. Installers need build ` +
        `${MINIMUM_OUTTO_BUILD} or later. Rebuild the agent's image with ` +
        `outto's newest dev-latest release (for Windows, bump REFRESH in ` +
        `divvun-actions' docker/tools/outto.ts), and run this step again.`,
    )
  }
  logger.info(`Building with ${version}`)
}

let checked: Promise<void> | undefined

export async function makeOuttoInstaller(
  opts: MakeOuttoInstallerOpts,
): Promise<OuttoInstallerResult> {
  const expectedExt = opts.target === "windows" ? ".exe" : ".app"
  if (!opts.outputPath.endsWith(expectedExt)) {
    throw new Error(
      `outputPath must end in ${expectedExt} for target=${opts.target}, got ${opts.outputPath}`,
    )
  }

  const args = [
    "build",
    "--config",
    opts.configPath,
    "--source",
    opts.sourceDir,
    "--output",
    opts.outputPath,
  ]
  if (opts.compress) args.push("--compress")
  if (opts.compressionLevel != null) {
    args.push("--compression-level", String(opts.compressionLevel))
  }
  if (opts.signCommand) args.push("--sign", opts.signCommand)

  checked ??= requireOutto()
  await checked
  logger.debug(`outto ${args.join(" ")}`)

  const proc = new Deno.Command("outto", { args, env: opts.env }).spawn()
  const status = await proc.status
  if (!status.success) {
    if (opts.signCommand) {
      logger.warning(
        `outto build with signing failed (exit ${status.code}). Caller can retry without --sign.`,
      )
    }
    throw new Error(`outto build failed (exit ${status.code})`)
  }

  // outto resolves the output path itself; verify it landed where we asked.
  try {
    await Deno.stat(opts.outputPath)
  } catch {
    throw new Error(`outto reported success but ${opts.outputPath} is missing`)
  }

  return {
    path: path.resolve(opts.outputPath),
    unsigned: opts.signCommand == null,
  }
}
