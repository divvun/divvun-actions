import { strictEqual } from "node:assert/strict"
import type { BuildProps } from "./mod.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:giellalt/lang-sjd.git")
Deno.env.delete("BUILDKITE_PLUGINS")
const { pahkatExclusion, pahkatSkipReason } = await import("./mod.ts")
const { proofingName } = await import("./pahkat.ts")

const spellers = (on: boolean) => ({ spellers: on }) as BuildProps

Deno.test("pahkatSkipReason publishes public repos with spellers enabled", () => {
  strictEqual(pahkatSkipReason("lang-sme", spellers(true), false), null)
  strictEqual(
    pahkatSkipReason("lang-nno-x-ext-apertium", spellers(true), false),
    null,
  )
})

Deno.test("pahkatSkipReason skips repos without spellers enabled", () => {
  const reason = "build.spellers is not true in .build-config.yml"
  strictEqual(pahkatSkipReason("lang-sjd", spellers(false), false), reason)
  strictEqual(
    pahkatSkipReason("lang-est-x-plamk", spellers(false), false),
    reason,
  )
  strictEqual(pahkatSkipReason("lang-zxx", undefined, false), reason)
})

Deno.test("pahkatSkipReason skips private and sensitive repos", () => {
  strictEqual(
    pahkatSkipReason("lang-sjd-x-private", spellers(true), false),
    "repo name ends in -x-private",
  )
  strictEqual(
    pahkatSkipReason("lang-foo-x-sensitive", spellers(true), false),
    "repo name ends in -x-sensitive",
  )
  strictEqual(
    pahkatSkipReason("lang-isl", spellers(true), true),
    "repo is private",
  )
})

Deno.test("a proofing package is kept off Pahkat by its repo's name alone", () => {
  // Private, and with a package all the same.
  for (const name of ["lang-otw", "lang-rmn", "lang-rmu", "lang-zul"]) {
    strictEqual(pahkatExclusion(name), null)
  }
  strictEqual(
    pahkatExclusion("lang-crl-x-private"),
    "repo name ends in -x-private",
  )
  strictEqual(
    pahkatExclusion("lang-foo-x-sensitive"),
    "repo name ends in -x-sensitive",
  )
})

Deno.test("proofingName names the release by the language's English name", async () => {
  strictEqual(
    await proofingName("se", "Northern Sami"),
    "North Sámi (proofing)",
  )
  strictEqual(await proofingName("kl", "Kalaallisut"), "Kalaallisut (proofing)")
  strictEqual(await proofingName("sjd", "Kildin"), "Kildin Sámi (proofing)")
})

Deno.test("proofingName falls back to manifest.toml's name for an unknown language", async () => {
  strictEqual(await proofingName("qqq", "Private"), "Private (proofing)")
})
