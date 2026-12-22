import { deepStrictEqual, ok, rejects, strictEqual } from "node:assert/strict"
import * as path from "@std/path"
import type { SpellerManifest } from "~/actions/speller/manifest.ts"
import { globFiles } from "~/util/glob.ts"
import { makeTempDir } from "~/util/temp.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:giellalt/lang-tlh.git")
Deno.env.delete("BUILDKITE_PLUGINS")
const builder = await import("~/builder.ts")
const { SPELLERS_DIR } = await import("~/actions/proofing/speller.ts")
const { hasTools, makeSpeller } = await import(
  "~/actions/proofing/speller_testing.ts"
)
const { default: langProofingBuild, finishGrammarDrbs } = await import(
  "./build-proofing.ts"
)

/**
 * A stand-in for buildkite-agent that keeps a build's artifacts, metadata and
 * annotations in files under $STORE.
 */
const AGENT = `#!/bin/sh
set -e
case "$1 $2" in
  "artifact upload")
    for file in $3; do
      mkdir -p "$STORE/artifacts/$(dirname "$file")"
      cp "$file" "$STORE/artifacts/$file"
    done ;;
  "artifact download")
    into=$(cd "$4" && pwd)
    cd "$STORE/artifacts"
    for file in $3; do
      mkdir -p "$into/$(dirname "$file")"
      cp "$file" "$into/$file"
    done ;;
  "meta-data set") printf %s "$4" > "$STORE/$3" ;;
  "meta-data get") cat "$STORE/$3" ;;
  annotate*) echo "$@" >> "$STORE/annotations" ;;
esac
`

/**
 * Run `step` in a checkout of `repository`, whose speller build made
 * \`spellers\`, by name, and return what is left in the stand-in's store.
 */
async function afterSpellerBuild(
  repository: string,
  spellers: Record<string, string[]>,
  step: (manifest: SpellerManifest) => Promise<void>,
) {
  using dir = await makeTempDir({ prefix: "build-proofing-test-" })
  const store = path.join(dir.path, "store")
  const checkout = path.join(dir.path, "checkout")
  const built = path.join(checkout, SPELLERS_DIR)
  await Deno.mkdir(path.join(store, "artifacts"), { recursive: true })
  await Deno.mkdir(built, { recursive: true })
  await Deno.writeTextFile(path.join(dir.path, "buildkite-agent"), AGENT, {
    mode: 0o755,
  })
  for (const [name, words] of Object.entries(spellers)) {
    await makeSpeller(built, name, words)
  }
  await Deno.writeTextFile(
    path.join(store, "speller-paths"),
    JSON.stringify({
      desktop: Object.fromEntries(
        Object.keys(spellers).map((name) => [name, `${name}-desktop.zhfst`]),
      ),
    }),
  )

  const cwd = Deno.cwd()
  const oldPath = Deno.env.get("PATH")!
  const { repoName } = builder.env
  Deno.chdir(checkout)
  Deno.env.set("PATH", `${dir.path}:${oldPath}`)
  Deno.env.set("STORE", store)
  builder.env.repoName = repository
  try {
    await builder.uploadArtifacts(`${SPELLERS_DIR}/*.*`)
    await step({
      windows: {
        extra_locales: { "smj-SE": "smj", "smj-NO": "smj" },
      },
    } as unknown as SpellerManifest)
    return {
      drbs: JSON.parse(await builder.metadata("proofing-drbs")),
      uploaded: (await globFiles("**/*.drb.tar.zst", { root: store }))
        .map((file) => path.basename(file, ".tar.zst")).sort(),
      annotations: await Deno.readTextFile(path.join(store, "annotations"))
        .catch(() => ""),
    }
  } finally {
    builder.env.repoName = repoName
    Deno.env.set("PATH", oldPath)
    Deno.env.delete("STORE")
    Deno.chdir(cwd)
  }
}

const INFO = { name: "Test", version: "1.0.0" }

Deno.test({
  name: "proofing-build makes a .drb of each speller, but for those left out",
  ignore: !hasTools,
  fn: async () => {
    const crk = await afterSpellerBuild("lang-crk", {
      "crk": ["nipâw", "atim"],
      "crk-Cans": ["ᓂᐹᐤ", "ᐊᑎᒼ"],
    }, (manifest) => langProofingBuild(manifest, INFO))
    deepStrictEqual(crk.drbs, [
      { name: "crk", path: "build/tools/proofing/crk.drb" },
      { name: "crk-Cans", path: "build/tools/proofing/crk-Cans.drb" },
    ])
    deepStrictEqual(crk.uploaded, ["crk-Cans.drb", "crk.drb"])

    // Its Klingon-script speller has no words, as the one it ships.
    const tlh = await afterSpellerBuild("lang-tlh", {
      "tlh": ["qagh", "chab"],
      "tlh-Piqd": ["2026-11-19"],
    }, (manifest) => langProofingBuild(manifest, INFO))
    deepStrictEqual(tlh.uploaded, ["tlh.drb"])
    strictEqual(tlh.annotations, "")

    // One day it may.
    const fixed = await afterSpellerBuild("lang-tlh", {
      "tlh": ["qagh", "chab"],
      "tlh-Piqd": ["qagh", "chab"],
    }, (manifest) => langProofingBuild(manifest, INFO))
    deepStrictEqual(fixed.uploaded, ["tlh.drb"])
    ok(fixed.annotations.includes("tlh-Piqd.drb now passes its check"))
  },
})

Deno.test({
  name: "a variant that fails its check fails the build",
  ignore: !hasTools,
  fn: async () => {
    await rejects(
      afterSpellerBuild("lang-crk", {
        "crk": ["nipâw", "atim"],
        "crk-Cans": ["2026-11-19"],
      }, (manifest) => langProofingBuild(manifest, INFO)),
      /crk-Cans-desktop\.zhfst has no word to check/,
    )
  },
})

Deno.test({
  name: "grammar-build checks giella-core's .drb and makes the variants'",
  ignore: !hasTools,
  fn: async () => {
    // Any .drb with both pipelines will do for the grammar's.
    let grammarDrb: Uint8Array<ArrayBuffer>
    await afterSpellerBuild(
      "lang-smj",
      { "smj": ["biejvve", "guolle"] },
      async (
        manifest,
      ) => {
        await langProofingBuild(manifest, INFO)
        grammarDrb = await Deno.readFile("build/tools/proofing/smj.drb")
      },
    )
    const smj = await afterSpellerBuild("lang-smj", {
      "smj": ["biejvve", "guolle"],
      "smj-SE": ["biejvve", "guolle"],
      "smj-x-old": ["beivve", "guolle"],
    }, async (manifest) => {
      await Deno.writeFile("bundle.drb", grammarDrb)
      await finishGrammarDrbs("bundle.drb", manifest, INFO)
    })
    deepStrictEqual(smj.drbs, [
      { name: "smj", path: "bundle.drb" },
      { name: "smj-x-old", path: "build/tools/proofing/smj-x-old.drb" },
    ])

    await rejects(
      afterSpellerBuild("lang-smj", { "smj": ["biejvve"] }, async (
        manifest,
      ) => {
        await Deno.writeTextFile("bundle.drb", "not a bundle")
        await finishGrammarDrbs("bundle.drb", manifest, INFO)
      }),
      /divvun-runtime list bundle\.drb failed/,
    )
  },
})
