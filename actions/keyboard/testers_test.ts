import { deepEqual, equal, ok } from "node:assert/strict"
import * as path from "@std/path"
import { makeTempDir } from "~/util/temp.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:divvun/divvun-keyboard.git")

const { fastlanePilotUpload } = await import("~/actions/fastlane/pilot.ts")
const { publishApkToTesters } = await import(
  "~/actions/google-play/publish-apk.ts"
)

const ignore = Deno.build.os === "windows"

/** Put a program `name` in `dir` that writes its arguments, one to a line, to `args`. */
async function recorder(dir: string, name: string) {
  await Deno.writeTextFile(
    path.join(dir, name),
    `#!/bin/sh\nprintf '%s\\n' "$@" > '${dir}/args'\nprintf '%s' "$ANDROID_PUBLISHER_CREDENTIALS" > '${dir}/credentials'\n`,
    { mode: 0o755 },
  )
  return async () =>
    (await Deno.readTextFile(path.join(dir, "args"))).trimEnd().split("\n")
}

Deno.test({
  name:
    "an Android build goes to Google Play's closed testers, whatever track its template sets",
  ignore,
  async fn() {
    using project = await makeTempDir()
    const args = await recorder(project.path, "gradlew")
    await publishApkToTesters(project.path, "{}")
    deepEqual(await args(), [
      "publishApk",
      "--track",
      "alpha",
      "--release-status",
      "completed",
    ])
    equal(
      await Deno.readTextFile(path.join(project.path, "credentials")),
      "{}",
    )
  },
})

Deno.test({
  name: "an iOS build is uploaded without giving it to anyone or submitting it",
  ignore,
  async fn() {
    using bin = await makeTempDir()
    const args = await recorder(bin.path, "fastlane")
    const before = Deno.env.get("PATH")!
    Deno.env.set("PATH", `${bin.path}:${before}`)
    try {
      await fastlanePilotUpload({
        apiKey: {
          key_id: "",
          issuer_id: "",
          key: "",
          duration: 1,
          in_house: false,
        },
        ipaPath: "HostingApp.ipa",
      })
    } finally {
      Deno.env.set("PATH", before)
    }
    const given = await args()
    deepEqual(given.slice(0, 2), ["pilot", "upload"])
    ok(given.includes("--skip_submission"))
    ok(given.includes("--skip_waiting_for_build_processing"))
    equal(
      given.some((arg) => /external|review|groups|changelog/.test(arg)),
      false,
    )
  },
})
