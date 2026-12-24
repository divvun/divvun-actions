import { deepStrictEqual, rejects, strictEqual } from "node:assert/strict"
import * as path from "@std/path"
import { makeTempDir } from "~/util/temp.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:giellalt/lang-crk.git")
Deno.env.delete("BUILDKITE_PLUGINS")
const { checkDrb, checkWords } = await import("./check.ts")
const { bundleSpeller, spellerFiles, stageSpeller } = await import(
  "./speller.ts"
)
const { hasTools, makeLexicon, makeSpeller } = await import(
  "./speller_testing.ts"
)

const LANGUAGES = {
  "crk": ["nipâw", "atim", "êkwa"],
  "crk-Cans": ["ᓂᐹᐤ", "ᐊᑎᒼ", "ᐁᑿ"],
  "kpv": ["йылысь", "олӧ", "вӧлі"],
  "chr": ["ᎠᎩᏂᏙᏍ", "ᏍᏗᏰᏍ"],
  "am": ["ሰላም", "ውሃ"],
  "ar": ["كتاب", "سلام"],
  "ka": ["გამარჯობა", "წყალი"],
  // Not नमस्ते: hfst makes one symbol of its स्ते, and the runtime reads two.
  "hi": ["नमक", "पानी"],
  // A letter with a mark of its own, not one character.
  "yo": ["ọ̀rọ̀", "ẹ̀kọ́"],
}

Deno.test({
  name: "a speller becomes a .drb that finds its misspelt words, in any script",
  ignore: !hasTools,
  fn: async () => {
    using spellers = await makeTempDir({ prefix: "spellers-" })
    for (const [name, words] of Object.entries(LANGUAGES)) {
      await makeSpeller(spellers.path, name, words)
      using stage = await makeTempDir({ prefix: "speller-stage-" })
      await stageSpeller(stage.path, {
        name,
        spellersDir: spellers.path,
        configPath: "no-such-config.json",
      })
      const drb = await bundleSpeller(stage.path, {
        name,
        version: "1.0.0",
        locales: [],
      })
      const found = await checkWords(
        path.join(spellers.path, spellerFiles(name).zhfst),
      )
      strictEqual(words.includes(found.correct), true, name)
      strictEqual(words.includes(found.misspelt), false, name)
      await checkDrb(drb, found, "spelling")

      await rejects(
        checkDrb(drb, {
          words: [],
          correct: found.misspelt,
          misspelt: found.correct,
        }, "spelling"),
        /speller answered/,
        name,
      )
      // As one that reads no letter with a mark, and is right otherwise.
      await rejects(
        checkDrb(drb, {
          ...found,
          words: [...found.words, found.misspelt],
        }, "spelling"),
        new RegExp(
          `speller refuses 1 of .* its lexicon has: ${found.misspelt}`,
        ),
        name,
      )
    }
  },
})

Deno.test({
  name: "a lexicon that takes any name or acronym still has a misspelling",
  ignore: !hasTools,
  fn: async () => {
    using dir = await makeTempDir({ prefix: "spellers-" })
    const zhfst = path.join(dir.path, spellerFiles("so").zhfst)
    // Somali's, which also takes a letter doubled in some of its words.
    const names = "[A|E|R|Y] [a|e|r|y]* | [A|E|R|Y]+"
    await makeLexicon(dir.path, "so", `${names} | {aar} | {aarr} | {yare}`)
    const { words, correct, misspelt } = await checkWords(zhfst)
    deepStrictEqual([correct, misspelt], ["aar", "aaar"])
    deepStrictEqual(words.slice(0, 3), ["aar", "aarr", "yare"])

    await makeLexicon(dir.path, "so", "[a|e|r|y]+")
    await rejects(checkWords(zhfst), /so-desktop\.zhfst has no word to check/)
  },
})

Deno.test({
  name: "a speller with no words, or without its DHFST models, makes no .drb",
  ignore: !hasTools,
  fn: async () => {
    using spellers = await makeTempDir({ prefix: "spellers-" })
    // As lang-tlh's Klingon-script one, which only says when it was built.
    await makeSpeller(spellers.path, "tlh-Piqd", ["2026-11-19"])
    const { zhfst, acceptor } = spellerFiles("tlh-Piqd")
    await rejects(
      checkWords(path.join(spellers.path, zhfst)),
      /tlh-Piqd-desktop\.zhfst has no word to check/,
    )
    await Deno.remove(path.join(spellers.path, acceptor))
    using stage = await makeTempDir({ prefix: "speller-stage-" })
    await rejects(
      stageSpeller(stage.path, {
        name: "tlh-Piqd",
        spellersDir: spellers.path,
        configPath: "no-such-config.json",
      }),
      Deno.errors.NotFound,
    )
  },
})
