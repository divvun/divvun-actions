import { equal, match } from "node:assert/strict"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:divvun/divvun-keyboard.git")

const { layoutMismatch, sdkMismatch, templateMismatch } = await import(
  "~/actions/keyboard/compatibility.ts"
)

const oldKbdgen = { name: "kbdgen 3.0.0", proofing: false }
const newKbdgen = { name: "kbdgen 4.0.0", proofing: true }
const oldTemplate = { name: "divvun/giellakbd-ios at 0000000", proofing: false }
const newTemplate = { name: "divvun/giellakbd-ios at 1111111", proofing: true }

const speller = {
  iOS: { config: { spellerPackageKey: "https://…", spellerPath: "se.bhfst" } },
}
const proofing = {
  android: {
    config: { proofingPackage: "main/proofing-sme", proofingTag: "se" },
  },
}

Deno.test("a kbdgen and a template of the same age fit", () => {
  equal(templateMismatch(oldKbdgen, oldTemplate), null)
  equal(templateMismatch(newKbdgen, newTemplate), null)
})

Deno.test("the older of a kbdgen and a template that do not fit is named first", () => {
  match(
    templateMismatch(oldKbdgen, newTemplate) ?? "",
    /^kbdgen 3\.0\.0 is too old for divvun\/giellakbd-ios at 1111111/,
  )
  match(
    templateMismatch(newKbdgen, oldTemplate) ?? "",
    /^divvun\/giellakbd-ios at 0000000 is too old for kbdgen 4\.0\.0/,
  )
})

Deno.test("every layout that does not fit kbdgen is named", () => {
  match(
    layoutMismatch(newKbdgen, { se: speller, sma: speller, fi: proofing }) ??
      "",
    /too old for kbdgen 4\.0\.0: se, sma\./,
  )
  match(
    layoutMismatch(oldKbdgen, { se: proofing, fi: speller }) ?? "",
    /^kbdgen 3\.0\.0 is too old for these layouts.*: se\./,
  )
})

Deno.test("a layout with the keys of both kbdgens fits either", () => {
  const iOS = { config: { ...speller.iOS.config, ...proofing.android.config } }
  equal(layoutMismatch(newKbdgen, { se: { iOS, android: iOS } }), null)
  equal(layoutMismatch(oldKbdgen, { se: { iOS, android: iOS } }), null)
  match(
    layoutMismatch(newKbdgen, { se: { iOS, android: speller.iOS } }) ?? "",
    /too old for kbdgen 4\.0\.0: se\./,
  )
})

Deno.test("layouts that fit kbdgen, or have no speller, pass", () => {
  const plain = { nb: { iOS: {} }, nn: { android: { config: null } }, sv: {} }
  equal(layoutMismatch(newKbdgen, { se: proofing, ...plain }), null)
  equal(layoutMismatch(oldKbdgen, { se: speller, ...plain }), null)
})

Deno.test("an app that needs a newer iOS than Xcode's SDK is refused", () => {
  const project = (...minimums: string[]) =>
    minimums.map((v) => `\t\t\tIPHONEOS_DEPLOYMENT_TARGET = ${v};\n`).join("")
  equal(sdkMismatch("app", project("26.0", "26.0"), "26.0"), null)
  equal(sdkMismatch("app", project("15.0"), "27.2"), null)
  equal(sdkMismatch("app", project("9.0"), "18.5"), null)
  match(
    sdkMismatch("app", project("15.0", "26.0"), "18.5") ?? "",
    /the iOS 18\.5 SDK, and the app needs iOS 26\.0/,
  )
})
