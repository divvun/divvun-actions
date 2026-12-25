import { deepEqual, equal, rejects } from "node:assert/strict"
import * as path from "@std/path"
import { makeTempDir } from "~/util/temp.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:divvun/pahkat-next.git")
Deno.env.set("BUILDKITE_BRANCH", "main")
Deno.env.delete("BUILDKITE_PLUGINS")

const builder = await import("~/builder.ts")
const { latestDevVersions, repositoryLicense, waitUntilServing } = await import(
  "~/util/pahkat.ts"
)
const { pipelinePahkatServer } = await import("~/pipelines/pahkat-server.ts")

const COMMIT = "9325eeee505eefeb7bf74650388070a828b78a79"
const OLDER = "2efd68b517c9ff65d55d1b0dde4bab435c581633"

/**
 * A server answering `/version` with each of `commits` in turn, then the
 * last for good, on a clock that moves only as the wait sleeps.
 */
function serving(commits: (string | Error)[]) {
  let time = 0
  const asked: string[] = []
  const slept: number[] = []
  const clock = {
    fetch: (input: URL | Request | string) => {
      asked.push(`${input}`)
      const next = commits.length > 1 ? commits.shift()! : commits[0]
      if (next instanceof Error) return Promise.reject(next)
      return Promise.resolve(Response.json({ version: "3.0.0", commit: next }))
    },
    sleep: (ms: number) => {
      slept.push(ms)
      time += ms
      return Promise.resolve()
    },
    now: () => time,
  }
  return { clock, asked, slept }
}

Deno.test("the CLI waits until ten answers in a row name its build", async () => {
  const answers = [
    OLDER,
    COMMIT,
    new Error("refused"),
    ...Array(12).fill(COMMIT),
  ]
  const { clock, asked, slept } = serving(answers)
  await waitUntilServing(COMMIT, "https://pahkat.test/", clock)
  equal(asked[0], "https://pahkat.test/version")
  equal(asked.length, 13)
  equal(slept.filter((ms) => ms > 0).length, 2)
})

Deno.test("the CLI gives up on a server that never serves its build", async () => {
  const { clock } = serving([OLDER])
  await rejects(
    waitUntilServing(COMMIT, "https://pahkat.test/", clock),
    new RegExp(
      `did not serve ${COMMIT} within 15 minutes; it last answered commit ${OLDER}`,
    ),
  )
})

Deno.test("the CLI is published only after the server's image is pinned", () => {
  const steps = pipelinePahkatServer().steps as {
    key?: string
    label?: string
    depends_on?: string | string[]
  }[]
  const bump = steps.find((step) => step.label === "Bump k8s app manifest")
  const publish = steps.find((step) => step.label === "Publish CLI to Pahkat")
  equal(bump?.key != null, true)
  equal((publish?.depends_on as string[]).includes(bump!.key!), true)
})

// A stand-in for gh on PATH that answers as GitHub does.
Deno.test({
  name: "a release takes the licence GitHub knows, or the one stated, or none",
  ignore: Deno.build.os === "windows",
  fn: async () => {
    using bin = await makeTempDir({ prefix: "licence-api-test-" })
    const github = async (script: string) =>
      await Deno.writeTextFile(
        path.join(bin.path, "gh"),
        `#!/bin/sh\n${script}\n`,
        { mode: 0o755 },
      )
    const knows = (spdx: string) =>
      `echo '{"path": "LICENSE", "license": {"spdx_id": "${spdx}"}}'`
    const licenseUrl =
      `https://github.com/divvun/pahkat-next/blob/${COMMIT}/LICENSE`
    const stateIn = "manifest.toml, under [package]"
    const { commit } = builder.env
    const oldPath = Deno.env.get("PATH")!
    builder.env.commit = COMMIT
    Deno.env.set("PATH", `${bin.path}:${oldPath}`)
    try {
      await github(knows("GPL-3.0"))
      deepEqual(await repositoryLicense({ stateIn }), {
        license: "GPL-3.0",
        licenseUrl,
      })

      const repo = "giellalt/lang-sma"
      deepEqual(await repositoryLicense({ repo, commit: OLDER }), {
        license: "GPL-3.0",
        licenseUrl: `https://github.com/${repo}/blob/${OLDER}/LICENSE`,
      })

      await github(knows("NOASSERTION"))
      deepEqual(
        await repositoryLicense({ stated: "AGPL-3.0-or-later", stateIn }),
        { license: "AGPL-3.0-or-later", licenseUrl },
      )
      await rejects(
        repositoryLicense({ stateIn }),
        /does not recognise the one in LICENSE of divvun\/pahkat-next\. State its SPDX identifier in manifest\.toml, under \[package\]/,
      )

      await github("echo 'gh: Not Found (HTTP 404)' >&2; exit 1")
      deepEqual(await repositoryLicense({ stated: "MIT" }), { license: "MIT" })
      await rejects(
        repositoryLicense({ stateIn }),
        /finds none in divvun\/pahkat-next\. State/,
      )

      await github("echo 'gh: Bad credentials (HTTP 401)' >&2; exit 1")
      await rejects(
        repositoryLicense({ stated: "MIT" }),
        /Could not ask GitHub/,
      )
    } finally {
      builder.env.commit = commit
      Deno.env.set("PATH", oldPath)
    }
  },
})

Deno.test("the newest versions are asked for at once, and none is no error", async () => {
  const { fetch } = globalThis
  const answers = [
    Response.json({
      data: {
        p0: { latest: { version: "1.1.0" } },
        // Without a release on the channel, and not there at all.
        p1: { latest: null },
        p2: null,
      },
    }),
    Response.json({ data: null, errors: [{ message: "too much" }] }),
    new Response("", { status: 503 }),
  ]
  let asked = 0
  globalThis.fetch = () => Promise.resolve(answers[asked++])
  try {
    const packages = ["divvun-tts", "tts-text-sma", "tts-text-smj"]
    deepEqual(
      await latestDevVersions(packages),
      new Map([["divvun-tts", "1.1.0"]]),
    )
    equal(asked, 1)
    await rejects(latestDevVersions(packages), /graphql answered too much/)
    await rejects(latestDevVersions(packages), /graphql answered 503/)
  } finally {
    globalThis.fetch = fetch
  }
})
