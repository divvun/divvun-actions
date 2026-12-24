import { deepEqual, equal, match, rejects } from "node:assert/strict"
import * as path from "@std/path"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:divvun/divvun-keyboard.git")

const builder = await import("~/builder.ts")
const { useAppKbdgen } = await import("~/actions/keyboard/kbdgen.ts")
const { checkTemplate } = await import("~/actions/keyboard/compatibility.ts")
const { KeyboardType } = await import("~/actions/keyboard/types.ts")
const { blake3Hash } = await import("~/util/hash.ts")
const { makeTempDir } = await import("~/util/temp.ts")

const NORMAL = "divvun/divvun-keyboard"
const DEV = "divvun/divvun-dev-keyboard"
const MACOS = "aarch64-apple-darwin"
const LINUX = "x86_64-unknown-linux-gnu"
const ASSETS = {
  [MACOS]: "kbdgen_aarch64-apple-darwin_4.0.0-dev.20270101T000000Z",
  [LINUX]: "kbdgen_x86-64-unknown-linux-gnu_4.0.0-dev.20270101T000000Z",
}

/** A stand-in for a kbdgen, which clones `branch` if it names one. */
const kbdgen = (name: string, keys = "") =>
  `#!/bin/sh\n# ${keys}\necho ${name}\n`
const PINNED = kbdgen("pinned", "spellerPath")
const NEWEST = kbdgen("newest", "proofingPackage proofing-bundles")

/**
 * Runs `test` on an agent whose image has the pinned kbdgen, with a gh that
 * downloads from the directory `release` and records its arguments in `calls`.
 */
async function onAgent(
  repoPath: string,
  test: (
    agent: { root: string; release: string; calls: string },
  ) => Promise<void>,
) {
  using root = await makeTempDir({ prefix: "app-kbdgen-test-" })
  const [bin, release, calls] = ["bin", "release", "calls"].map((name) =>
    path.join(root.path, name)
  )
  await Deno.mkdir(bin)
  await Deno.mkdir(release)
  await Deno.writeTextFile(calls, "")
  await Deno.writeTextFile(path.join(bin, "kbdgen"), PINNED, { mode: 0o755 })
  await Deno.writeTextFile(
    path.join(bin, "gh"),
    `#!/bin/sh
echo "$*" >> '${calls}'
while [ $# -gt 0 ]; do
  case $1 in --dir) dir=$2 ;; --pattern) pattern=$2 ;; esac
  shift
done
cd '${release}'
for file in $pattern; do
  [ -f "$file" ] || { echo "no assets match the file pattern" >&2; exit 1; }
  cp "$file" "$dir"
done
`,
    { mode: 0o755 },
  )
  const before = {
    repoPath: builder.env.repoPath,
    PATH: Deno.env.get("PATH")!,
    GH_TOKEN: Deno.env.get("GH_TOKEN"),
  }
  builder.env.repoPath = repoPath
  Deno.env.set("PATH", `${bin}:${before.PATH}`)
  Deno.env.set("GH_TOKEN", "test")
  try {
    await test({ root: root.path, release, calls })
  } finally {
    builder.env.repoPath = before.repoPath
    Deno.env.set("PATH", before.PATH)
    if (before.GH_TOKEN == null) Deno.env.delete("GH_TOKEN")
    else Deno.env.set("GH_TOKEN", before.GH_TOKEN)
  }
}

/** Puts `files` on the release, with BLAKE3SUMS of what `listed` holds. */
async function publish(
  release: string,
  files: Record<string, string>,
  listed = files,
) {
  let sums = ""
  for (const [name, text] of Object.entries(listed)) {
    await Deno.writeTextFile(path.join(release, name), text)
    sums += `${await blake3Hash(path.join(release, name))}  ${name}\n`
  }
  await Deno.writeTextFile(path.join(release, "BLAKE3SUMS"), sums)
  for (const [name, text] of Object.entries(files)) {
    await Deno.writeTextFile(path.join(release, name), text)
  }
}

async function kbdgenOnPath(): Promise<string> {
  const { stdout } = await new Deno.Command("kbdgen", { args: ["--version"] })
    .output()
  return new TextDecoder().decode(stdout).trim()
}

async function useIn(root: string, target?: string) {
  const directory = path.join(root, "download")
  await Deno.mkdir(directory)
  await useAppKbdgen(directory, target)
}

const test = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, ignore: Deno.build.os === "windows", fn })

test("the normal app keeps the agent's kbdgen and downloads none", async () => {
  for (const target of [MACOS, LINUX] as const) {
    await onAgent(NORMAL, async ({ root, release, calls }) => {
      await publish(release, { [ASSETS[target]]: NEWEST })
      await useIn(root, target)
      equal(await kbdgenOnPath(), "pinned")
      equal(await Deno.readTextFile(calls), "")
    })
  }
})

test("the Dev app gets its platform's kbdgen from v4-latest", async () => {
  for (const target of [MACOS, LINUX] as const) {
    await onAgent(DEV, async ({ root, release, calls }) => {
      await publish(release, {
        [ASSETS[MACOS]]: kbdgen(MACOS),
        [ASSETS[LINUX]]: kbdgen(LINUX),
        "kbdgen_x86-64-pc-windows-msvc_4.0.0-dev.20270101T000000Z.exe": "",
      })
      await useIn(root, target)
      equal(await kbdgenOnPath(), target)
      const tags = (await Deno.readTextFile(calls)).trim().split("\n").map((
        call,
      ) => call.split(" ").slice(0, 5).join(" "))
      deepEqual(
        tags,
        Array(2).fill("release download v4-latest --repo divvun/kbdgen"),
      )
    })
  }
})

test("a missing or wrong kbdgen fails the Dev app's step", async () => {
  const cases: [
    (release: string) => Promise<void>,
    RegExp,
  ][] = [
    [
      (release) => publish(release, { [ASSETS[LINUX]]: NEWEST }),
      /no assets match/,
    ],
    [
      (release) =>
        publish(
          release,
          { [ASSETS[MACOS]]: "truncated" },
          { [ASSETS[MACOS]]: NEWEST },
        ),
      /kbdgen release BLAKE3 checksum mismatch or missing entry: kbdgen_aarch64-apple-darwin_/,
    ],
    [
      (release) =>
        publish(release, { [ASSETS[MACOS]]: "#!/bin/sh\nexit 126\n" }),
      /exited with code 126/,
    ],
  ]
  for (const [prepare, reason] of cases) {
    await onAgent(DEV, async ({ root, release }) => {
      await prepare(release)
      await rejects(useIn(root, MACOS), (e: Error) => {
        equal(e.name, "ExpectedError")
        match(
          e.message,
          /^divvun\/divvun-dev-keyboard is built with the newest kbdgen, but release v4-latest of divvun\/kbdgen gave none that runs on aarch64-apple-darwin: /,
        )
        match(e.message, reason)
        return true
      })
      equal(await kbdgenOnPath(), "pinned")
    })
  }
})

/**
 * Runs `test` with GitHub's giellakbd-android taken from a local repository,
 * whose `main` reads spellers and whose proofing-bundles has proofing.
 */
async function withTemplates(root: string, test: () => Promise<void>) {
  const template = path.join(root, "divvun/giellakbd-android.git")
  await Deno.mkdir(path.join(template, "app"), { recursive: true })
  const git = async (...args: string[]) => {
    const { success, stderr } = await new Deno.Command("git", {
      args: [
        ...["user.name=t", "user.email=t@example.com", "commit.gpgsign=false"]
          .flatMap((setting) => ["-c", setting]),
        ...["-C", template, ...args],
      ],
    }).output()
    equal(success, true, new TextDecoder().decode(stderr))
  }
  const commit = async (gradle: string) => {
    await Deno.writeTextFile(path.join(template, "app/build.gradle"), gradle)
    await git("add", ".")
    await git("commit", "--quiet", "--message=app")
  }
  await git("init", "--quiet", "--initial-branch=main")
  await commit("implementation 'no.divvun:divvunspell'")
  await git("checkout", "--quiet", "-b", "proofing-bundles")
  await commit("implementation 'no.divvun:divvun-runtime-android'")
  await git("checkout", "--quiet", "main")

  const settings = {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `url.${root}/.insteadOf`,
    GIT_CONFIG_VALUE_0: "https://github.com/",
  }
  for (const [name, value] of Object.entries(settings)) {
    Deno.env.set(name, value)
  }
  try {
    await test()
  } finally {
    for (const name of Object.keys(settings)) Deno.env.delete(name)
  }
}

test("each app's kbdgen fits the branch of the template it clones", async () => {
  await onAgent(NORMAL, async ({ root }) => {
    await useIn(root, LINUX)
    await withTemplates(root, () => checkTemplate(KeyboardType.Android))
  })
  await onAgent(DEV, async ({ root, release }) => {
    await publish(release, { [ASSETS[LINUX]]: NEWEST })
    await useIn(root, LINUX)
    await withTemplates(root, () => checkTemplate(KeyboardType.Android))
  })
})

test("a kbdgen that clones the other app's branch is refused", async () => {
  await onAgent(DEV, async ({ root, release }) => {
    await publish(release, {
      [ASSETS[LINUX]]: kbdgen("newest", "proofingPackage"),
    })
    await useIn(root, LINUX)
    await withTemplates(root, async () => {
      await rejects(
        checkTemplate(KeyboardType.Android),
        /giellakbd-android at [0-9a-f]+ is too old for newest/,
      )
    })
  })
})
