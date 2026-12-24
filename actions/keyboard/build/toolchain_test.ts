import { equal, rejects } from "node:assert/strict"
import * as path from "@std/path"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:giellalt/keyboard-sme.git")

const { downloadWindowsKbdgen } = await import("./toolchain.ts")
const { blake3Hash } = await import("~/util/hash.ts")
const { makeTempDir } = await import("~/util/temp.ts")

const NAME =
  "kbdgen_x86-64-pc-windows-msvc_3.0.0-dev.20261224T000000Z+build.178.exe"

/** Downloads kbdgen from a dev-latest release that has `assets`. */
async function download(assets: Record<string, string>, sums: string) {
  using dir = await makeTempDir({ prefix: "toolchain-test-" })
  const [bin, release, work] = ["bin", "release", "work"].map((name) =>
    path.join(dir.path, name)
  )
  for (const directory of [bin, release, work]) await Deno.mkdir(directory)
  for (const [name, text] of Object.entries(assets)) {
    await Deno.writeTextFile(path.join(release, name), text, { mode: 0o755 })
  }
  await Deno.writeTextFile(path.join(release, "BLAKE3SUMS"), sums)
  await Deno.writeTextFile(
    path.join(bin, "gh"),
    `#!/bin/sh
[ "$3" = dev-latest ] || { echo "release not found" >&2; exit 1; }
while [ $# -gt 0 ]; do
  case $1 in --dir) dir=$2 ;; --pattern) pattern=$2 ;; esac
  shift
done
cd '${release}' && cp -p $pattern "$dir"
`,
    { mode: 0o755 },
  )
  const PATH = Deno.env.get("PATH")!
  const token = Deno.env.get("GH_TOKEN")
  Deno.env.set("PATH", `${bin}:${PATH}`)
  Deno.env.set("GH_TOKEN", "test")
  try {
    return path.relative(
      work,
      await downloadWindowsKbdgen("dev-latest", work),
    )
  } finally {
    Deno.env.set("PATH", PATH)
    if (token == null) Deno.env.delete("GH_TOKEN")
    else Deno.env.set("GH_TOKEN", token)
  }
}

async function sum(text: string): Promise<string> {
  using dir = await makeTempDir({ prefix: "toolchain-test-" })
  const file = path.join(dir.path, "file")
  await Deno.writeTextFile(file, text)
  return `${await blake3Hash(file)}  ${NAME}\n`
}

const test = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, ignore: Deno.build.os === "windows", fn })

test("Windows keyboards get the checked x64 kbdgen of a prerelease", async () => {
  const kbdgen = "#!/bin/sh\necho kbdgen\n"
  const arm = NAME.replace("x86-64", "aarch64")
  equal(
    await download({ [NAME]: kbdgen, [arm]: "" }, await sum(kbdgen)),
    path.join("kbdgen", NAME),
  )
  await rejects(download({ [NAME]: kbdgen }, await sum("another")), /mismatch/)
  await rejects(
    download(
      { [NAME]: "#!/bin/sh\nexit 1\n" },
      await sum("#!/bin/sh\nexit 1\n"),
    ),
  )
})
