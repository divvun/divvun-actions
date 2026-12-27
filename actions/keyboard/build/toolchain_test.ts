import { deepEqual, equal, rejects } from "node:assert/strict"
import * as path from "@std/path"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:giellalt/keyboard-sme.git")

const { downloadKbdi, downloadWindowsKbdgen } = await import("./toolchain.ts")
const { blake3Hash } = await import("~/util/hash.ts")
const { makeTempDir } = await import("~/util/temp.ts")

const NAME =
  "kbdgen_x86-64-pc-windows-msvc_3.0.0-dev.20261224T000000Z+build.178.exe"

const KBDI_X86 =
  "kbdi_i686-pc-windows-msvc_0.5.1-dev.20261227T000000Z+build.1.exe"
const KBDI_X64 =
  "kbdi_x86-64-pc-windows-msvc_0.5.1-dev.20261227T000000Z+build.1.exe"
const KBDI_ARM64 =
  "kbdi_aarch64-pc-windows-msvc_0.5.1-dev.20261227T000000Z+build.1.exe"

async function withFakeGh<T>(
  expectedTag: string,
  assets: Record<string, string>,
  sums: string,
  fn: (work: string) => Promise<T>,
): Promise<T> {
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
[ "$3" = '${expectedTag}' ] || { echo "release not found" >&2; exit 1; }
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
    return await fn(work)
  } finally {
    Deno.env.set("PATH", PATH)
    if (token == null) Deno.env.delete("GH_TOKEN")
    else Deno.env.set("GH_TOKEN", token)
  }
}

/** Downloads kbdgen from a dev-latest release that has `assets`. */
function download(assets: Record<string, string>, sums: string) {
  return withFakeGh(
    "dev-latest",
    assets,
    sums,
    async (work) =>
      path.relative(work, await downloadWindowsKbdgen("dev-latest", work)),
  )
}

async function sumsFor(entries: Record<string, string>): Promise<string> {
  using dir = await makeTempDir({ prefix: "toolchain-test-" })
  const lines: string[] = []
  for (const [name, text] of Object.entries(entries)) {
    const file = path.join(dir.path, name)
    await Deno.writeTextFile(file, text)
    lines.push(`${await blake3Hash(file)}  ${name}`)
  }
  return lines.join("\n") + "\n"
}

function sum(text: string): Promise<string> {
  return sumsFor({ [NAME]: text })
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

test("Windows keyboards get the checked x86 and x64 kbdi of a prerelease", async () => {
  const assets = {
    [KBDI_X86]: "kbdi-x86",
    [KBDI_X64]: "kbdi-x64",
    [KBDI_ARM64]: "kbdi-arm64",
  }
  const sums = await sumsFor(assets)
  for (const tag of ["dev-latest", "v4-latest"]) {
    await withFakeGh(tag, assets, sums, async (work) => {
      const binDir = await downloadKbdi(tag, work)
      equal(path.relative(work, binDir), "kbdi-bin")
      const files = Array.from(
        Deno.readDirSync(binDir),
        ({ name }) => name,
      ).sort()
      deepEqual(files, ["kbdi-x64.exe", "kbdi.exe"])
      equal(await Deno.readTextFile(path.join(binDir, "kbdi.exe")), "kbdi-x86")
      equal(
        await Deno.readTextFile(path.join(binDir, "kbdi-x64.exe")),
        "kbdi-x64",
      )
    })
  }
  await rejects(
    withFakeGh(
      "dev-latest",
      assets,
      await sumsFor({ ...assets, [KBDI_X64]: "tampered" }),
      (work) => downloadKbdi("dev-latest", work),
    ),
    /mismatch/,
  )
})
