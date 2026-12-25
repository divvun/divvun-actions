import type { Env } from "~/util/env.ts"

const PRERELEASE_IDENTIFIER = String
  .raw`(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)`
const SEMVER = String.raw`(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)` +
  String.raw`(?:-${PRERELEASE_IDENTIFIER}(?:\.${PRERELEASE_IDENTIFIER})*)?` +
  String.raw`(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?`

/**
 * Release tags accepted by the central trust boundary.
 *
 * Repositories use either `v1.2.3`, a namespaced tag such as
 * `speller-sme/v1.2.3`, or `kbd-tsf-v1.2.3`.
 */
export const TRUSTED_RELEASE_TAG = new RegExp(
  String.raw`^(?:v|kbd-tsf-v|[A-Za-z0-9._-]+/v)${SEMVER}$`,
)

type TrustEnv = Pick<
  Env,
  "branch" | "tag" | "pullRequest" | "repoHost" | "repoPath"
>

export type TrustedReleaseMode = "release" | "dev" | null

// deploy/openbao.sh admits the pipelines of the repositories trusted here,
// by slug: change the two together.
const DIVVUN_RELEASE_REPOSITORIES = new Set([
  "divvun-msproofing",
  "divvunspell",
  "divvun-keyboard",
  "divvun-dev-keyboard",
  "kbdgen",
  "kbdi",
  "divvun-runtime",
  "divvun-tts-engine",
  "gut",
  "divvun-worker-tts",
  "divvun-speech-py",
  "divvun-wind",
  "outto",
  "rsigncode",
  "hfst-rs",
  "foma-rs",
  "apertium-build",
  "cg3-rs",
  "divvun-actions",
  "keyboard-viewer",
  "drb-kicker",
  "teaksta",
  "divvun-worker-proofing",
  "divvun-worker-speller",
  "pahkat",
  "pahkat-next",
  "divvun-statsd",
  "blobby",
  "pdf-strings",
  "kielipankki-donatespeech-app",
  "divvunspell-libreoffice",
  "windivvun-service",
  "macdivvun-service",
])

function isTrustedRepository(owner: string, repoName: string): boolean {
  if (owner === "divvun") return DIVVUN_RELEASE_REPOSITORIES.has(repoName)
  if (owner === "bbqsrc") return repoName === "box"
  if (owner === "subethaedit") return repoName === "subethaedit"
  if (owner === "necessary-nu") return repoName === "frakt"
  if (owner === "borealium") return repoName === "borealium.org"
  if (owner !== "giellalt") return false

  return repoName === "giella-core" ||
    ["lang-", "dict-", "keyboard-", "shared-", "template-"].some(
      (prefix) => repoName.startsWith(prefix),
    )
}

export function isPullRequest(
  env: Pick<Env, "pullRequest">,
): boolean {
  return env.pullRequest != null && env.pullRequest !== "false"
}

export function isTrustedBranch(
  env: Pick<Env, "branch" | "tag" | "pullRequest">,
  branches: readonly string[] = ["main"],
): boolean {
  return !isPullRequest(env) && !env.tag && env.branch != null &&
    branches.includes(env.branch)
}

export function isTrustedTag(
  env: Pick<Env, "tag" | "pullRequest">,
  pattern: RegExp = TRUSTED_RELEASE_TAG,
): boolean {
  if (isPullRequest(env) || !env.tag) return false

  // Avoid stateful behavior if a caller passes a global or sticky expression.
  pattern.lastIndex = 0
  return pattern.test(env.tag)
}

export function trustedReleaseMode(
  env: Pick<Env, "branch" | "tag" | "pullRequest">,
  options: {
    branches?: readonly string[]
    tagPattern?: RegExp
  } = {},
): TrustedReleaseMode {
  if (isTrustedTag(env, options.tagPattern)) return "release"
  if (isTrustedBranch(env, options.branches)) return "dev"
  return null
}

/**
 * The in-process boundary for access to CI credentials and privileged actions.
 * OpenBao's roles for Buildkite jobs (deploy/openbao.sh) are the
 * authoritative outer boundary.
 */
export function isTrustedReleaseContext(env: TrustEnv): boolean {
  if (env.repoHost !== "github.com" || !env.repoPath.includes("/")) {
    return false
  }

  const [owner, ...nameParts] = env.repoPath.toLowerCase().split("/")
  const repoName = nameParts.at(-1)
  if (!repoName || !isTrustedRepository(owner, repoName)) return false

  return isTrustedTag(env) || isTrustedBranch(env, releaseBranches(repoName))
}

function releaseBranches(repoName: string): string[] {
  return repoName === "kbdgen" || repoName === "kbdi"
    ? ["main", "v4"]
    : ["main"]
}

/**
 * Why a build that `isTrustedReleaseContext` refuses is not trusted, in words
 * for the build's own page. `misconfigured` is true when no build of the
 * repository can be trusted, which is a missing registration rather than an
 * expected refusal.
 */
export function untrustedReason(
  env: TrustEnv,
): { reason: string; misconfigured: boolean } {
  if (env.repoHost !== "github.com" || !env.repoPath.includes("/")) {
    return {
      reason:
        `it builds ${env.repoHost}/${env.repoPath}, not a GitHub repository`,
      misconfigured: true,
    }
  }
  const [owner, ...nameParts] = env.repoPath.toLowerCase().split("/")
  const repoName = nameParts.at(-1) ?? ""
  if (!isTrustedRepository(owner, repoName)) {
    return {
      reason:
        `${owner}/${repoName} is not one of the repositories divvun-actions trusts`,
      misconfigured: true,
    }
  }
  if (isPullRequest(env)) {
    return { reason: "it builds a pull request", misconfigured: false }
  }
  if (env.tag) {
    return {
      reason: `its tag \`${env.tag}\` is not a release tag`,
      misconfigured: false,
    }
  }
  const branches = releaseBranches(repoName).map((b) => `\`${b}\``)
  return {
    reason: `it builds the branch \`${env.branch ?? ""}\`, not ${
      branches.join(" or ")
    }`,
    misconfigured: false,
  }
}

export function requireTrustedReleaseContext(
  env: TrustEnv,
  purpose: string,
): void {
  if (!isTrustedReleaseContext(env)) {
    throw new Error(
      `Refusing to ${purpose}: this is not a trusted repository, protected branch, or release-tag build`,
    )
  }
}
