import { deepStrictEqual, rejects, strictEqual } from "node:assert/strict"
import * as path from "@std/path"
import { makeTempDir } from "~/util/temp.ts"
import { writeStatusJson } from "./core.ts"
import { hasGrammar } from "./github-client.ts"
import type { SyncStatus } from "./types.ts"

const props = { apiKey: "key", repoNames: [], orgs: [] }

Deno.test("a language has grammar when its build makes a grammar checker", async () => {
  const configs: Record<string, [number, string]> = {
    "giellalt/lang-sme": [
      200,
      "build:\n  spellers: true\n  grammar-checkers: true\n",
    ],
    "giellalt/lang-crk": [
      200,
      "build:\n  spellers: true\n  grammar-checkers: false\n",
    ],
    "giellalt/lang-zxx": [404, ""],
    "giellalt/lang-xxx": [403, ""],
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = (url) => {
    const [, repo] = String(url).match(
      /\/repos\/([^/]+\/[^/]+)\/contents\/\.build-config\.yml$/,
    )!
    const [status, text] = configs[repo]
    return Promise.resolve(new Response(text, { status }))
  }
  try {
    strictEqual(await hasGrammar(props, "giellalt/lang-sme"), true)
    strictEqual(await hasGrammar(props, "giellalt/lang-crk"), false)
    strictEqual(await hasGrammar(props, "giellalt/lang-zxx"), false)
    await rejects(
      hasGrammar(props, "giellalt/lang-xxx"),
      /lang-xxx\/.* HTTP 403/,
    )
  } finally {
    globalThis.fetch = realFetch
  }
})

Deno.test("status.json says which languages have grammar, beside what it had", async () => {
  using dir = await makeTempDir({ prefix: "status-test-" })
  const file = path.join(dir.path, "status.json")
  const result = (name: string) =>
    ({
      repoName: `giellalt/${name}`,
      pipeline: { slug: name, tags: [":package: beta"] },
    }) as unknown as SyncStatus
  await writeStatusJson(
    ["lang-sme", "lang-crk", "keyboard-sme", "lang-xxx"].map(result),
    { "giellalt/lang-sme": { "proofing-sme": { dev: "1.0.0-dev" } } },
    { "giellalt/lang-sme": true, "giellalt/lang-crk": false },
    file,
  )
  deepStrictEqual(JSON.parse(await Deno.readTextFile(file)), {
    "lang-sme": {
      maturity: "beta",
      grammar: true,
      packages: { "proofing-sme": { dev: "1.0.0-dev" } },
    },
    "lang-crk": { maturity: "beta", grammar: false },
    "keyboard-sme": { maturity: "beta" },
    "lang-xxx": { maturity: "beta" },
  })
})
