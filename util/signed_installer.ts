import * as path from "@std/path"
import { globFiles } from "~/util/glob.ts"

/**
 * The first signed Windows installer matching `pattern`, or null if nothing
 * matches. A build step whose signing fails leaves the installer unsigned,
 * with `.UNSIGNED.` in its name; when that is all there is, this throws, so
 * that no deploy uploads it under a signed installer's name.
 */
export async function globSignedInstaller(
  pattern: string,
  options?: { root?: string },
): Promise<string | null> {
  const files = await globFiles(pattern, options)
  const signed = files.filter((file) =>
    !path.basename(file).includes(".UNSIGNED.")
  )
  if (files.length > 0 && signed.length === 0) {
    throw new Error(
      `Refusing to publish an unsigned installer: ${
        files.map((file) => path.basename(file)).join(", ")
      }. Its build step's log says why signing failed.`,
    )
  }
  return signed[0] ?? null
}
