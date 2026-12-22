import { deepStrictEqual } from "node:assert/strict"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:giellalt/lang-sme.git")
Deno.env.delete("BUILDKITE_PLUGINS")
const builder = await import("~/builder.ts")
const { deriveLangTag, deriveProofingTag, proofingPackageId } = await import(
  "./manifest.ts"
)

Deno.test("a repository's proofing package, the tag it installs, and its old speller's tag", () => {
  const { repoName } = builder.env
  try {
    for (
      const [repository, ...names] of [
        ["lang-sme", "proofing-sme", "se", "se"],
        ["lang-crk", "proofing-crk", "crk", "crk"],
        ["lang-est-x-plamk", "proofing-est-x-plamk", "et-x-plamk", "et"],
        ["lang-est-x-utee", "proofing-est-x-utee", "et-x-utee", "et"],
        [
          "lang-spa-x-ext-apertium",
          "proofing-spa-x-ext-apertium",
          "es-x-ext-apertium",
          "es",
        ],
        [
          "lang-vot-x-ext-kkankain",
          "proofing-vot-x-ext-kkankain",
          "vot-x-ext-kkankain",
          "vot",
        ],
      ]
    ) {
      builder.env.repoName = repository
      deepStrictEqual(
        [proofingPackageId(), deriveProofingTag(), deriveLangTag()],
        names,
      )
    }
  } finally {
    builder.env.repoName = repoName
  }
})
