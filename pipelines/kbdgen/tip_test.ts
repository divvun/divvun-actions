import { equal } from "node:assert/strict"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:divvun/kbdgen.git")
const { tipKbdgenArtifact } = await import("./tip.ts")
const { kbdgenPath } = await import("./mod.ts")
const { KBDGEN_WINDOWS_TARGET } = await import("~/actions/kbdgen/v4.ts")

Deno.test("the text service is built with the kbdgen its build has", () => {
  const built = kbdgenPath("windows", KBDGEN_WINDOWS_TARGET)
  equal(tipKbdgenArtifact(false), built)
  equal(tipKbdgenArtifact(true), `signed/${built}`)
})
