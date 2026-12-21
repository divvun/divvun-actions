import * as toml from "@std/toml"
import * as builder from "~/builder.ts"
import { BuildkitePipeline, CommandStep } from "~/builder/pipeline.ts"
import * as targetModule from "~/target.ts"
import { bumpChartImageTag, pinChartImageDigest } from "~/util/k8s-config.ts"
import { pushImage } from "./pahkat-server.ts"

/** CD for a divvun worker. On push to main: build the repo's Dockerfile, push
 * `ghcr.io/divvun/<name>:sha-<commit>`, and pin that image in the worker's
 * chart values.yaml in k8s-config.
 *
 * There are no per-channel worker images: every language channel
 * (unstable/beta/prod) runs the same worker binary and differs only in its data
 * pack. So one pin, bumped on every merge to main. No release tags, no mutable
 * `:latest`. */
export type WorkerCd = {
  /** Repo/crate/binary name, e.g. "divvun-worker-grammar". Doubles as the cli
   * command prefix (`<name>-deploy`, `<name>-bump-manifest`), the ghcr image
   * name, and the Buildkite metadata prefix. */
  name: string
  /** Path within k8s-config to the chart values.yaml that pins the image. */
  chartValuesPath: string
  /** What the chart deploys the image by: its `sha-<commit>` tag, or the
   * digest the push of that tag reported. */
  pinBy: "tag" | "digest"
}

export const DIVVUN_WORKER_GRAMMAR: WorkerCd = {
  name: "divvun-worker-grammar",
  chartValuesPath: "charts/grammar-language/values.yaml",
  pinBy: "tag",
}

/** The merged grammar and speller worker, on the repository that was
 * divvun-worker-grammar. */
export const DIVVUN_WORKER_PROOFING: WorkerCd = {
  name: "divvun-worker-proofing",
  chartValuesPath: "charts/proofing-language/values.yaml",
  pinBy: "digest",
}

export const DIVVUN_WORKER_SPELLER: WorkerCd = {
  name: "divvun-worker-speller",
  chartValuesPath: "charts/speller-language/values.yaml",
  pinBy: "tag",
}

function image(cd: WorkerCd): string {
  return `ghcr.io/divvun/${cd.name}`
}

function command(input: CommandStep): CommandStep {
  return {
    ...input,
    plugins: [
      ...(input.plugins ?? []),
      `ssh://git@github.com/divvun/divvun-actions.git#${targetModule.gitHash}`,
    ],
  }
}

export function pipelineWorkerCd(cd: WorkerCd): BuildkitePipeline {
  return {
    steps: [
      command({
        key: "build-push",
        label: "Build & Push",
        command: `divvun-actions run ${cd.name}-deploy`,
        agents: { queue: "linux" },
        branches: "main",
      }),
      command({
        label: "Bump k8s chart",
        command: `divvun-actions run ${cd.name}-bump-manifest`,
        agents: { queue: "linux" },
        branches: "main",
        depends_on: "build-push",
      }),
    ],
  }
}

/** Refuse a checkout whose crate is not `cd`'s worker. Its pipeline is chosen
 * by the repository's name, which outlives a rename: GitHub redirects the old
 * name, so a pipeline still on divvun-worker-grammar would check out
 * divvun-worker-proofing and deploy it as every language's grammar worker. */
export function requireWorkerCrate(cd: WorkerCd, cargoToml: string) {
  const crate = (toml.parse(cargoToml) as { package?: { name?: string } })
    .package?.name
  if (crate !== cd.name) {
    throw new Error(
      `Refusing to build ${
        image(cd)
      }: this checkout's crate is ${crate}, not ${cd.name}`,
    )
  }
}

export async function runWorkerCdDeploy(cd: WorkerCd) {
  requireWorkerCrate(cd, await Deno.readTextFile("Cargo.toml"))

  const tag = `sha-${builder.env.commit}`
  const tagged = `${image(cd)}:${tag}`

  await builder.exec("docker", ["build", "-t", tagged, "."])

  let digest = ""
  await builder.group("Pushing image", async () => {
    if (cd.pinBy === "digest") digest = await pushImage(tagged)
    else await builder.exec("docker", ["push", tagged])
  })

  await builder.setMetadata(`${cd.name}-tag`, tag)
  if (cd.pinBy === "digest") {
    await builder.setMetadata(`${cd.name}-digest`, digest)
  }
}

export async function runWorkerCdBumpManifest(cd: WorkerCd) {
  const tag = (await builder.metadata(`${cd.name}-tag`)).trim()
  if (tag.length === 0) {
    throw new Error(`Buildkite metadata ${cd.name}-tag was empty`)
  }
  const chart = {
    imageName: image(cd),
    valuesPath: cd.chartValuesPath,
    imageKey: "workerImage",
  }

  if (cd.pinBy === "digest") {
    const digest = (await builder.metadata(`${cd.name}-digest`)).trim()
    await pinChartImageDigest({
      ...chart,
      digest,
      commitMessage: `Update ${cd.name} image to ${tag}, digest ${digest}`,
    })
    return
  }
  await bumpChartImageTag({
    ...chart,
    tag,
    commitMessage: `Update ${cd.name} image to ${tag}`,
  })
}
