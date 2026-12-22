// Checks a .drb before it is uploaded: that it has the pipelines its programs
// run, that they load, which divvun-runtime refuses a grammar it cannot read
// for, and that the speller tells a right word from a wrong one.

import { stripAnsiCode } from "@std/fmt/colors"
import * as path from "@std/path"
import { unpackAcceptor } from "~/actions/proofing/speller.ts"
import * as builder from "~/builder.ts"
import logger from "~/util/log.ts"
import { makeTempDir } from "~/util/temp.ts"

/** A word the speller has, and one near it that it has not. */
export type CheckWords = { correct: string; misspelt: string }

/** The pipeline every program checks spelling with. */
const SPELLER = "speller"

/**
 * Texts the default pipeline has to give back as they are, with an error that
 * comes after them in its right place: a program that is given the wrong place
 * underlines and replaces the wrong letters.
 */
const ROUND_TRIPS = {
  "combining marks": " x x\u0300\u0301y ",
  "an emoji": " \u2764\ufe0f ",
  "brackets": " [a] {b} ",
  "a backslash": " \\ ",
  "a Windows line end": "\r\n",
}
type RoundTrip = keyof typeof ROUND_TRIPS

/**
 * Those divvun-runtime does not manage yet, whatever the .drb: hfst's tokeniser
 * drops marks, and `divvun.suggest` misreads what a CG stream escapes. A
 * spelling-only .drb that manages one fails its check, for it to be taken off
 * this list. Whether a grammar's does depends on its language's tokeniser too.
 */
const KNOWN_FAILURES: Record<"grammar" | "spelling", RoundTrip[]> = {
  spelling: [
    "combining marks",
    "an emoji",
    "a backslash",
    "a Windows line end",
  ],
  grammar: [
    "combining marks",
    "an emoji",
    "brackets",
    "a backslash",
    "a Windows line end",
  ],
}

async function output(
  command: string,
  args: string[],
  input?: string,
): Promise<{ stdout: string; stderr: string }> {
  const { stdout, stderr, status } = await builder.output(command, args, {
    input,
    env: { RUST_LOG: "error" },
  })
  if (!status.success) {
    throw new Error(
      `${command} ${args.join(" ")} failed (exit ${status.code}): ${stderr}`,
    )
  }
  return { stdout: stripAnsiCode(stdout), stderr: stripAnsiCode(stderr) }
}

/** Which of `words` the HFST lexicon `acceptor` accepts. */
async function accepted(
  acceptor: string,
  words: string[],
): Promise<Set<string>> {
  const { stdout } = await output(
    "hfst-lookup",
    ["--quiet", acceptor],
    words.map((word) => `${word}\n`).join(""),
  )
  // `word<TAB>result<TAB>weight`, the weight `inf` where there is no result.
  return new Set(
    stdout.split("\n").map((line) => line.split("\t"))
      .filter(([, , weight]) => weight && weight !== "inf")
      .map(([word]) => word.replace(/^(?:> )+/, "")),
  )
}

/** `word` as it may be typed: the speller accepts any of these for it. */
function cases(word: string): string[] {
  const lower = word.toLowerCase()
  const [first, ...rest] = lower
  return [word, lower, word.toUpperCase(), first.toUpperCase() + rest.join("")]
}

/** The `count` best-weighted words of the HFST lexicon `lexicon`. */
async function bestWords(lexicon: string, count: number): Promise<string[]> {
  const { stdout } = await output("hfst-fst2strings", [
    "-q",
    "-N",
    String(count),
    lexicon,
  ])
  return [...new Set(stdout.split("\n"))].filter((word) =>
    /^[\p{L}\p{M}]{3,}$/u.test(word) &&
    // Made of a tag in Latin letters that a lexicon left in another script.
    !(/\p{sc=Latn}/u.test(word) &&
      /[^\p{sc=Latn}\p{sc=Zyyy}\p{sc=Zinh}]/u.test(word))
  )
}

/**
 * The words to check a .drb with, from the lexicon of the .zhfst its models
 * were made of, so that it is checked against something other than itself: the
 * first of its best-weighted words, those most frequent in the language's
 * corpus, that has a misspelling the lexicon does not accept. The misspelling
 * is the word with one letter doubled, the last that will do. The same lexicon
 * gives the same words.
 */
export async function checkWords(zhfst: string): Promise<CheckWords> {
  using dir = await makeTempDir({ prefix: "check-words-" })
  const acceptor = await unpackAcceptor(zhfst, dir.path)
  const plain = path.join(dir.path, "plain.hfst")
  await output("hfst-fst2fst", ["-q", "-t", "-o", plain, acceptor])

  // The first few do in nearly every language, and in some, such as Chippewa,
  // finding thousands takes many minutes.
  for (const count of [100, 2000]) {
    const candidates = (await bestWords(plain, count)).slice(0, 100)
      .map((correct) => ({
        correct,
        misspellings: [...correct.matchAll(/\p{L}/gu)].map((letter) =>
          correct.slice(0, letter.index) + letter + correct.slice(letter.index)
        ).reverse(),
      }))
    if (candidates.length === 0) continue
    const known = await accepted(
      acceptor,
      candidates.flatMap(({ correct, misspellings }) => [
        correct,
        ...misspellings.flatMap(cases),
      ]),
    )
    for (const { correct, misspellings } of candidates) {
      if (!known.has(correct)) continue
      const misspelt = misspellings.find((word) =>
        cases(word).every((typed) => !known.has(typed))
      )
      if (misspelt) return { correct, misspelt }
    }
  }
  throw new Error(
    `${path.basename(zhfst)} has no word to check its .drb with, of 3 ` +
      `letters or more and with a misspelling it does not accept: is it empty?`,
  )
}

/** The pipelines of `drb`, and which one is the default. */
async function pipelines(
  drb: string,
): Promise<{ names: string[]; byDefault?: string }> {
  const { stdout, stderr } = await output("divvun-runtime", ["list", drb])
  const listed = [
    ...`${stdout}\n${stderr}`.matchAll(/^\s*•\s+(\S+)(?:\s+\((.*)\))?\s*$/gm),
  ]
  return {
    names: listed.map(([, name]) => name),
    byDefault: listed.find(([, , tags]) =>
      tags?.split(", ").includes("default")
    )?.[1],
  }
}

type GrammarOutput = {
  text: string
  /** `start` and `end` count bytes of the text. */
  errors: { form: string; start: number; end: number; suggestions: string[] }[]
}

type SpellerOutput = {
  index: number
  word: string
  is_correct: boolean
  suggestions: { value: string }[]
}[]

/** What is wrong with `answer` as one for `text`, whatever it found in it. */
function misplaced(answer: GrammarOutput, text: string): string | null {
  if (answer.text !== text) {
    return `it gave back ${JSON.stringify(answer.text)}`
  }
  const bytes = new TextEncoder().encode(text)
  for (const { form, start, end } of answer.errors) {
    const there = new TextDecoder().decode(bytes.subarray(start, end))
    if (there !== form) return `the place of the error "${form}" has "${there}"`
  }
  return null
}

/**
 * Check `drb`, whose speller has `words.correct` and has not
 * `words.misspelt`. In a `spelling` one the default pipeline has to agree. A
 * grammar's answer is its own, so it only has to give one.
 */
export async function checkDrb(
  drb: string,
  { correct, misspelt }: CheckWords,
  kind: "grammar" | "spelling",
): Promise<void> {
  const fail = (message: string) =>
    new Error(`${path.basename(drb)}: ${message}`)
  const { names, byDefault } = await pipelines(drb)
  if (!byDefault || byDefault === SPELLER) {
    throw fail(`no default pipeline beside ${SPELLER}: ${names.join(", ")}`)
  }
  if (!names.includes(SPELLER)) {
    throw fail(`no ${SPELLER} pipeline: ${names.join(", ")}`)
  }

  const text = `${correct} ${misspelt}`
  const answers = new Map<string, string>()
  for (const name of names) {
    const config = name === SPELLER
      // Suggestions for the right word would only cost time.
      ? ["--config", `${SPELLER}={"suggestions":"incorrect"}`]
      : []
    const { stdout, stderr } = await output(
      "divvun-runtime",
      ["run", "--path", drb, "--pipeline", name, ...config],
      text,
    )
    if (!stdout.trim()) throw fail(`${name} gave no answer: ${stderr}`)
    answers.set(name, stdout)
  }

  const words = JSON.parse(answers.get(SPELLER)!) as SpellerOutput
  const found = words.map(({ word, is_correct }) => `${word}=${is_correct}`)
  if (found.join(" ") !== `${correct}=true ${misspelt}=false`) {
    throw fail(
      `${SPELLER} answered "${found.join(" ")}" for "${text}", of which only ` +
        `the first is a word`,
    )
  }
  if (words[1].suggestions.length === 0) {
    // The language's error model is at fault, as lang-xwo's is, whose Mongolian
    // speller has one of Latin letters. It is no reason to hold the rest back.
    logger.warning(
      `${path.basename(drb)}: no suggestion for "${misspelt}", one letter ` +
        `from "${correct}"`,
    )
  }

  const checked = JSON.parse(answers.get(byDefault)!) as GrammarOutput
  const wrong = misplaced(checked, text)
  if (wrong) throw fail(`${byDefault}, given "${text}": ${wrong}`)
  const forms = checked.errors.map(({ form }) => form)
  if (kind === "spelling" && forms.join(" ") !== misspelt) {
    throw fail(
      `${byDefault} found the errors "${forms.join(" ")}" in "${text}", of ` +
        `which only the second is one`,
    )
  }
  for (const [name, sample] of Object.entries(ROUND_TRIPS)) {
    const given = `${correct}${sample}${misspelt}`
    const { stdout } = await output(
      "divvun-runtime",
      ["run", "--path", drb],
      given,
    )
    const wrong = misplaced(JSON.parse(stdout), given)
    const known = KNOWN_FAILURES[kind].includes(name as RoundTrip)
    if (wrong && !known) {
      throw fail(`${byDefault}, given ${JSON.stringify(given)}: ${wrong}`)
    }
    if (!wrong && known && kind === "spelling") {
      throw fail(
        `${byDefault} now manages ${name}: take it off KNOWN_FAILURES in ` +
          `divvun-actions' actions/proofing/check.ts`,
      )
    }
    if (wrong) logger.warning(`${path.basename(drb)}: ${name}: ${wrong}`)
  }

  logger.info(
    `${path.basename(drb)}: ${names.join(", ")} run, "${correct}" is right ` +
      `and "${misspelt}" is wrong`,
  )
}
