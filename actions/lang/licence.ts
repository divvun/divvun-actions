// Nothing is released from a language repository without a licence: its deploy
// steps fail until its owners have chosen one. Building and testing go on.
//
// `ci` looks once, when it makes the pipeline, and gives what it found to each
// deploy step, which then fails with it.

import * as builder from "~/builder.ts"
import { ExpectedError } from "~/util/error.ts"

/** The environment variable a deploy step has the reason in. */
export const NO_LICENCE = "DIVVUN_NO_LICENCE"

const LICENCE_FILE = /^(?:LICEN[CS]E|COPYING)(?:[-_.].*)?$/i
/** What the template's LICENSE holds until it is filled in. */
const PLACEHOLDER = "__FIXME__"

/**
 * Why the checkout in the current directory has no licence, or null if it has
 * one. Whether GitHub recognises it is another matter: see
 * `repositoryLicense` in util/pahkat.ts.
 */
export async function missingLicence(): Promise<string | null> {
  const repo = builder.env.repoPath
  const placeholders = []
  for await (const { name, isDirectory } of Deno.readDir(".")) {
    if (isDirectory || !LICENCE_FILE.test(name)) continue
    const text = await Deno.readTextFile(name)
    if (text.includes(PLACEHOLDER)) placeholders.push(name)
    else if (text.trim()) return null
  }
  const [file] = placeholders.sort()
  return file
    ? `${repo} has no licence, so nothing of it is released: its ${file} is ` +
      `still the template's, with ${PLACEHOLDER} in it. Its owners have to ` +
      `put the licence's text there.`
    : `${repo} has no licence, so nothing of it is released. Its owners have ` +
      `to add a file named LICENSE with the licence's text.`
}

/** Fail a deploy step of a repository with no licence. */
export function requireLicence(): void {
  const reason = Deno.env.get(NO_LICENCE)
  if (reason) throw ExpectedError.create(reason)
}
