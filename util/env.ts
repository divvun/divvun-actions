import { memoize } from "@std/cache"

/**
 * The time the build's pipeline was uploaded, which runCi gives every step
 * of the build, so that every dev version they stamp is the same.
 */
export const BUILD_TIMESTAMP = "DIVVUN_BUILD_TIMESTAMP"

/** The agent's tags, keyed in lower case as they are written, such as `queue`. */
function metadata(prefix: string): Record<string, string> {
  const start = `${prefix}_AGENT_META_DATA_`
  const tags: Record<string, string> = {}
  for (const [key, value] of Object.entries(Deno.env.toObject())) {
    if (key.startsWith(start)) {
      tags[key.slice(start.length).toLowerCase()] = value
    }
  }
  return tags
}

function parseBuildkiteUrl(url: string) {
  url = url.replace(/\.git$/, "")
  if (url.startsWith("git@")) {
    return new URL(`ssh://${url.replace(":", "/")}`)
  }
  return new URL(url)
}

function parseConfigFromEnv() {
  const raw = Deno.env.get(`BUILDKITE_PLUGINS`)

  if (raw == null) {
    return null
  }

  const parsed = JSON.parse(raw) as Array<Record<string, { config?: unknown }>>

  for (const plugin of parsed) {
    for (const key in plugin) {
      if (key.startsWith("ssh://git@github.com/divvun/divvun-actions.git")) {
        return plugin[key]?.config as Record<string, unknown> ?? null
      }
    }
  }

  return null
}

export const env = (prefix: string): Env => {
  const repo = Deno.env.get(`${prefix}_REPO`) ?? ""
  const repoUrl = parseBuildkiteUrl(repo)
  const repoProtocol = repoUrl.protocol.replace(/:$/, "")
  const repoHost = repoUrl.host
  const repoPath = repoUrl.pathname.replace(/^\//, "")
  const repoName = repoPath.split("/").pop()!
  const config = parseConfigFromEnv()
  const agentMetaData = metadata(prefix)
  const buildTimestamp = Deno.env.get(BUILD_TIMESTAMP) ??
    new Date().toISOString()

  return {
    jobId: Deno.env.get(`${prefix}_JOB_ID`),
    groupId: Deno.env.get(`${prefix}_GROUP_ID`),
    groupKey: Deno.env.get(`${prefix}_GROUP_KEY`),
    buildId: Deno.env.get(`${prefix}_BUILD_ID`),
    buildNumber: Deno.env.get(`${prefix}_BUILD_NUMBER`),
    agentId: Deno.env.get(`${prefix}_AGENT_ID`),
    agentMetaData,
    buildTimestamp,
    artifactUploadDestination: Deno.env.get(
      `${prefix}_ARTIFACT_UPLOAD_DESTINATION`,
    ),
    branch: Deno.env.get(`${prefix}_BRANCH`),
    tag: Deno.env.get(`${prefix}_TAG`),
    message: Deno.env.get(`${prefix}_MESSAGE`),
    source: Deno.env.get(`${prefix}_SOURCE`),
    commit: Deno.env.get(`${prefix}_COMMIT`),
    pipelineSlug: Deno.env.get(`${prefix}_PIPELINE_SLUG`),
    pipelineName: Deno.env.get(`${prefix}_PIPELINE_NAME`),
    pipelineId: Deno.env.get(`${prefix}_PIPELINE_ID`),
    pipelineProvider: Deno.env.get(`${prefix}_PIPELINE_PROVIDER`),
    organizationSlug: Deno.env.get(`${prefix}_ORGANIZATION_SLUG`),
    triggeredFromBuildPipelineSlug: Deno.env.get(
      `${prefix}_TRIGGERED_FROM_BUILD_PIPELINE_SLUG`,
    ),
    repo,
    repoPath,
    repoHost,
    repoName,
    repoProtocol,
    pullRequest: Deno.env.get(`${prefix}_PULL_REQUEST`),
    pullRequestBaseBranch: Deno.env.get(
      `${prefix}_PULL_REQUEST_BASE_BRANCH`,
    ),
    pullRequestRepo: Deno.env.get(`${prefix}_PULL_REQUEST_REPO`),
    config,
  }
}

export type Env = {
  jobId: string | undefined
  groupId: string | undefined
  groupKey: string | undefined
  buildId: string | undefined
  buildNumber: string | undefined
  buildTimestamp: string
  agentId: string | undefined
  agentMetaData: Record<string, string>
  artifactUploadDestination: string | undefined
  branch: string | undefined
  tag: string | undefined
  message: string | undefined
  /** What started the build: webhook, api, ui, trigger_job or schedule. */
  source: string | undefined
  commit: string | undefined
  pipelineSlug: string | undefined
  pipelineName: string | undefined
  pipelineId: string | undefined
  pipelineProvider: string | undefined
  organizationSlug: string | undefined
  triggeredFromBuildPipelineSlug: string | undefined
  repo: string
  repoName: string
  repoPath: string
  repoHost: string
  repoProtocol: string
  pullRequest: string | undefined
  pullRequestBaseBranch: string | undefined
  pullRequestRepo: string | undefined
  config: Record<string, unknown> | Error | null
}

export const buildkite = memoize(() => env("BUILDKITE"))

/** Whether this process runs in a Buildkite job, the only place builder.ts loads. */
export function isBuildkiteJob(): boolean {
  return Boolean(Deno.env.get("BUILDKITE"))
}
