import { deepStrictEqual, strictEqual } from "node:assert/strict"
import {
  proofingLocales,
  proofingPackage,
  proofingSource,
  servedTags,
  variantSpellers,
} from "./source.ts"

Deno.test("proofing source follows enabled features, not manifest stanzas", () => {
  strictEqual(
    proofingSource({ spellers: true, "grammar-checkers": false }),
    "speller",
  )
  strictEqual(
    proofingSource({ spellers: true, "grammar-checkers": true }),
    "grammar",
  )
  strictEqual(
    proofingSource({ spellers: false, "grammar-checkers": true }),
    "grammar",
  )
  strictEqual(
    proofingSource({ spellers: false, "grammar-checkers": false }),
    undefined,
  )
  strictEqual(proofingSource(), undefined)
  const manifest = {
    package: {
      speller: { name: "Kildin Sami", version: "0.1.1" },
      grammar: { name: "Unused grammar", version: "0.1.0" },
    },
  }
  deepStrictEqual(
    proofingPackage("speller", manifest),
    manifest.package.speller,
  )
  deepStrictEqual(
    proofingPackage("grammar", manifest),
    manifest.package.grammar,
  )
  deepStrictEqual(
    proofingPackage("grammar", {
      package: { speller: manifest.package.speller },
    }, "sjd"),
    { name: "sjd", version: "0.1.1" },
  )
})

Deno.test("proofing locales are the extra_locales a speller serves", () => {
  // The real shape, from lang-sme and lang-sjd respectively.
  const sme = {
    windows: { extra_locales: { "se-NO": "se", "se-SE": "se", "se-FI": "se" } },
  }
  deepStrictEqual(proofingLocales(sme, "se"), ["se-NO", "se-SE", "se-FI"])
  deepStrictEqual(proofingLocales(sme, "se-Cyrl"), [])
  deepStrictEqual(
    proofingLocales(
      { windows: { extra_locales: { "sjd-RU": "sjd" } } },
      "sjd",
    ),
    ["sjd-RU"],
  )
  // A language with no regional variants must yield nothing, so the caller
  // omits --locales rather than recording an empty attribute.
  deepStrictEqual(proofingLocales({ windows: {} }, "crk"), [])
  deepStrictEqual(proofingLocales({}, "crk"), [])
})

Deno.test("a speller in another script or orthography gets its own .drb, a regional one does not", () => {
  // The desktop spellers and extra_locales the repositories have.
  deepStrictEqual(
    variantSpellers(["crk-x-macron", "crk", "crk-Cans"], "crk", {}),
    ["crk-Cans", "crk-x-macron"],
  )
  deepStrictEqual(
    variantSpellers(["smj-SE", "smj-NO", "smj"], "smj", {
      windows: { extra_locales: { "smj-SE": "smj", "smj-NO": "smj" } },
    }),
    [],
  )
  deepStrictEqual(
    variantSpellers(
      ["fkv", "fkv-x-Jok", "fkv-x-Por", "fkv-x-Var"],
      "fkv",
      { windows: { extra_locales: { "fkv-NO": "fkv" } } },
    ),
    ["fkv-x-Jok", "fkv-x-Por", "fkv-x-Var"],
  )
})

Deno.test("a package serves its .drbs' tags and the regional ones", () => {
  deepStrictEqual(
    servedTags([{ name: "smj", path: "" }], {
      windows: { extra_locales: { "smj-SE": "smj", "smj-NO": "smj" } },
    }),
    ["smj", "smj-SE", "smj-NO"],
  )
  deepStrictEqual(
    servedTags([
      { name: "crk", path: "" },
      { name: "crk-Cans", path: "" },
    ], {}),
    ["crk", "crk-Cans"],
  )
})
