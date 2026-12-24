import { equal, rejects } from "node:assert/strict"
import * as path from "@std/path"
import { makeTempDir } from "~/util/temp.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:giellalt/keyboard-udu.git")

const { default: keyboardDeploy } = await import("./deploy.ts")
const { KeyboardType } = await import("./types.ts")

/**
 * Deploys keyboard-udu, whose bundle does not exist, so that no deploy gets as
 * far as an upload, to a server that answers `status`. Returns the requests the
 * server got and what was annotated.
 */
async function deploy(status: number) {
  using dir = await makeTempDir({ prefix: "keyboard-deploy-test-" })
  const annotations = path.join(dir.path, "annotations")
  await Deno.writeTextFile(annotations, "")
  await Deno.writeTextFile(
    path.join(dir.path, "buildkite-agent"),
    `#!/bin/sh\necho "$*" >> '${annotations}'\n`,
    { mode: 0o755 },
  )
  const PATH = Deno.env.get("PATH")!
  const realFetch = globalThis.fetch
  const requests: string[] = []
  Deno.env.set("PATH", `${dir.path}:${PATH}`)
  globalThis.fetch = (input, init) => {
    requests.push(`${init?.method ?? "GET"} ${input}`)
    return Promise.resolve(new Response("", { status }))
  }
  try {
    await keyboardDeploy({
      payloadPath: path.join(dir.path, "absent.pkg"),
      keyboardType: KeyboardType.MacOS,
      bundlePath: path.join(dir.path, "udu.kbdgen"),
      channel: "nightly",
      pahkatRepo: "https://pahkat.example/main/",
      packageId: "keyboard-udu",
      version: "0.1.0",
      secrets: {
        pahkatApiKey: "",
        awsAccessKeyId: "",
        awsSecretAccessKey: "",
      },
    })
  } finally {
    globalThis.fetch = realFetch
    Deno.env.set("PATH", PATH)
  }
  return { requests, annotations: await Deno.readTextFile(annotations) }
}

const test = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, ignore: Deno.build.os === "windows", fn })

test("a keyboard without a package on the old Pahkat server is not deployed", async () => {
  const { requests, annotations } = await deploy(404)
  equal(requests.length, 1)
  equal(
    requests[0],
    "GET https://pahkat.example/main/packages/keyboard-udu/index.toml",
  )
  equal(annotations.startsWith("annotate --style info"), true)
  equal(annotations.includes("no package keyboard-udu"), true)
})

test("a keyboard with a package is deployed, and a failed check fails", async () => {
  await rejects(deploy(200), /targets\/macos\.yaml/)
  await rejects(deploy(500), /Could not check for pahkat package/)
})
