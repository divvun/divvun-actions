import { deepStrictEqual, ok, strictEqual } from "node:assert/strict"
import * as path from "@std/path"
import {
  analyserBoxName,
  analyserPackageName,
  analyserPath,
} from "~/util/analyser_package.ts"
import { makeTempDir } from "~/util/temp.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:giellalt/lang-crk.git")
Deno.env.delete("BUILDKITE_PLUGINS")
const { createPktBox, extractPktBox } = await import("./pkt_box.ts")

/** Whether there is a box, and one new enough to have `create --attr`. */
function boxInstalled(): boolean {
  try {
    const { stdout } = new Deno.Command("box", { args: ["create", "--help"] })
      .outputSync()
    return new TextDecoder().decode(stdout).includes("--attr")
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return false
    throw e
  }
}

/** Where `needle` starts in `haystack`, which has it once. */
function offsetOf(haystack: Uint8Array, needle: Uint8Array): number {
  const at = (from: number) => {
    for (let i = from; i <= haystack.length - needle.length; i++) {
      if (needle.every((byte, j) => haystack[i + j] === byte)) return i
    }
    return -1
  }
  const offset = at(0)
  ok(offset >= 0, "not stored as it is")
  strictEqual(at(offset + 1), -1)
  return offset
}

Deno.test({
  name: "every stored file in a .pkt.box starts on 16 bytes",
  ignore: !boxInstalled(),
  fn: async () => {
    using dir = await makeTempDir({ prefix: "pkt-box-test-" })
    // With box's default alignment of 8, a file after one of 5, 21 or 37 bytes
    // would start 8 bytes off.
    const files = new Map(
      [21, 5, 4096, 37, 9].map((size, i) => [
        `share/divvun/proofing/${i}.drb`,
        crypto.getRandomValues(new Uint8Array(size)),
      ]),
    )
    const inputs = []
    for (const [at, bytes] of files) {
      const file = path.join(dir.path, path.basename(at))
      await Deno.writeFile(file, bytes)
      inputs.push({ path: file, at, stored: true })
    }
    const archive = path.join(dir.path, "test.pkt.box")
    await createPktBox(archive, {
      pkg: "proofing-crk",
      version: "1.0.0",
      files: inputs,
    })

    const { stdout } = await new Deno.Command("box", {
      args: ["list", "--json", archive],
    }).output()
    const [{ entries }] = JSON.parse(new TextDecoder().decode(stdout))
    deepStrictEqual(
      entries
        .filter((entry: { type: string }) => entry.type === "file")
        .map((entry: { path: string; compression: string }) => [
          entry.path,
          entry.compression,
        ]),
      [...files.keys()].map((at) => [at, "stored"]),
    )
    const box = await Deno.readFile(archive)
    for (const [at, bytes] of files) {
      strictEqual(offsetOf(box, bytes) % 16, 0, at)
    }
  },
})

Deno.test({
  name: "an analyser box unpacks to where Giella installs analysers",
  ignore: !boxInstalled(),
  fn: async () => {
    using dir = await makeTempDir({ prefix: "pkt-box-test-" })
    const file = path.join(dir.path, "generator-gt-norm.hfstol")
    await Deno.writeTextFile(file, "generator")
    const archive = path.join(dir.path, analyserBoxName("sme", "1.0.0"))
    const at = analyserPath("sme", "generator-gt-norm.hfstol")
    await createPktBox(archive, {
      pkg: analyserPackageName("sme"),
      version: "1.0.0",
      files: [{ path: file, at }],
    })

    const out = path.join(dir.path, "out")
    await Deno.mkdir(out)
    await extractPktBox(archive, out)
    strictEqual(
      await Deno.readTextFile(
        path.join(out, "share/giella/sme/generator-gt-norm.hfstol"),
      ),
      "generator",
    )
  },
})
