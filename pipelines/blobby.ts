import * as path from "@std/path"
import * as builder from "~/builder.ts"
import {
  BuildkitePipeline,
  CommandStep,
  GroupStep,
} from "~/builder/pipeline.ts"
import * as targetModule from "~/target.ts"
import { downloadBinaryCmd } from "~/util/artifact_download.ts"
import { GitHub } from "~/util/github.ts"
import { pinArgoKustomizeImageDigest } from "~/util/k8s-config.ts"
import logger from "~/util/log.ts"
import { Tar, Zip } from "~/util/shared.ts"
import { makeTempDir } from "~/util/temp.ts"
import { pushedDigest } from "./pahkat-server.ts"

const IMAGE = "ghcr.io/divvun/blobby"
const APPLICATION_PATH = "apps/services/blobby-app.yaml"
const TAG_METADATA = "blobby-tag"
const DIGEST_METADATA = "blobby-digest"

const CLI = "blobby"
const CLI_TARGETS = {
  macos: ["x86_64-apple-darwin", "aarch64-apple-darwin"],
  linux: ["x86_64-unknown-linux-musl", "aarch64-unknown-linux-musl"],
  windows: ["x86_64-pc-windows-msvc", "aarch64-pc-windows-msvc"],
} as const
type Platform = keyof typeof CLI_TARGETS

const ALL_CLI_TARGETS: string[] = Object.values(CLI_TARGETS).flat()

/**
 * divvun/blobby: the `blobby` command for Linux, macOS and Windows on every
 * build, signed and published as a GitHub release on a tag v<version>; and
 * on push to main the server's image, `ghcr.io/divvun/blobby:sha-<commit>`,
 * pinned by digest in its Argo CD Application in k8s-config, as for
 * divvun-statsd. Its Kustomize manifests live in blobby's `deploy/`. Its
 * tests run in its own GitHub Actions workflow.
 */
export function pipelineBlobby(): BuildkitePipeline {
  const isRelease = builder.env.tag?.match(/^v/) != null
  const steps: BuildkitePipeline["steps"] = []
  const cliKeys: string[] = []

  for (const [platform, archs] of Object.entries(CLI_TARGETS)) {
    for (const arch of archs) {
      const group = cliBuildGroup(platform as Platform, arch, isRelease)
      cliKeys.push(...group.keys)
      steps.push(group.step)
    }
  }

  if (isRelease) {
    steps.push(command({
      label: "Publish",
      command: "divvun-actions run blobby-publish",
      agents: { queue: "linux" },
      depends_on: cliKeys,
    }))
  }

  steps.push(
    command({
      key: "build-push",
      label: "Build & Push the server",
      command: "divvun-actions run blobby-deploy",
      agents: { queue: "linux" },
      branches: "main",
    }),
    command({
      key: "bump-manifest",
      label: "Bump k8s app manifest",
      command: "divvun-actions run blobby-bump-manifest",
      agents: { queue: "linux" },
      branches: "main",
      depends_on: "build-push",
    }),
  )

  return { steps }
}

/** The build of one target and, on a release, its signing: the keys of the
 * steps whose output the release takes, and the group holding them. */
function cliBuildGroup(
  platform: Platform,
  arch: string,
  isRelease: boolean,
): { keys: string[]; step: GroupStep } {
  const buildKey = `build-${platform}-${arch}`
  const steps = [cliBuildStep(platform, arch, buildKey)]
  let releasedKey = buildKey
  if (isRelease && platform !== "linux") {
    releasedKey = `sign-${platform}-${arch}`
    steps.push(cliSignStep(platform, arch, buildKey, releasedKey))
  }
  return {
    keys: [releasedKey],
    step: { group: `${CLI} ${platform} ${arch}`, steps },
  }
}

function cliBinary(arch: string): string {
  const ext = arch.includes("windows") ? ".exe" : ""
  return `target/${arch}/release/${CLI}${ext}`
}

function cliBuildStep(
  platform: Platform,
  arch: string,
  key: string,
): CommandStep {
  const build =
    `cargo build --locked --release --target ${arch} -p blobby-cli --bin ${CLI}`
  const upload = `buildkite-agent artifact upload ${cliBinary(arch)}`
  switch (platform) {
    case "windows":
      return command({
        key,
        label: "Build",
        agents: { queue: "windows" },
        command: [
          `msvc-env ${msvcEnvCmd(arch)} | Invoke-Expression; ${build}`,
          upload,
        ],
        plugins: [cachePlugin(arch)],
      })
    case "macos":
      return command({
        key,
        label: "Build",
        agents: { queue: "macos" },
        command: [`rustup target add ${arch}`, build, upload],
      })
    case "linux":
      return command({
        key,
        label: "Build",
        agents: { queue: "alpine" },
        command: [`rustup target add ${arch}`, build, upload],
        plugins: [cachePlugin(arch)],
        ...muslCrossEnv(arch),
      })
  }
}

function cliSignStep(
  platform: "windows" | "macos",
  arch: string,
  buildKey: string,
  key: string,
): CommandStep {
  const binary = cliBinary(arch)
  const signed = `signed/${binary}`
  const sign = platform === "windows"
    ? `divvun-actions sign ${binary}`
    : `divvun-actions run macos-sign ${binary}`
  return command({
    key,
    label: "Sign",
    agents: { queue: "linux" },
    command: [
      "echo '--- Downloading unsigned binary'",
      downloadBinaryCmd(binary),
      "echo '--- Signing'",
      sign,
      "echo '--- Uploading signed binary'",
      `mkdir -p ${path.dirname(signed)}`,
      `mv ${binary} ${signed}`,
      `buildkite-agent artifact upload ${signed}`,
    ],
    depends_on: buildKey,
  })
}

/** Archive each target's binary, the macOS and Windows ones as signed, and
 * publish them as the tag's GitHub release. */
export async function runBlobbyPublish() {
  const tag = builder.env.tag
  if (!tag) {
    throw new Error("No tag found, cannot publish")
  }
  if (!builder.env.repo) {
    throw new Error("No repo found, cannot publish")
  }

  using downloads = await makeTempDir()
  using archives = await makeTempDir({ prefix: `${CLI}-` })

  await builder.downloadArtifacts(
    `signed/target/*-apple-darwin/release/${CLI}`,
    downloads.path,
  )
  await builder.downloadArtifacts(
    `target/*-linux-*/release/${CLI}`,
    downloads.path,
  )
  await builder.downloadArtifacts(
    `signed/target/*-pc-windows-msvc/release/${CLI}.exe`,
    downloads.path,
  )

  const artifacts = await Promise.all(
    ALL_CLI_TARGETS.map((target) =>
      archiveTarget(target, downloads.path, archives.path, tag)
    ),
  )

  const gh = new GitHub(builder.env.repo)
  await gh.createRelease(tag, artifacts, { latest: true })
}

async function archiveTarget(
  target: string,
  downloads: string,
  archives: string,
  tag: string,
): Promise<string> {
  const isWindows = target.includes("windows")
  const signed = isWindows || target.includes("apple-darwin")
  const binary = cliBinary(target)
  const input = path.join(downloads, ...(signed ? ["signed"] : []), binary)

  const name = `${CLI}-${target}-${tag}`
  const out = path.join(archives, `${name}.${isWindows ? "zip" : "tgz"}`)
  if (!isWindows) {
    await Deno.chmod(input, 0o755)
  }

  const staging = path.join(archives, name)
  await Deno.mkdir(staging)
  await Deno.copyFile(input, path.join(staging, path.basename(binary)))

  if (isWindows) {
    await Zip.create([staging], out)
  } else {
    await Tar.createFlatTgz([staging], out)
  }
  return out
}

export async function runBlobbyDeploy() {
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

export async function runBlobbyBumpManifest() {
  const tag = (await builder.metadata(TAG_METADATA)).trim()
  if (tag.length === 0) {
    throw new Error(`Buildkite metadata ${TAG_METADATA} was empty`)
  }
  const digest = (await builder.metadata(DIGEST_METADATA)).trim()

  await pinArgoKustomizeImageDigest({
    imageName: IMAGE,
    digest,
    applicationPath: APPLICATION_PATH,
    commitMessage: `Update blobby image to ${tag}, digest ${digest}`,
  })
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

function msvcEnvCmd(arch: string): string {
  return arch.startsWith("aarch64") ? "arm64" : "x64"
}

function cachePlugin(keyExtra: string) {
  return {
    "cache#v1.7.0": {
      manifest: "Cargo.lock",
      path: "target",
      restore: "file",
      save: "file",
      "key-extra": keyExtra,
    },
  }
}

/** clang and lld from the alpine agents, as for gut: aarch64 links against
 * the agents' aarch64 musl sysroot. */
function muslCrossEnv(
  target: string,
): { env: Record<string, string> } | Record<string, never> {
  if (target === "aarch64-unknown-linux-musl") {
    const sysroot = "/opt/sysroot-aarch64"
    const rustflags = [
      `-C relocation-model=pie`,
      `-C link-arg=--target=aarch64-linux-musl`,
      `-C link-arg=--sysroot=${sysroot}`,
      `-C link-arg=-fuse-ld=lld`,
      `-C link-arg=--rtlib=compiler-rt`,
      `-C link-arg=--unwindlib=libunwind`,
    ].join(" ")
    return {
      env: {
        CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER: "clang",
        CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_RUSTFLAGS: rustflags,
        CC_aarch64_unknown_linux_musl: "clang",
        CFLAGS_aarch64_unknown_linux_musl:
          `--target=aarch64-linux-musl --sysroot=${sysroot}`,
      },
    }
  }
  if (target === "x86_64-unknown-linux-musl") {
    const rustflags = [
      `-C relocation-model=pie`,
      `-C link-arg=-fuse-ld=lld`,
      `-C link-arg=--rtlib=compiler-rt`,
      `-C link-arg=--unwindlib=libunwind`,
    ].join(" ")
    return {
      env: {
        CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_LINKER: "clang",
        CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_RUSTFLAGS: rustflags,
        CC_x86_64_unknown_linux_musl: "clang",
      },
    }
  }
  return {}
}
