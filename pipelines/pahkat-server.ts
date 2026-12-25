import * as builder from "~/builder.ts"
import { BuildkitePipeline, CommandStep } from "~/builder/pipeline.ts"
import * as targetModule from "~/target.ts"
import { pinArgoKustomizeImageDigest } from "~/util/k8s-config.ts"
import logger from "~/util/log.ts"
import { pahkatCliSteps } from "./pahkat-cli.ts"
import { pahkatMobileSteps } from "./pahkat-mobile.ts"

/** An image built from pahkat-next and pinned in its own Application. */
export type PahkatImage = {
  /** The ghcr image name, also the cli command prefix (`<name>-deploy`,
   * `<name>-bump-manifest`) and the Buildkite metadata prefix. */
  name: string
  containerfile: string
  /** The build argument that takes the commit, where the build has one. */
  commitArg?: string
  /** Path within k8s-config to the Application that pins the image. */
  applicationPath: string
}

export const PAHKAT_SERVER: PahkatImage = {
  name: "pahkat-server",
  containerfile: "Containerfile",
  // The server answers its commit at /version, which the CLI's publish
  // waits for.
  commitArg: "PAHKAT_COMMIT",
  applicationPath: "apps/services/pahkat-server-app.yaml",
}

/** The controller that restarts the proofing workers for a new release. */
export const PAHKAT_K8S: PahkatImage = {
  name: "pahkat-k8s",
  containerfile: "Containerfile.k8s",
  applicationPath: "apps/services/pahkat-k8s-app.yaml",
}

/** The step that pins the server's new image, which deploys it. */
const BUMP_KEY = "bump-manifest"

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
 * CD for the Pahkat server and pahkat-k8s, from divvun/pahkat-next. On push
 * to main: build each one's Containerfile, push
 * `ghcr.io/divvun/<name>:sha-<commit>`, and pin the digest that push reports
 * in its Argo CD Application in k8s-config. The Kustomize manifests live in
 * pahkat-next itself, so the pin is the Application's
 * `spec.source.kustomize.images` rather than a kustomization.yaml in
 * k8s-config. The cluster never deploys by tag, which anyone who can push to
 * the package could point elsewhere.
 *
 * pahkat-k8s is pinned after the server, whose API it uses and so should not
 * be newer than. That order also keeps the two pins from racing to push to
 * k8s-config.
 */
export function pipelinePahkatServer(): BuildkitePipeline {
  return {
    steps: [
      command({
        key: "build-push",
        label: "Build & Push",
        command: "divvun-actions run pahkat-server-deploy",
        agents: { queue: "linux" },
        branches: "main",
      }),
      command({
        key: BUMP_KEY,
        label: "Bump k8s app manifest",
        command: "divvun-actions run pahkat-server-bump-manifest",
        agents: { queue: "linux" },
        branches: "main",
        depends_on: "build-push",
      }),
      command({
        key: "build-push-k8s",
        label: "Build & Push pahkat-k8s",
        command: "divvun-actions run pahkat-k8s-deploy",
        agents: { queue: "linux" },
        branches: "main",
      }),
      command({
        label: "Bump pahkat-k8s app manifest",
        command: "divvun-actions run pahkat-k8s-bump-manifest",
        agents: { queue: "linux" },
        branches: "main",
        depends_on: ["build-push-k8s", BUMP_KEY],
      }),
      ...pahkatCliSteps(command, BUMP_KEY),
      ...pahkatMobileSteps(command),
    ],
  }
}

/**
 * The digest `docker push` reports for `tag` on its line
 * `<tag>: digest: sha256:<hex> size: <bytes>`: that of the manifest, or
 * manifest list, the push stored under the tag.
 */
export function pushedDigest(pushOutput: string, tag: string): string {
  const digests = new Set(
    pushOutput.split("\n").flatMap((line) => {
      const match = line.trim().match(
        /^(\S+): digest: (sha256:[0-9a-f]{64}) size: \d+$/,
      )
      return match && match[1] === tag ? [match[2]] : []
    }),
  )
  if (digests.size !== 1) {
    throw new Error(
      `docker push reported ${digests.size} digests for ${tag}, not one`,
    )
  }
  return [...digests][0]
}

/**
 * Push `image`, a full name with its tag, and return the digest it got.
 * ghcr.io answers the first push of a name it does not know with "denied",
 * though that push creates it, so a denied one is tried once more.
 */
export async function pushImage(image: string): Promise<string> {
  let push = await builder.output("docker", ["push", image])
  if (!push.status.success && /\bdenied\b/.test(push.stderr)) {
    logger.warning(`The registry denied ${image}, trying once more`)
    push = await builder.output("docker", ["push", image])
  }
  logger.info(push.stdout)
  if (!push.status.success) {
    throw new Error(
      `docker push exited with code ${push.status.code}: ${push.stderr}`,
    )
  }
  const tag = image.slice(image.lastIndexOf(":") + 1)
  return pushedDigest(`${push.stdout}\n${push.stderr}`, tag)
}

function imageName(image: PahkatImage): string {
  return `ghcr.io/divvun/${image.name}`
}

export async function runPahkatImageDeploy(image: PahkatImage) {
  const commit = builder.env.commit
  if (!commit) {
    throw new Error("BUILDKITE_COMMIT is not set")
  }
  const tag = `sha-${commit}`
  const tagged = `${imageName(image)}:${tag}`

  // docker does not look for a Containerfile by itself, and these need
  // BuildKit for their cache mounts and TARGETARCH.
  await builder.exec("docker", [
    "build",
    "-f",
    image.containerfile,
    ...(image.commitArg ? ["--build-arg", `${image.commitArg}=${commit}`] : []),
    "-t",
    tagged,
    ".",
  ], { env: { DOCKER_BUILDKIT: "1" } })

  let digest = ""
  await builder.group("Pushing image", async () => {
    digest = await pushImage(tagged)
  })

  await builder.setMetadata(`${image.name}-tag`, tag)
  await builder.setMetadata(`${image.name}-digest`, digest)
}

export async function runPahkatImageBumpManifest(image: PahkatImage) {
  const tag = (await builder.metadata(`${image.name}-tag`)).trim()
  if (tag.length === 0) {
    throw new Error(`Buildkite metadata ${image.name}-tag was empty`)
  }
  const digest = (await builder.metadata(`${image.name}-digest`)).trim()

  await pinArgoKustomizeImageDigest({
    imageName: imageName(image),
    digest,
    applicationPath: image.applicationPath,
    commitMessage: `Update ${image.name} image to ${tag}, digest ${digest}`,
  })
}
