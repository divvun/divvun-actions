import { strictEqual } from "node:assert/strict"
import { fitsInRelease, RELEASE_ASSET_LIMIT } from "./github.ts"
import { makeTempDir } from "./temp.ts"

Deno.test("a file at GitHub's size limit does not fit in a release", async () => {
  using dir = await makeTempDir({ prefix: "release-size-" })
  const file = `${dir.path}/bundle.drb`
  await Deno.writeTextFile(file, "")
  await Deno.truncate(file, RELEASE_ASSET_LIMIT - 1)
  strictEqual(await fitsInRelease(file), true)
  await Deno.truncate(file, RELEASE_ASSET_LIMIT)
  strictEqual(await fitsInRelease(file), false)
})
