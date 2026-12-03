import * as builder from "~/builder.ts"
import { BuildkitePipeline, CommandStep } from "~/builder/pipeline.ts"
import * as targetModule from "~/target.ts"
import { pinArgoKustomizeImageDigest } from "~/util/k8s-config.ts"
import logger from "~/util/log.ts"
import { pushedDigest } from "./pahkat-server.ts"

const IMAGE = "ghcr.io/divvun/divvun-statsd"
const APPLICATION_PATH = "apps/services/divvun-statsd-app.yaml"
const TAG_METADATA = "divvun-statsd-tag"
const DIGEST_METADATA = "divvun-statsd-digest"

function command(input: CommandStep): CommandStep {
  return {
    ...input,
    plugins: [
      ...(input.plugins ?? []),
      `ssh://git@github.com/divvun/divvun-actions.git#${targetModule.gitHash}`,
    ],
  }
}

/**
 * CD for divvun-statsd, as for the Pahkat server: on push to main, build the
 * repository's Dockerfile, push `ghcr.io/divvun/divvun-statsd:sha-<commit>`,
 * and pin the digest that push reports in its Argo CD Application in
 * k8s-config. Its Kustomize manifests live in divvun-statsd's `deploy/`.
 */
export function pipelineDivvunStatsd(): BuildkitePipeline {
  return {
    steps: [
      command({
        key: "build-push",
        label: "Build & Push",
        command: "divvun-actions run divvun-statsd-deploy",
        agents: { queue: "linux" },
        branches: "main",
      }),
      command({
        key: "bump-manifest",
        label: "Bump k8s app manifest",
        command: "divvun-actions run divvun-statsd-bump-manifest",
        agents: { queue: "linux" },
        branches: "main",
        depends_on: "build-push",
      }),
    ],
  }
}

export async function runDivvunStatsdDeploy() {
  const commit = builder.env.commit
  if (!commit) {
    throw new Error("BUILDKITE_COMMIT is not set")
  }
  const tag = `sha-${commit}`

  await builder.exec("docker", ["build", "-t", `${IMAGE}:${tag}`, "."], {
    env: { DOCKER_BUILDKIT: "1" },
  })

  let digest = ""
  await builder.group("Pushing image", async () => {
    const push = await builder.output("docker", ["push", `${IMAGE}:${tag}`])
    logger.info(push.stdout)
    if (!push.status.success) {
      throw new Error(
        `docker push exited with code ${push.status.code}: ${push.stderr}`,
      )
    }
    digest = pushedDigest(`${push.stdout}\n${push.stderr}`, tag)
  })

  await builder.setMetadata(TAG_METADATA, tag)
  await builder.setMetadata(DIGEST_METADATA, digest)
}

export async function runDivvunStatsdBumpManifest() {
  const tag = (await builder.metadata(TAG_METADATA)).trim()
  if (tag.length === 0) {
    throw new Error(`Buildkite metadata ${TAG_METADATA} was empty`)
  }
  const digest = (await builder.metadata(DIGEST_METADATA)).trim()

  await pinArgoKustomizeImageDigest({
    imageName: IMAGE,
    digest,
    applicationPath: APPLICATION_PATH,
    commitMessage: `Update divvun-statsd image to ${tag}, digest ${digest}`,
  })
}
