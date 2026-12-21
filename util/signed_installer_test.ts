import { rejects, strictEqual } from "node:assert/strict"
import * as path from "@std/path"
import { globSignedInstaller } from "~/util/signed_installer.ts"
import { makeTempDir } from "~/util/temp.ts"

Deno.test("globSignedInstaller never returns an unsigned installer", async () => {
  using dir = await makeTempDir({ prefix: "signed-installer-test-" })
  const root = await Deno.realPath(dir.path)
  const find = () => globSignedInstaller("*_noarch-windows*.exe", { root })
  strictEqual(await find(), null)

  await Deno.writeTextFile(
    path.join(root, "speller-sjd_1.0.0_noarch-windows.UNSIGNED.exe"),
    "",
  )
  await rejects(
    find(),
    /unsigned.*speller-sjd_1\.0\.0_noarch-windows\.UNSIGNED/,
  )

  // As a retried step that signed the second time leaves them.
  const signed = path.join(root, "speller-sjd_1.0.0_noarch-windows.exe")
  await Deno.writeTextFile(signed, "")
  strictEqual(await find(), signed)
})
