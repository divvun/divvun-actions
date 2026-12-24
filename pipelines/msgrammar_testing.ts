import * as path from "@std/path"
import { makeTempDir } from "~/util/temp.ts"

/**
 * Run `test` in a checkout with `files`, where Pahkat's server gives every
 * request the answer `answer` makes.
 */
export async function withCheckout(
  files: Record<string, string>,
  answer: () => Response,
  test: () => Promise<void>,
): Promise<void> {
  using dir = await makeTempDir({ prefix: "msgrammar-checkout-" })
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(dir.path, name)
    await Deno.mkdir(path.dirname(file), { recursive: true })
    await Deno.writeTextFile(file, text)
  }
  const cwd = Deno.cwd()
  const { fetch } = globalThis
  globalThis.fetch = () => Promise.resolve(answer())
  Deno.chdir(dir.path)
  try {
    await test()
  } finally {
    Deno.chdir(cwd)
    globalThis.fetch = fetch
  }
}

/** The answer when the newest profiles of Word on the server are `version`. */
export const newestProfiles = (version: string) => () =>
  new Response(null, {
    status: 303,
    headers: {
      location:
        `/v1/download/main/msproofing-word-profiles/${version}/profiles.exe`,
    },
  })

export const nothing = () => new Response(null, { status: 404 })

/** The file with the version of the repository's profiles. */
export const edition = (version: string) => ({
  "profiles/edition.json": JSON.stringify({ version, sha256: "" }),
})
