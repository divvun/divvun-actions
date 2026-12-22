// The image steps of the workers and of pahkat-next, run against a stand-in
// docker and buildkite-agent and a local k8s-config repository.
import { deepEqual, equal, ok, rejects, throws } from "node:assert/strict"
import * as path from "@std/path"
import YAML from "yaml"
import type { Step } from "~/builder/pipeline.ts"
import { makeTempDir } from "~/util/temp.ts"

const COMMIT = "9325eeee505eefeb7bf74650388070a828b78a79"
const TAG = `sha-${COMMIT}`
const DIGEST =
  "sha256:0d3f479537f0d8d369e8ac6ad9207679931838d308544dee26a4455156bbac33"
const OLD_DIGEST = `sha256:${"0".repeat(64)}`

Deno.env.set("BUILDKITE", "true")
Deno.env.set(
  "BUILDKITE_REPO",
  "git@github.com:divvun/divvun-worker-proofing.git",
)
Deno.env.set("BUILDKITE_COMMIT", COMMIT)
Deno.env.delete("BUILDKITE_PLUGINS")

const builder = await import("~/builder.ts")
const { createCiPipeline } = await import("~/cli.ts")
const {
  DIVVUN_WORKER_GRAMMAR,
  DIVVUN_WORKER_PROOFING,
  DIVVUN_WORKER_SPELLER,
  runWorkerCdBumpManifest,
  runWorkerCdDeploy,
} = await import("~/pipelines/worker-cd.ts")
const {
  PAHKAT_K8S,
  PAHKAT_SERVER,
  runPahkatImageBumpManifest,
  runPahkatImageDeploy,
} = await import("~/pipelines/pahkat-server.ts")
const { pinChartImage } = await import("~/util/k8s-config.ts")

const cargoToml = (name: string) =>
  `[package]\nname = "${name}"\nversion = "0.3.0"\n`

const tagValues = (name: string, tag: string) =>
  `# Worker image configuration
workerImage:
  repository: ghcr.io/divvun/${name}
  tag: ${tag}
  pullPolicy: Always

service:
  port: 80
`

const digestValues = (digest: string) =>
  `# Worker image configuration
workerImage:
  repository: ghcr.io/divvun/divvun-worker-proofing
  digest: ${digest}
  pullPolicy: IfNotPresent

service:
  port: 80
`

const application = (name: string, digest: string) =>
  `apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: ${name}
spec:
  source:
    path: deploy/${name}
    kustomize:
      images:
        - ghcr.io/divvun/${name}@${digest}
`

const DOCKER = `#!/bin/sh
echo "$*" >> "$IMAGE_CD_TEST/docker.log"
if [ "$1" = push ]; then
  if [ -e "$IMAGE_CD_TEST/deny" ]; then
    rm "$IMAGE_CD_TEST/deny"
    echo "error from registry: denied" >&2
    exit 1
  fi
  echo "The push refers to repository [\${2%:*}]"
  echo "\${2##*:}: digest: ${DIGEST} size: 856"
fi
`

const BUILDKITE_AGENT = `#!/bin/sh
case "$1 $2" in
  "meta-data set") printf %s "$4" > "$IMAGE_CD_TEST/meta-$3" ;;
  "meta-data get") cat "$IMAGE_CD_TEST/meta-$3" ;;
  *) exit 1 ;;
esac
`

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { success, stdout, stderr } = await new Deno.Command("git", {
    args,
    cwd,
  }).output()
  const decoder = new TextDecoder()
  if (!success) throw new Error(decoder.decode(stderr))
  return decoder.decode(stdout)
}

type Job = {
  docker: () => string[]
  metadata: () => string[]
  /** k8s-config's `file` at its main. */
  pinned: (file: string) => Promise<string>
  /** The subjects of the commits pushed to k8s-config, newest first. */
  pushed: () => Promise<string[]>
}

/**
 * Run `body` in a checkout holding `checkout`, where k8s-config holds
 * `config`. git may use local files only, so nothing here can reach GitHub.
 */
async function inJob(
  checkout: Record<string, string>,
  config: Record<string, string>,
  body: (job: Job) => Promise<void>,
) {
  await using dir = await makeTempDir({ prefix: "image-cd-test-" })
  const at = (...parts: string[]) => path.join(dir.path, ...parts)
  const write = async (root: string, files: Record<string, string>) => {
    for (const [name, content] of Object.entries(files)) {
      await Deno.mkdir(path.dirname(at(root, name)), { recursive: true })
      await Deno.writeTextFile(at(root, name), content)
    }
  }
  const lines = (text: string) => text.split("\n").filter((line) => line !== "")

  const env: Record<string, string> = {
    IMAGE_CD_TEST: dir.path,
    PATH: `${at("bin")}:${Deno.env.get("PATH")}`,
    GIT_ALLOW_PROTOCOL: "file",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `url.file://${at("k8s-config.git")}.insteadOf`,
    GIT_CONFIG_VALUE_0: "git@github.com:divvun/k8s-config.git",
  }
  const cwd = Deno.cwd()
  const before = Object.keys(env).map((key) =>
    [key, Deno.env.get(key)] as const
  )
  try {
    for (const [key, value] of Object.entries(env)) Deno.env.set(key, value)

    await write("bin", { docker: DOCKER, "buildkite-agent": BUILDKITE_AGENT })
    await Deno.chmod(at("bin", "docker"), 0o755)
    await Deno.chmod(at("bin", "buildkite-agent"), 0o755)
    await Deno.writeTextFile(at("docker.log"), "")

    await write("seed", config)
    await git(at("seed"), "init", "--quiet", "--initial-branch=main")
    await git(at("seed"), "add", ".")
    await git(
      at("seed"),
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "--quiet",
      "--message=seed",
    )
    await git(dir.path, "clone", "--quiet", "--bare", "seed", "k8s-config.git")

    await Deno.mkdir(at("checkout"))
    await write("checkout", checkout)
    Deno.chdir(at("checkout"))
    await body({
      docker: () => lines(Deno.readTextFileSync(at("docker.log"))),
      metadata: () =>
        [...Deno.readDirSync(dir.path)].map((entry) => entry.name)
          .filter((name) => name.startsWith("meta-")).sort(),
      pinned: (file) => git(at("k8s-config.git"), "show", `main:${file}`),
      pushed: async () =>
        lines(await git(at("k8s-config.git"), "log", "--format=%s", "main"))
          .slice(0, -1),
    })
  } finally {
    Deno.chdir(cwd)
    for (const [key, value] of before) {
      if (value == null) Deno.env.delete(key)
      else Deno.env.set(key, value)
    }
  }
}

Deno.test("the proofing worker's image is pinned by the digest its push reported", async () => {
  const { chartValuesPath } = DIVVUN_WORKER_PROOFING
  await inJob(
    { "Cargo.toml": cargoToml("divvun-worker-proofing") },
    { [chartValuesPath]: digestValues(OLD_DIGEST) },
    async (job) => {
      await runWorkerCdDeploy(DIVVUN_WORKER_PROOFING)
      await runWorkerCdBumpManifest(DIVVUN_WORKER_PROOFING)

      const image = `ghcr.io/divvun/divvun-worker-proofing:${TAG}`
      deepEqual(job.docker(), [`build -t ${image} .`, `push ${image}`])
      equal(await job.pinned(chartValuesPath), digestValues(DIGEST))
      deepEqual(await job.pushed(), [
        `Update divvun-worker-proofing image to ${TAG}, digest ${DIGEST}`,
      ])
    },
  )
})

Deno.test("a new image name, denied once, and a push that lost a race are tried again", async () => {
  const { chartValuesPath } = DIVVUN_WORKER_PROOFING
  await inJob(
    { "Cargo.toml": cargoToml("divvun-worker-proofing") },
    { [chartValuesPath]: digestValues(OLD_DIGEST) },
    async (job) => {
      const root = Deno.env.get("IMAGE_CD_TEST")!
      await Deno.writeTextFile(path.join(root, "deny"), "")
      await runWorkerCdDeploy(DIVVUN_WORKER_PROOFING)
      const image = `ghcr.io/divvun/divvun-worker-proofing:${TAG}`
      deepEqual(job.docker(), [
        `build -t ${image} .`,
        `push ${image}`,
        `push ${image}`,
      ])

      // git refuses a push whose hook fails, as it does one that is behind.
      const hook = path.join(root, "k8s-config.git", "hooks", "pre-receive")
      await Deno.writeTextFile(hook, '#!/bin/sh\nrm "$0"\nexit 1\n')
      await Deno.chmod(hook, 0o755)
      await runWorkerCdBumpManifest(DIVVUN_WORKER_PROOFING)
      equal(await job.pinned(chartValuesPath), digestValues(DIGEST))
      equal((await job.pushed()).length, 1)
    },
  )
})

Deno.test("the grammar and speller workers' images stay pinned by tag", async () => {
  for (const worker of [DIVVUN_WORKER_GRAMMAR, DIVVUN_WORKER_SPELLER]) {
    await inJob(
      { "Cargo.toml": cargoToml(worker.name) },
      { [worker.chartValuesPath]: tagValues(worker.name, "sha-0") },
      async (job) => {
        await runWorkerCdDeploy(worker)
        await runWorkerCdBumpManifest(worker)

        const image = `ghcr.io/divvun/${worker.name}:${TAG}`
        deepEqual(job.docker(), [`build -t ${image} .`, `push ${image}`])
        deepEqual(job.metadata(), [`meta-${worker.name}-tag`])
        equal(
          await job.pinned(worker.chartValuesPath),
          tagValues(worker.name, TAG),
        )
        deepEqual(await job.pushed(), [`Update ${worker.name} image to ${TAG}`])
      },
    )
  }
})

Deno.test("across the rename, neither name's pipeline builds or pins the other's worker", async () => {
  for (
    const [worker, checkedOut] of [
      [DIVVUN_WORKER_GRAMMAR, "divvun-worker-proofing"],
      [DIVVUN_WORKER_PROOFING, "divvun-worker-grammar"],
    ] as const
  ) {
    await inJob(
      { "Cargo.toml": cargoToml(checkedOut) },
      {
        [DIVVUN_WORKER_GRAMMAR.chartValuesPath]: tagValues(
          "divvun-worker-grammar",
          "sha-0",
        ),
        [DIVVUN_WORKER_PROOFING.chartValuesPath]: digestValues(OLD_DIGEST),
      },
      async (job) => {
        await rejects(
          runWorkerCdDeploy(worker),
          new RegExp(
            `Refusing to build ghcr.io/divvun/${worker.name}: this checkout's crate is ${checkedOut}`,
          ),
        )
        await rejects(runWorkerCdBumpManifest(worker), /metadata/)
        deepEqual(job.docker(), [])
        deepEqual(await job.pushed(), [])
      },
    )
  }
})

Deno.test("pahkat-next's images are each built from their own file and pinned by digest", async () => {
  const cases = [
    [
      PAHKAT_SERVER,
      `build -f Containerfile --build-arg PAHKAT_COMMIT=${COMMIT}`,
    ],
    [PAHKAT_K8S, "build -f Containerfile.k8s"],
  ] as const
  const config = Object.fromEntries(
    cases.map(([image]) => [
      image.applicationPath,
      application(image.name, OLD_DIGEST),
    ]),
  )
  for (const [image, build] of cases) {
    await inJob({}, config, async (job) => {
      await runPahkatImageDeploy(image)
      await runPahkatImageBumpManifest(image)

      const tagged = `ghcr.io/divvun/${image.name}:${TAG}`
      deepEqual(job.docker(), [`${build} -t ${tagged} .`, `push ${tagged}`])
      for (const [other] of cases) {
        equal(
          await job.pinned(other.applicationPath),
          application(other.name, other === image ? DIGEST : OLD_DIGEST),
        )
      }
      deepEqual(await job.pushed(), [
        `Update ${image.name} image to ${TAG}, digest ${DIGEST}`,
      ])
    })
  }
})

const pin = (source: string, digest: string) =>
  pinChartImage(source, {
    imageName: "ghcr.io/divvun/divvun-worker-proofing",
    digest,
    valuesPath: DIVVUN_WORKER_PROOFING.chartValuesPath,
    imageKey: "workerImage",
  })

Deno.test("a chart's first digest replaces an empty one", () => {
  equal(
    YAML.parse(pin(digestValues('""'), DIGEST)).workerImage.digest,
    DIGEST,
  )
})

Deno.test("a chart is never pinned to anything but a sha256 digest", () => {
  for (const digest of [TAG, "", "latest", `${TAG}@${DIGEST}`, `${DIGEST}\n`]) {
    throws(() => pin(digestValues(OLD_DIGEST), digest), /not a sha256 digest/)
  }
})

Deno.test("a chart that deploys by tag, or another image, is not pinned", () => {
  throws(
    () => pin(tagValues("divvun-worker-proofing", "sha-0"), DIGEST),
    /a digest and no tag/,
  )
  throws(
    () =>
      pin(
        digestValues(OLD_DIGEST).replace("  digest", "  tag: sha-0\n  digest"),
        DIGEST,
      ),
    /a digest and no tag/,
  )
  throws(
    () => pin(digestValues(OLD_DIGEST).replace("proofing", "grammar"), DIGEST),
    /Expected workerImage.repository/,
  )
  throws(() => pin("service:\n  port: 80\n", DIGEST), /No workerImage map/)
})

async function runCommands(
  repoName: string,
  branch: string,
): Promise<string[]> {
  builder.env.repoName = repoName
  builder.env.repoPath = `divvun/${repoName}`
  builder.env.branch = branch
  builder.env.tag = undefined
  builder.env.pullRequest = "false"
  const commands = (steps: Step[]): string[] =>
    steps.flatMap((step) =>
      "group" in step
        ? commands(step.steps)
        : "command" in step && step.command != null
        ? [step.command].flat()
        : []
    )
  return commands((await createCiPipeline()).steps).flatMap((command) =>
    command.startsWith("divvun-actions run ")
      ? [command.slice("divvun-actions run ".length)]
      : []
  )
}

Deno.test("the worker deploys from its repository's main alone, and not under its old name", async () => {
  const name = "divvun-worker-proofing"
  deepEqual(await runCommands(name, "main"), [
    `${name}-deploy`,
    `${name}-bump-manifest`,
  ])
  deepEqual(await runCommands(name, "proofing"), [])
  deepEqual(await runCommands("divvun-worker-grammar", "main"), [])
})

Deno.test("pahkat-k8s deploys from pahkat-next's main alone, after the server", async () => {
  const main = await runCommands("pahkat-next", "main")
  ok(main.includes("pahkat-k8s-deploy"))
  ok(main.includes("pahkat-k8s-bump-manifest"))
  deepEqual(
    (await runCommands("pahkat-next", "feature"))
      .filter((command) => /deploy|bump-manifest/.test(command)),
    [],
  )

  builder.env.branch = "main"
  const { steps } = await createCiPipeline()
  const byCommand = (command: string) =>
    steps.find((step) =>
      "command" in step && step.command === `divvun-actions run ${command}`
    ) as { key?: string; depends_on?: string[] }
  deepEqual(byCommand("pahkat-k8s-bump-manifest").depends_on, [
    byCommand("pahkat-k8s-deploy").key,
    byCommand("pahkat-server-bump-manifest").key,
  ])
})
