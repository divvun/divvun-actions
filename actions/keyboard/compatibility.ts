/**
 * Whether the parts of a phone keyboard app fit each other. kbdgen fills in
 * the app's template, of which it clones one branch, with layouts from the
 * keyboard-* repositories' `main`, while kbdgen itself is the agent's, or the
 * newest for the Dev Keyboards app (kbdgen.ts). So a change that all of them
 * make reaches a build in pieces, and pieces that do not fit can still build: a
 * kbdgen that names proofing packages, filling in a template that reads .bhfst
 * spellers, makes an app without suggestions and no error.
 */
import { Buffer } from "node:buffer"
import { KeyboardType } from "~/actions/keyboard/types.ts"
import * as builder from "~/builder.ts"
import { ExpectedError } from "~/util/error.ts"
import logger from "~/util/log.ts"
import { Kbdgen } from "~/util/shared.ts"
import { makeTempDir } from "~/util/temp.ts"

type MobileKeyboard = KeyboardType.iOS | KeyboardType.Android

const TEMPLATES = {
  [KeyboardType.iOS]: {
    repo: "divvun/giellakbd-ios",
    file: "Keyboard/Info.plist",
    proofing: "DivvunProofingPackage",
  },
  [KeyboardType.Android]: {
    repo: "divvun/giellakbd-android",
    file: "app/build.gradle",
    proofing: "no.divvun:divvun-runtime-android",
  },
}

const IOS_PROJECT = "GiellaKeyboard.xcodeproj/project.pbxproj"

/** The layout key that only a kbdgen that knows proofing packages has in it. */
const PROOFING_KEY = "proofingPackage"
const SPELLER_KEYS = ["spellerPackageKey", "spellerPath"]

/**
 * The branch of the templates that a kbdgen with this name in it clones. One
 * without it clones their default branch.
 */
const PROOFING_BRANCH = "proofing-bundles"

/** One of the parts, and whether it takes proofing packages. */
export type Part = { name: string; proofing: boolean }

const NEWER_KBDGEN =
  "Its app needs the kbdgen that kbdgen's v4-latest release has: divvun-actions' actions/keyboard/kbdgen.ts gives it to an app, and docker/tools/kbdgen.ts and macos-image-templates choose the one in the agents' images."

/** What is wrong with filling in `template` with `kbdgen`, if anything is. */
export function templateMismatch(kbdgen: Part, template: Part): string | null {
  if (kbdgen.proofing === template.proofing) return null
  return template.proofing
    ? `${kbdgen.name} is too old for ${template.name}, which spells with proofing packages that this kbdgen does not know. ${NEWER_KBDGEN}`
    : `${template.name} is too old for ${kbdgen.name}, which gives keyboards proofing packages. The template reads .bhfst spellers, so its app would have no suggestions. Merge the template's change to proofing packages into the branch that this kbdgen clones.`
}

/** The keys of a layout's `iOS` config and those of its `android` config. */
function configKeys(layout: unknown): string[][] {
  const sections = layout as Record<string, { config?: object } | undefined>
  return ["iOS", "android"].map((section) =>
    Object.keys(sections?.[section]?.config ?? {})
  )
}

/**
 * What is wrong with giving `kbdgen` these layouts, by tag, if anything is.
 * Each kbdgen ignores the other's keys, so a config with both fits either, and
 * one with only the other's makes a keyboard without suggestions.
 */
export function layoutMismatch(
  kbdgen: Part,
  layouts: Record<string, unknown>,
): string | null {
  const [read, ignored] = kbdgen.proofing
    ? [[PROOFING_KEY], SPELLER_KEYS]
    : [SPELLER_KEYS, [PROOFING_KEY]]
  const tags = Object.keys(layouts).filter((tag) =>
    configKeys(layouts[tag]).some((keys) =>
      keys.some((key) => ignored.includes(key)) &&
      !keys.some((key) => read.includes(key))
    )
  ).sort()
  if (tags.length === 0) return null
  return kbdgen.proofing
    ? `These layouts are too old for ${kbdgen.name}: ${
      tags.join(", ")
    }. They name a .bhfst speller with ${
      SPELLER_KEYS.join(" and ")
    }. Name its proofing package too in their keyboard-* repositories, with ${PROOFING_KEY} and proofingTag.`
    : `${kbdgen.name} is too old for these layouts, whose proofing packages it does not know: ${
      tags.join(", ")
    }. ${NEWER_KBDGEN}`
}

/**
 * What is wrong with building an app whose Xcode project is `pbxproj` with the
 * iOS SDK `sdk`, if anything is. Xcode itself only warns of a minimum iOS
 * newer than its SDK, and then fails on whatever the app uses of it.
 */
export function sdkMismatch(
  template: string,
  pbxproj: string,
  sdk: string,
): string | null {
  const minimums = [
    ...pbxproj.matchAll(/IPHONEOS_DEPLOYMENT_TARGET = ([\d.]+);/g),
  ].map((match) => match[1])
  const newer = minimums.find((minimum) => compareVersions(minimum, sdk) > 0)
  return newer == null
    ? null
    : `This agent's Xcode is too old for ${template}: it has the iOS ${sdk} SDK, and the app needs iOS ${newer}. Build it on an agent with a newer Xcode.`
}

function compareVersions(a: string, b: string): number {
  return a.localeCompare(b, "en", { numeric: true })
}

async function read(command: string, args: string[]): Promise<string> {
  const { stdout, stderr, status } = await builder.output(command, args)
  if (!status.success) {
    throw new Error(
      `${command} ${args[0]} exited with ${status.code}: ${stderr.trim()}`,
    )
  }
  return stdout.trim()
}

/**
 * The kbdgen on PATH, and the branch of the templates it clones, if it names
 * one. Its version says nothing of what it knows, since v4-latest is replaced
 * without a new one, so its binary is searched for the names.
 */
async function pathKbdgen(): Promise<Part & { branch: string | null }> {
  const file = await read("which", ["kbdgen"])
  const version = await read(file, ["--version"])
  const binary = Buffer.from(await Deno.readFile(file))
  return {
    name: `${version} (${file})`,
    proofing: binary.includes(PROOFING_KEY),
    branch: binary.includes(PROOFING_BRANCH) ? PROOFING_BRANCH : null,
  }
}

/**
 * Fail unless the kbdgen on PATH, and for iOS the agent's Xcode, can build the
 * template that kbdgen is about to clone.
 */
export async function checkTemplate(keyboardType: MobileKeyboard) {
  const { repo, file, proofing } = TEMPLATES[keyboardType]
  const kbdgen = await pathKbdgen()

  using clone = await makeTempDir({ prefix: "keyboard-template-" })
  await read("git", [
    "clone",
    "--quiet",
    "--depth=1",
    "--filter=blob:none",
    "--no-checkout",
    ...(kbdgen.branch ? ["--branch", kbdgen.branch] : []),
    `https://github.com/${repo}.git`,
    clone.path,
  ])
  const git = (...args: string[]) => read("git", ["-C", clone.path, ...args])
  const commit = await git("rev-parse", "--short", "HEAD")
  const template = {
    name: `${repo}${kbdgen.branch ? `'s ${kbdgen.branch}` : ""} at ${commit}`,
    proofing: (await git("show", `HEAD:${file}`)).includes(proofing),
  }
  logger.info(`Building ${template.name} with ${kbdgen.name}`)

  const problem = templateMismatch(kbdgen, template) ??
    (keyboardType === KeyboardType.iOS
      ? sdkMismatch(
        template.name,
        await git("show", `HEAD:${IOS_PROJECT}`),
        await read("xcrun", ["--sdk", "iphoneos", "--show-sdk-version"]),
      )
      : null)
  if (problem != null) throw ExpectedError.create(problem)
}

/** Fail unless the kbdgen on PATH can read the layouts fetched into the bundle. */
export async function checkLayouts(bundlePath: string) {
  const problem = layoutMismatch(
    await pathKbdgen(),
    await Kbdgen.loadLayouts(bundlePath),
  )
  if (problem != null) throw ExpectedError.create(problem)
}
