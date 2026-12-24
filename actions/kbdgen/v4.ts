// kbdgen's builds are published to rolling prereleases of KBDGEN_REPO. Its
// `main` branch replaces KBDGEN_DEV_TAG, whose kbdgen builds production's
// Windows keyboards (actions/keyboard/build/toolchain.ts). Its `v4` branch
// replaces KBDGEN_V4_TAG with kbdgen and the text service installer, which the
// "kbdgen v4 (test)" group of a format 4 keyboard's pipeline builds from, and
// which the Dev Keyboards app's builds have kbdgen from
// (actions/keyboard/kbdgen.ts).

import * as builder from "~/builder.ts"

export const KBDGEN_REPO = "divvun/kbdgen"
export const KBDGEN_DEV_BRANCH = "main"
/** The rolling prerelease of KBDGEN_REPO that each main build replaces. */
export const KBDGEN_DEV_TAG = "dev-latest"
export const KBDGEN_V4_BRANCH = "v4"
/** The rolling prerelease of KBDGEN_REPO that each v4 build replaces. */
export const KBDGEN_V4_TAG = "v4-latest"
export const KBDGEN_NAME = "kbdgen"
/** The kbdgen that Windows keyboard builds run. */
export const KBDGEN_WINDOWS_TARGET = "x86_64-pc-windows-msvc"

/** A push to `branch`, outside a pull request and a tag. */
function isPushTo(branch: string): boolean {
  if (builder.env.pullRequest && builder.env.pullRequest !== "false") {
    return false
  }
  return !builder.env.tag && builder.env.branch === branch
}

/** A push to KBDGEN_V4_BRANCH, outside a pull request and a tag. */
export function isKbdgenV4Build(): boolean {
  return isPushTo(KBDGEN_V4_BRANCH)
}

/** A rolling prerelease of KBDGEN_REPO that a branch's builds replace. */
export type KbdgenPrerelease = {
  tag: string
  /** The release title for a build of `version`. */
  name: (version: string) => string
  /**
   * Whether the version carries `+build.<n>`. v4-latest's names never have,
   * and dev-latest's do, as the other tools' dev-latest releases' do.
   */
  buildNumber: boolean
}

/** The prerelease this build replaces, if it is a push to a branch with one. */
export function kbdgenPrerelease(): KbdgenPrerelease | null {
  if (isPushTo(KBDGEN_DEV_BRANCH)) {
    return {
      tag: KBDGEN_DEV_TAG,
      name: (version) => `v${version}`,
      buildNumber: true,
    }
  }
  if (isKbdgenV4Build()) {
    return {
      tag: KBDGEN_V4_TAG,
      name: (version) => `kbdgen v4 ${version}`,
      buildNumber: false,
    }
  }
  return null
}
