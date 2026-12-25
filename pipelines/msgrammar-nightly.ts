// Every night: profiles for the builds of Word that Microsoft has released.
//
// Word updates itself, and Divvun MS Office Proofing does nothing in a build
// without a profile. So a schedule in Buildkite starts a build of msgrammar's
// main that only does this: msgrammar's own tool makes the profiles that need
// no person, and they are pushed to main, whose ordinary build publishes them.
//
// A build whose functions changed needs a person, who looks at each change and
// writes down why it does not matter. This never does that: it fails instead,
// after pushing the others, and says what to do.

import * as path from "@std/path"
import * as builder from "~/builder.ts"
import type { CommandStep } from "~/builder/pipeline.ts"
import { profileTool } from "~/pipelines/msgrammar-profiles.ts"
import { command } from "~/pipelines/system-speller.ts"
import { ExpectedError } from "~/util/error.ts"
import { type Change, pushChange } from "~/util/push_change.ts"
import { makeTempDir } from "~/util/temp.ts"

/** What the tool says of a build that had no profile. */
export type BuildReport = {
  build: string
  /** The version users see, as in 2612. */
  version: string
  channels: string[]
  outcome: "written" | "changed" | "refused" | "unfetched"
  /** The build it was compared with. */
  against: string
  /** The places that changed, each before a space, or what was wrong. */
  details: string[]
}

/** Whether a schedule started this build, or a person with its "Run now". */
export function isNightly(): boolean {
  return builder.env.source === "schedule"
}

export function nightlySteps(): CommandStep[] {
  return [command({
    key: "word-profiles-update",
    label: "Word's profiles: the builds Microsoft has released",
    agents: { queue: "linux" },
    command: "divvun-actions run word-profiles-update",
    timeout_in_minutes: 120,
    concurrency: 1,
    concurrency_group: "msgrammar/word-profiles-update",
  })]
}

export async function runWordProfilesUpdate() {
  using dir = await makeTempDir({ prefix: "word-builds-" })
  const report = path.join(dir.path, "report.json")
  const target = path.resolve("target")
  let builds: BuildReport[] = []
  const commit = await pushChange(builder.env.repo, async (clone) => {
    const tool = (...args: string[]) =>
      profileTool([...args, "--profiles", path.join(clone, "profiles")], {
        cwd: clone,
        env: { CARGO_TARGET_DIR: target },
      })
    // Microsoft's files are kept for another attempt.
    const cache = path.join(dir.path, "files")
    await tool("update", "--cache", cache, "--report", report)
    builds = JSON.parse(await Deno.readTextFile(report))
    const written = builds.filter((build) => build.outcome === "written")
    if (written.length === 0) return null
    await tool("release")
    return profilesCommit(written)
  })

  const notice = nightlyNotice(builds, commit)
  if (notice) {
    await builder.annotate(notice.style, "word-profiles", notice.body)
  }
  const left = builds.filter((build) => build.outcome !== "written")
  if (left.length > 0) {
    throw ExpectedError.create(
      `No profile could be made for Word ${
        left.map((build) => `${build.build} (${build.outcome})`).join(", ")
      }: the note on the build's page says what to do`,
    )
  }
}

const describe = (build: BuildReport) =>
  `${build.build} (${build.version}, ${build.channels.join(" and ")})`

function profilesCommit(written: BuildReport[]): Change {
  const added = written.length <= 2
    ? `Word ${written.map((build) => build.build).join(" and ")}`
    : `${written.length} builds of Word`
  return {
    paths: ["profiles"],
    message: [
      `chore(profiles): Add ${added}`,
      "",
      ...written.map((build) => `- ${describe(build)}`),
      "",
      "Made by the nightly build with `divvun-msproofing-profile update`,",
      "without notes: no function differs from a build with a profile.",
    ].join("\n"),
  }
}

const TOOL = "cargo run --release -p divvun-msproofing-profile --"
const list = (builds: BuildReport[]) =>
  builds.map((build) => `- ${describe(build)}`)

/** What the build's page says of the builds, or null if there were none. */
export function nightlyNotice(
  builds: BuildReport[],
  commit: string | null,
): { style: "success" | "error"; body: string } | null {
  if (builds.length === 0) return null
  const of = (outcome: BuildReport["outcome"]) =>
    builds.filter((build) => build.outcome === outcome)
  const parts: string[][] = []

  const written = of("written")
  if (written.length > 0) {
    parts.push([
      `**Profiles made for ${written.length} of Word's builds**, in ${commit}. ` +
      "The build that this push started publishes them.",
      "",
      ...list(written),
    ])
  }

  // One set of notes does for a version: the others are then like that build.
  const versions = Map.groupBy(of("changed"), (build) => build.version)
  for (const [version, [first, ...others]] of versions) {
    const places = first.details.map((detail) => detail.split(" ")[0])
    parts.push([
      `**A person has to look at Word ${describe(first)}.** ` +
      `${places.length} of the functions the add-in uses are not what they ` +
      `were in ${first.against}, and Divvun's proofing does nothing in that ` +
      "build until its profile is out.",
      "",
      "1. In a checkout of msgrammar, see what each does now and did not before:",
      "   ```sh",
      `   ${TOOL} compare ${first.build} --against ${first.against} \\`,
      `     ${places.join(" ")}`,
      "   ```",
      "2. Write for each why that does not matter to the add-in, as a JSON " +
      'object: `{"word.fetch": "…"}`. If it does matter, the add-in has to change.',
      "3. Make the profile, and give the profiles their next version:",
      "   ```sh",
      `   ${TOOL} make ${first.build} --against ${first.against} --notes notes.json`,
      `   ${TOOL} release`,
      "   ```",
      "4. Try that build in Word, then commit and push to `main`, which publishes it.",
      ...(others.length > 0
        ? [
          "",
          `The other builds of ${version} need no notes then, and the next ` +
          `night makes them: ${others.map((build) => build.build).join(", ")}.`,
        ]
        : []),
    ])
  }

  const refused = of("refused")
  if (refused.length > 0) {
    parts.push([
      "**The add-in or its profile tool has to change** for these, whatever a " +
      "person writes of them:",
      "",
      ...refused.map((build) =>
        `- ${describe(build)}: ${build.details.join("; ")}`
      ),
    ])
  }

  const unfetched = of("unfetched")
  if (unfetched.length > 0) {
    parts.push([
      "**Microsoft's servers did not give the files** of these. The next night " +
      "tries again, so there is nothing to do unless this goes on:",
      "",
      ...unfetched.map((build) =>
        `- ${describe(build)}: ${build.details.join("; ")}`
      ),
    ])
  }

  return {
    style: written.length === builds.length ? "success" : "error",
    body: parts.map((part) => part.join("\n")).join("\n\n"),
  }
}
