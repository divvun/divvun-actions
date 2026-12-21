import { deepStrictEqual, match } from "node:assert/strict"
import * as path from "@std/path"
import { assetFileName } from "~/util/asset_name.ts"
import { makeTempDir } from "~/util/temp.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set(
  "BUILDKITE_REPO",
  "git@github.com:divvun/divvunspell-libreoffice.git",
)
Deno.env.delete("BUILDKITE_PLUGINS")
const { runLibreOfficeExtensionMacosOxt } = await import("./macos.ts")

async function script(file: string, lines: string) {
  await Deno.writeTextFile(file, `#!/bin/sh\nset -eu\n${lines}\n`, {
    mode: 0o755,
  })
}

// With stand-ins on PATH for gh, which has the release's archives in $RELEASE,
// for lipo, whose output is its inputs one after the other, and for make.
Deno.test({
  name: "the macOS extension is built from both Macs' runtime libraries",
  ignore: Deno.build.os === "windows",
  fn: async () => {
    using dir = await makeTempDir({ prefix: "lo-macos-oxt-test-" })
    const bin = path.join(dir.path, "bin")
    const release = path.join(dir.path, "release")
    const checkout = path.join(dir.path, "checkout")
    for (const made of [bin, release, checkout]) await Deno.mkdir(made)

    for (const target of ["aarch64-apple-darwin", "x86_64-apple-darwin"]) {
      const stem = `libdivvun_runtime-${target}`
      for (const part of ["lib", "include"]) {
        await Deno.mkdir(path.join(dir.path, stem, part), { recursive: true })
      }
      await Deno.writeTextFile(
        path.join(dir.path, stem, "lib/libdivvun_runtime.a"),
        `${target}\n`,
      )
      await Deno.writeTextFile(
        path.join(dir.path, stem, "include/divvun_runtime.h"),
        "",
      )
      const archive = assetFileName(
        "libdivvun_runtime",
        target,
        "v0.4.0-dev.20261221T000000Z+build.400",
        "tar.xz",
      )
      const { success } = await new Deno.Command("tar", {
        args: ["-cJf", path.join(release, archive), "-C", dir.path, stem],
      }).output()
      deepStrictEqual(success, true)
    }

    await script(
      path.join(bin, "gh"),
      `while [ $# -gt 0 ]; do
  case "$1" in
    --dir) to="$2" ;;
    --pattern) pattern="$2" ;;
  esac
  shift
done
cp "$RELEASE"/$pattern "$to"`,
    )
    await script(
      path.join(bin, "lipo"),
      '[ "$1 $4" = "-create -output" ] && cat "$2" "$3" > "$5"',
    )
    const record = (what: string) =>
      `echo "${what}: $(cat "$RUNTIME_LIB/libdivvun_runtime.a" | tr '\\n' ' ')" >> "$LOG"
[ -f "$RUNTIME_INC/divvun_runtime.h" ]`
    await script(path.join(bin, "make"), record("make $*"))
    await script(path.join(bin, "buildkite-agent"), 'echo "$*" >> "$LOG"')
    await script(
      path.join(checkout, "make-oxt-macos.sh"),
      `${record("make-oxt-macos.sh")}\ntouch macos.oxt`,
    )

    const log = path.join(dir.path, "log")
    const env = {
      PATH: `${bin}:${Deno.env.get("PATH")}`,
      GH_TOKEN: "none",
      RELEASE: release,
      LOG: log,
    }
    const before = Object.keys(env).map((name) =>
      [name, Deno.env.get(name)] as const
    )
    const cwd = Deno.cwd()
    Deno.chdir(checkout)
    for (const [name, value] of Object.entries(env)) Deno.env.set(name, value)
    try {
      await runLibreOfficeExtensionMacosOxt()
    } finally {
      Deno.chdir(cwd)
      for (const [name, value] of before) {
        if (value === undefined) Deno.env.delete(name)
        else Deno.env.set(name, value)
      }
    }

    const [test, build, upload] = (await Deno.readTextFile(log)).split("\n")
    const both = "aarch64-apple-darwin x86_64-apple-darwin "
    deepStrictEqual([test, build], [
      `make -C native test: ${both}`,
      `make-oxt-macos.sh: ${both}`,
    ])
    match(upload, /^artifact upload .*divvunspell-libreoffice-macos\.oxt/)
  },
})
