import { match, strictEqual, throws } from "node:assert/strict"
import * as path from "@std/path"
import { makeTempDir } from "~/util/temp.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:giellalt/lang-gle.git")
Deno.env.delete("BUILDKITE_PLUGINS")
const { missingLicence, NO_LICENCE, requireLicence } = await import(
  "./licence.ts"
)

/** What `missingLicence` says of a checkout with `files`. */
async function withFiles(files: Record<string, string>) {
  using checkout = await makeTempDir({ prefix: "licence-test-" })
  for (const [name, text] of Object.entries(files)) {
    await Deno.writeTextFile(path.join(checkout.path, name), text)
  }
  const cwd = Deno.cwd()
  Deno.chdir(checkout.path)
  try {
    return await missingLicence()
  } finally {
    Deno.chdir(cwd)
  }
}

// The template's, as 52 repositories still have it.
const TEMPLATE = `It is of extreme importance that you fill in this file with
copyright information about the morphology contained in this directory.

__FIXME__
`

Deno.test("a repository with no LICENSE, or the template's, has no licence", async () => {
  match(
    (await withFiles({ "README.md": "" }))!,
    /giellalt\/lang-gle has no licence.* add a file named LICENSE/,
  )
  match((await withFiles({ LICENSE: "\n" }))!, /add a file named LICENSE/)
  match(
    (await withFiles({ LICENSE: TEMPLATE }))!,
    /giellalt\/lang-gle has no licence.* its LICENSE is still the template's/,
  )
})

Deno.test("a licence of any kind is one, whether or not GitHub knows it", async () => {
  strictEqual(
    await withFiles({ LICENSE: "GNU AGPL v.3, with an additional term" }),
    null,
  )
  // As lang-swe has them.
  strictEqual(
    await withFiles({ "LICENSE-CCBY": "Attribution 3.0", LICENSE: TEMPLATE }),
    null,
  )
})

Deno.test("a deploy step told that there is no licence fails with the reason", () => {
  requireLicence()
  Deno.env.set(NO_LICENCE, "giellalt/lang-gle has no licence")
  try {
    throws(requireLicence, /giellalt\/lang-gle has no licence/)
  } finally {
    Deno.env.delete(NO_LICENCE)
  }
})
