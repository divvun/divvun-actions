import * as path from "@std/path"
import { makeOuttoInstaller } from "~/actions/outto/lib.ts"
import type { OuttoBuilder, OuttoPlatform } from "~/util/outto.ts"
import { makeTempDir } from "~/util/temp.ts"

function outtoInstalled(): boolean {
  try {
    return new Deno.Command("outto", { args: ["--version"] })
      .outputSync().success
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return false
    throw e
  }
}

/**
 * Test that the outto on PATH builds an unsigned installer from the manifest
 * `stage` returns once it has staged the files in the directory it is given.
 * outto reads only the manifest of the system it runs on, and refuses one it
 * cannot parse or finds invalid. Ignored where there is no outto.
 */
export function testOuttoBuilds(
  name: string,
  stage: (platform: OuttoPlatform, dir: string) => Promise<OuttoBuilder>,
): void {
  Deno.test({
    name,
    ignore: !["windows", "darwin"].includes(Deno.build.os) || !outtoInstalled(),
    fn: async () => {
      const target = Deno.build.os === "windows" ? "windows" : "macos"
      using source = await makeTempDir({ prefix: "outto-test-" })
      using output = await makeTempDir({ prefix: "outto-test-out-" })
      const configPath = path.join(output.path, "outto.toml")
      await (await stage(target, source.path)).write(configPath)
      await makeOuttoInstaller({
        configPath,
        sourceDir: source.path,
        outputPath: path.join(
          output.path,
          target === "windows" ? "test.exe" : "test.app",
        ),
        target,
      })
    },
  })
}
