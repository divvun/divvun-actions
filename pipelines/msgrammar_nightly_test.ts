// msgrammar's nightly build, run against a stand-in for its profile tool and a
// local repository.
import { deepEqual, equal, match, ok, rejects } from "node:assert/strict"
import * as path from "@std/path"
import { type CommandStep, validatePipeline } from "~/builder/pipeline.ts"
import {
  edition,
  nothing,
  withCheckout,
} from "~/pipelines/msgrammar_testing.ts"
import { makeTempDir } from "~/util/temp.ts"

const REPOSITORY = "git@github.com:divvun/divvun-msproofing.git"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", REPOSITORY)
Deno.env.delete("BUILDKITE_PLUGINS")
const builder = await import("~/builder.ts")
const { createCiPipeline } = await import("~/cli.ts")
const { nightlyNotice, runWordProfilesUpdate } = await import(
  "~/pipelines/msgrammar-nightly.ts"
)

builder.env.repo = REPOSITORY
builder.env.branch = "main"
builder.env.tag = undefined
builder.env.pullRequest = "false"

Deno.test("only a scheduled build of main makes profiles, and it does nothing else", async () => {
  try {
    for (
      const [source, branch, nightly] of [
        ["schedule", "main", true],
        ["webhook", "main", false],
        [undefined, "main", false],
        ["schedule", "feature", false],
      ] as const
    ) {
      builder.env.source = source
      builder.env.branch = branch
      await withCheckout(edition("1.0.0"), nothing, async () => {
        const pipeline = await createCiPipeline()
        validatePipeline(pipeline)
        const commands = (pipeline.steps as CommandStep[]).map((step) =>
          step.command
        )
        const update = "divvun-actions run word-profiles-update"
        if (nightly) deepEqual(commands, [update])
        else ok(commands.length > 1 && !commands.includes(update))
      })
    }
  } finally {
    builder.env.source = undefined
    builder.env.branch = "main"
  }
})

// Does with the builds of $NIGHTLY/offers what the tool does with Microsoft's:
// makes the profiles that are missing, unless their line says otherwise.
const CARGO = `#!/bin/sh
set -eu
echo "$*" >> "$NIGHTLY/cargo.log"
while [ "$1" != -- ]; do shift; done
shift
command=$1
shift
while [ $# -gt 0 ]; do
  case "$1" in
    --profiles) profiles=$2 ;;
    --report) report=$2 ;;
  esac
  shift 2
done
if [ "$command" = release ]; then
  ls "$profiles/word" | grep -c . > "$profiles/edition.json"
  exit
fi
comma=
echo "[" > "$report"
while read -r build outcome; do
  if [ -e "$profiles/word/$build.json" ]; then continue; fi
  [ "$outcome" != written ] || echo made > "$profiles/word/$build.json"
  echo "$comma" '{"build":"'$build'","version":"2612","channels":["Current"],
    "outcome":"'$outcome'","against":"16.0.1.1","details":["word.fetch changed"]}' >> "$report"
  comma=,
done < "$NIGHTLY/offers"
echo "]" >> "$report"
if [ -e "$NIGHTLY/meanwhile" ]; then
  mv "$NIGHTLY/meanwhile" "$NIGHTLY/meanwhile.done"
  sh "$NIGHTLY/meanwhile.done"
fi
`

const AGENT = `#!/bin/sh
echo "$*" >> "$NIGHTLY/annotations"
`

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { success, stdout, stderr } = await new Deno.Command("git", {
    args,
    cwd,
  }).output()
  const decoder = new TextDecoder()
  if (!success) throw new Error(decoder.decode(stderr))
  return decoder.decode(stdout)
}

type Night = {
  /** Has Microsoft offer `builds`, each with what comes of it. */
  offer: (builds: Record<string, string>) => Promise<void>
  /** Runs `script` in a clone of main, and pushes, while the job is at work. */
  meanwhile: (script: string) => Promise<void>
  /** The files with profiles on main. */
  profiles: () => Promise<string[]>
  /** The messages of the commits pushed to main, newest first. */
  pushed: () => Promise<string[]>
  annotations: () => string
}

/**
 * Runs `body` where main has a profile of 16.0.1.1. git may use local files
 * only, so nothing here can reach GitHub.
 */
async function atNight(body: (night: Night) => Promise<void>) {
  await using dir = await makeTempDir({ prefix: "nightly-test-" })
  const at = (...parts: string[]) => path.join(dir.path, ...parts)
  const origin = at("divvun-msproofing.git")
  const env: Record<string, string> = {
    NIGHTLY: dir.path,
    PATH: `${at("bin")}:${Deno.env.get("PATH")}`,
    GIT_ALLOW_PROTOCOL: "file",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_CONFIG_COUNT: "3",
    GIT_CONFIG_KEY_0: `url.file://${origin}.insteadOf`,
    GIT_CONFIG_VALUE_0: REPOSITORY,
    GIT_CONFIG_KEY_1: "user.name",
    GIT_CONFIG_VALUE_1: "test",
    GIT_CONFIG_KEY_2: "user.email",
    GIT_CONFIG_VALUE_2: "test@example.com",
  }
  const before = Object.keys(env).map((key) =>
    [key, Deno.env.get(key)] as const
  )
  const cwd = Deno.cwd()
  try {
    for (const [key, value] of Object.entries(env)) Deno.env.set(key, value)
    await Deno.mkdir(at("bin"))
    await Deno.writeTextFile(at("bin/cargo"), CARGO, { mode: 0o755 })
    await Deno.writeTextFile(at("bin/buildkite-agent"), AGENT, { mode: 0o755 })
    await Deno.writeTextFile(at("annotations"), "")
    await Deno.mkdir(at("seed/profiles/word"), { recursive: true })
    await Deno.writeTextFile(at("seed/profiles/edition.json"), "1\n")
    await Deno.writeTextFile(at("seed/profiles/word/16.0.1.1.json"), "made\n")
    await git(at("seed"), "init", "--quiet", "--initial-branch=main")
    await git(at("seed"), "add", ".")
    await git(at("seed"), "commit", "--quiet", "--message=seed")
    await git(dir.path, "clone", "--quiet", "--bare", "seed", origin)
    await Deno.mkdir(at("checkout"))
    Deno.chdir(at("checkout"))
    await body({
      offer: (builds) =>
        Deno.writeTextFile(
          at("offers"),
          Object.entries(builds).map((line) => line.join(" ") + "\n").join(""),
        ),
      meanwhile: (script) =>
        Deno.writeTextFile(
          at("meanwhile"),
          `set -eu
git clone --quiet ${REPOSITORY} "$NIGHTLY/other"
cd "$NIGHTLY/other"
${script}
git add .
git commit --quiet -m other
git push --quiet origin HEAD
`,
        ),
      profiles: async () =>
        (await git(origin, "ls-tree", "--name-only", "main:profiles/word"))
          .trim().split("\n"),
      pushed: async () =>
        (await git(origin, "log", "-z", "--format=%B", "main")).split("\0")
          .map((message) => message.trim()).filter((message) => message !== "")
          .slice(0, -1),
      annotations: () => Deno.readTextFileSync(at("annotations")),
    })
  } finally {
    Deno.chdir(cwd)
    for (const [key, value] of before) {
      if (value == null) Deno.env.delete(key)
      else Deno.env.set(key, value)
    }
  }
}

const nightTest = (name: string, body: (night: Night) => Promise<void>) =>
  Deno.test({
    name,
    ignore: Deno.build.os === "windows",
    fn: () => atNight(body),
  })

nightTest("new builds' profiles are pushed to main once", async (night) => {
  await night.offer({ "16.0.2.1": "written", "16.0.2.2": "written" })
  await runWordProfilesUpdate()
  deepEqual(await night.profiles(), [
    "16.0.1.1.json",
    "16.0.2.1.json",
    "16.0.2.2.json",
  ])
  const [message, ...others] = await night.pushed()
  equal(others.length, 0)
  match(message, /^chore\(profiles\): Add Word 16\.0\.2\.1 and 16\.0\.2\.2\n\n/)
  match(message, /\n- 16\.0\.2\.2 \(2612, Current\)\n/)
  match(
    night.annotations(),
    /^annotate --style success --context word-profiles/,
  )

  // The next night there is nothing to do, and nothing to say.
  const said = night.annotations()
  await runWordProfilesUpdate()
  equal((await night.pushed()).length, 1)
  equal(night.annotations(), said)
})

nightTest(
  "a push that loses a race begins again from what won it",
  async (night) => {
    await night.offer({ "16.0.2.1": "written", "16.0.2.2": "written" })
    // Another such job, or a person, was faster with one of the two.
    await night.meanwhile("echo theirs > profiles/word/16.0.2.1.json")
    await runWordProfilesUpdate()
    const messages = await night.pushed()
    equal(messages.length, 2)
    match(messages[0], /^chore\(profiles\): Add Word 16\.0\.2\.2\n/)
    equal(messages[1], "other")
    equal((await night.profiles()).length, 3)
  },
)

nightTest(
  "a job that was too late altogether pushes nothing",
  async (night) => {
    await night.offer({ "16.0.2.1": "written" })
    await night.meanwhile("echo theirs > profiles/word/16.0.2.1.json")
    await runWordProfilesUpdate()
    deepEqual(await night.pushed(), ["other"])
    equal(night.annotations(), "")
  },
)

nightTest(
  "a build that needs a person fails, after the others are pushed",
  async (night) => {
    await night.offer({
      "16.0.2.1": "written",
      "16.0.3.1": "changed",
      "16.0.4.1": "unfetched",
    })
    await rejects(
      runWordProfilesUpdate(),
      /No profile could be made for Word 16\.0\.3\.1 \(changed\), 16\.0\.4\.1 \(unfetched\)/,
    )
    deepEqual(await night.profiles(), ["16.0.1.1.json", "16.0.2.1.json"])
    equal((await night.pushed()).length, 1)
    const said = night.annotations()
    match(said, /^annotate --style error --context word-profiles/)
    match(said, /compare 16\.0\.3\.1 --against 16\.0\.1\.1 \\\n +word\.fetch\n/)
    match(said, /did not give the files[^]*16\.0\.4\.1/)
  },
)

nightTest("a push that is always refused fails the job", async (night) => {
  await night.offer({ "16.0.2.1": "written" })
  const hook = path.join(
    Deno.env.get("NIGHTLY")!,
    "divvun-msproofing.git/hooks/pre-receive",
  )
  await Deno.writeTextFile(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 })
  await rejects(runWordProfilesUpdate(), /Could not push to divvun-msproofing/)
  deepEqual(await night.pushed(), [])
})

Deno.test("one build of a new version speaks for the others", () => {
  const build = (name: string, version: string) => ({
    build: name,
    version,
    channels: ["CurrentPreview", "Current"],
    outcome: "changed" as const,
    against: "16.0.1.1",
    details: [
      "word.fetch changed: other instructions",
      "grammar.submit changed",
    ],
  })
  const notice = nightlyNotice([
    build("16.0.2.1", "2612"),
    build("16.0.2.2", "2612"),
    build("16.0.3.1", "2701"),
  ], null)!
  equal(notice.style, "error")
  equal(notice.body.match(/A person has to look at/g)?.length, 2)
  match(notice.body, /2 of the functions the add-in uses are not/)
  match(notice.body, / word\.fetch grammar\.submit\n/)
  match(notice.body, /other builds of 2612 need no notes[^]*16\.0\.2\.2\./)
  equal(nightlyNotice([], null), null)
})
