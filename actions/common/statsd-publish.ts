import * as builder from "~/builder.ts"
import logger from "~/util/log.ts"
import { buildLogUrl } from "~/actions/common/docs-data.ts"
import {
  describeReceipt,
  type Kind,
  postBuild,
  STATSD_URL_VARIABLE,
} from "~/actions/common/statsd.ts"

/** This checkout's configure.ac, or `null` if it has none. */
export async function readConfigureAc(): Promise<string | null> {
  try {
    return await Deno.readTextFile("configure.ac")
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return null
    throw e
  }
}

/**
 * Publish this build's results to divvun-statsd (`actions/common/statsd.ts`)
 * when `DIVVUN_STATSD_URL` names it. `collect` returns the expected kinds and
 * the files their parts are read from. Nothing reads from the service yet,
 * so a failure here only warns.
 */
export async function publishToStatsd(
  collect: () => Promise<
    { kinds: Record<string, Kind>; files: Map<string, string> }
  >,
): Promise<void> {
  const url = Deno.env.get(STATSD_URL_VARIABLE)
  if (!url) {
    logger.info(
      `${STATSD_URL_VARIABLE} is not set; not publishing to divvun-statsd`,
    )
    return
  }
  await builder.group("Publishing to divvun-statsd", async () => {
    try {
      const { kinds, files } = await collect()
      const token = await builder.output("buildkite-agent", [
        "oidc",
        "request-token",
        "--audience",
        url,
        "--lifetime",
        "300",
      ])
      if (!token.status.success) {
        throw new Error(`no Buildkite OIDC token: ${token.stderr}`)
      }
      await builder.redactSecret(token.stdout.trim())
      const receipt = await postBuild(
        url,
        builder.env.repoPath,
        token.stdout.trim(),
        {
          generated_at: new Date().toISOString(),
          build_url: buildLogUrl(),
          results: kinds,
        },
        files,
      )
      const { info, warnings } = describeReceipt(receipt)
      for (const line of info) logger.info(line)
      for (const line of warnings) logger.warning(line)
    } catch (e) {
      logger.warning(`Not published to divvun-statsd: ${e}`)
    }
  })
}
