// Tiny spellers for the tests that build real .drbs, with the agents' own tools.

import * as path from "@std/path"
import { spellerFiles } from "~/actions/proofing/speller.ts"
import { requireProofingTools } from "~/actions/proofing/tools.ts"
import * as builder from "~/builder.ts"

// Where the Linux agents' image has hfst and cg3, off PATH.
const oldPath = Deno.env.get("PATH")!
Deno.env.set("PATH", `/opt/divvun/bin:${oldPath}`)
/** Whether this machine can build a .drb. */
export const hasTools = await requireProofingTools().then(
  () => true,
  () => false,
)

async function sh(script: string, cwd: string): Promise<void> {
  const { status, stderr } = await builder.output("sh", ["-ec", script], {
    cwd,
  })
  if (!status.success) throw new Error(stderr)
}

/**
 * An HFST lexicon in `dir` of the words the regular expression `regex` has,
 * and the .zhfst of the speller `name` with it and no error model.
 */
export async function makeLexicon(dir: string, name: string, regex: string) {
  await Deno.writeTextFile(path.join(dir, "words.regex"), `${regex} ;\n`)
  await sh(
    `
    hfst-regexp2fst --semicolon words.regex | hfst-fst2fst -w -o acceptor.default.hfst
    bsdtar --format zip -cf ${spellerFiles(name).zhfst} acceptor.default.hfst
    `,
    dir,
  )
  return path.join(dir, "acceptor.default.hfst")
}

/**
 * The files of a speller of `words`, as the speller build leaves them, in
 * `dir`. Its error model takes one letter away.
 */
export async function makeSpeller(dir: string, name: string, words: string[]) {
  const letters = [...new Set(words.join(""))]
  const any = letters.map((letter) => `"${letter}"`).join("|")
  const gone = letters.map((letter) => `"${letter}":0`).join("|")
  const { zhfst, acceptor, errmodel } = spellerFiles(name)
  await Deno.writeTextFile(path.join(dir, "words"), words.join("\n") + "\n")
  await Deno.writeTextFile(
    path.join(dir, "edits"),
    `[${any}]* ([${gone}]::10) [${any}]*\n`,
  )
  await sh(
    `
    hfst-strings2fst -j words | hfst-fst2fst -w -o acceptor.default.hfst
    hfst-regexp2fst edits | hfst-fst2fst -w -o errmodel.default.hfst
    hfst-fst2fst -f dhfst --dhfst-type acceptor acceptor.default.hfst -o ${acceptor}
    hfst-fst2fst -f dhfst --dhfst-type errmodel errmodel.default.hfst -o ${errmodel}
    bsdtar --format zip -cf ${zhfst} acceptor.default.hfst errmodel.default.hfst
    `,
    dir,
  )
}
