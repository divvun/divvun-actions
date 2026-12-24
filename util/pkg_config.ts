import * as path from "@std/path"

/**
 * Writes `<name>.pc` in `dir`: what tells a configure script that asks
 * pkg-config that a Rust port's tools are there. `version` is that of the
 * original the port keeps to, which is what such a script compares. The port
 * has no C++ library, so the file names none.
 */
export async function writePkgConfig(
  dir: string,
  name: string,
  version: string,
) {
  await Deno.writeTextFile(
    path.join(dir, `${name}.pc`),
    `Name: ${name}\nDescription: Divvun's ${name}-rs, which keeps to ${name} ${version}\nVersion: ${version}\n`,
  )
}
