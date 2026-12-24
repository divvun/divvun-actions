import { deepStrictEqual, strictEqual } from "node:assert/strict"
import { makeTempDir } from "~/util/temp.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:giellalt/lang-som.git")
Deno.env.delete("BUILDKITE_PLUGINS")
const { lexiconWords } = await import("./lexicon.ts")
const { hasTools, makeLexicon } = await import("./speller_testing.ts")

async function wordsOf(regex: string): Promise<Iterable<string>> {
  using dir = await makeTempDir({ prefix: "lexicon-test-" })
  return await lexiconWords(await makeLexicon(dir.path, "so", regex))
}

Deno.test({
  name: "a lexicon's words come best-weighted first, then shortest",
  ignore: !hasTools,
  fn: async () => {
    const words = await wordsOf(
      "{rare}::9 | {common}::2 | {longer} | {word} | {Name} | {abc}::2",
    )
    deepStrictEqual([...words], [
      "word",
      "longer",
      "Name",
      "abc",
      "common",
      "rare",
    ])
  },
})

Deno.test({
  name: "flags and splits leave no trace in a word, and digits make none",
  ignore: !hasTools,
  fn: async () => {
    const words = await wordsOf(
      `"@P.A.B@" x "̌" u "@R.A.B@" | [%1|%2]+ | {no 1} | 0`,
    )
    deepStrictEqual([...words], ["", "x̌u"])
  },
})

Deno.test({
  name: "a lexicon with no end of words, or with none, is soon done",
  ignore: !hasTools,
  fn: async () => {
    const letters = [..."abcdefghijklmnopqrstuvwxyz"].join("|")
    const words = [...await wordsOf(`[${letters}]+`)]
    strictEqual(new Set(words).size, words.length)
    strictEqual(words[0].length, 1)
    // Every word of two letters before any of three.
    strictEqual(
      words.slice(26, 26 + 26 * 26).every((w) => w.length === 2),
      true,
    )
    deepStrictEqual([...await wordsOf("[a - a]")], [])
  },
})
