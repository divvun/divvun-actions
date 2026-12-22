// Whether an agent's tools can make the proofing packages' .drbs. Each is
// whatever its dev-latest release was when the agent's image was built
// (docker/tools), and an old one does not say that it is: it fails late, on a
// type or a format it does not know, or makes a .drb no program can open.

import * as path from "@std/path"
import * as builder from "~/builder.ts"
import { ExpectedError } from "~/util/error.ts"
import logger from "~/util/log.ts"
import { makeTempDir } from "~/util/temp.ts"

/**
 * The commit dates the tools have to be from, and what they need it for. The
 * tools say theirs in `--version`: `Divvun HFST v0.1.0 (2026-12-04, 0b367bc)`.
 */
const NEEDED = [
  {
    tool: "hfst",
    command: "hfst",
    since: "2026-10-06",
    to: "write DHFST lexicons and error models",
  },
  {
    tool: "cg3",
    command: "vislcg3",
    since: "2026-12-09",
    to: "compile grammars divvun-runtime can load",
  },
]

/** `tool` is too old, or missing, which is for whoever builds the images. */
function tooOld(tool: string, found: string, needed: string): Error {
  return ExpectedError.create(
    `This agent's ${tool} is too old for the proofing packages: it is ` +
      `${found}, and they need ${needed}. Bump REFRESH in ` +
      `divvun-actions' docker/tools/${tool}.ts, rebuild the agent images, ` +
      `and run this build again.`,
  )
}

async function versionOf(command: string): Promise<string> {
  const { code, stdout } = await new Deno.Command(command, {
    args: ["--version"],
    stderr: "null",
  }).output()
  const text = new TextDecoder().decode(stdout).trim()
  if (code !== 0 || !text) {
    throw new Error(`${command} --version failed (exit ${code})`)
  }
  return text.split("\n")[0]
}

/**
 * Fail if this agent's hfst, cg3 or divvun-runtime, those on PATH, is too old
 * to make the .drbs.
 */
export async function requireProofingTools(): Promise<void> {
  for (const { tool, command, since, to } of NEEDED) {
    const version = await versionOf(command)
    logger.info(`${tool}: ${version}`)
    const date = version.match(/\((\d{4}-\d{2}-\d{2})\b/)?.[1]
    if (!date) throw new Error(`${command} has no date in "${version}"`)
    if (date < since) {
      throw tooOld(tool, version, `one from ${since} or later, to ${to}`)
    }
  }

  // divvun-runtime's version says less than the TypeScript it writes for a
  // pipeline, which has every option of its commands.
  const version = await versionOf("divvun-runtime")
  logger.info(`divvun-runtime: ${version}`)
  using dir = await makeTempDir({ prefix: "proofing-tools-" })
  await builder.exec("divvun-runtime", ["sync", dir.path])
  const bindings = await Deno.readTextFile(
    path.join(dir.path, ".divvun-rt", "divvun.ts"),
  )
  if (!/\bcheck_first\b/.test(bindings)) {
    throw tooOld(
      "divvun-runtime",
      version,
      "one whose cgspell has check_first, to spell-check without a grammar",
    )
  }
}
