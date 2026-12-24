import * as path from "@std/path"
import * as builder from "~/builder.ts"
import { BuildkitePipeline, CommandStep } from "~/builder/pipeline.ts"
import * as targetModule from "~/target.ts"
import { assetFileName } from "~/util/asset_name.ts"
import { GitHub } from "~/util/github.ts"
import { createSignedChecksums, release } from "~/util/hash.ts"
import { makeTempDir } from "~/util/temp.ts"

const TARGET = "x86_64-unknown-linux-gnu"
const RELEASE_TAG = "dev-latest"

/**
 * The releases of Apertium's that are built, each with the checksum of its
 * <name>-<version>.tar.bz2: change the two together.
 */
export const TOOLS = {
  "lttoolbox": {
    version: "3.8.3",
    sha256: "7953b54bfe5532a32cb46088602d29715f3aa83b7c8890df5bf37485b8f30343",
  },
  "lexd": {
    version: "1.3.5",
    sha256: "4531686c0b7b71c87b3c17d709e99e3ea3eefec35968de69c45b60ccda872cb4",
  },
  "apertium": {
    version: "3.9.12",
    sha256: "34a1756d33e4d968bcf3ddbbf7f2315da88893ad7b7ad041d7595a2c4178b302",
  },
  "apertium-lex-tools": {
    version: "0.5.0",
    sha256: "1bdab3813ee3985accfcc36e167d3ed8d2bd7255941560502c4d1da5212e9ea1",
  },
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

/**
 * Apertium's tools, which divvun/apertium-build has no source of: it is there
 * for this pipeline to run on, and to publish them in.
 */
export function pipelineApertiumBuild(): BuildkitePipeline {
  const steps: BuildkitePipeline["steps"] = [
    command({
      key: "build",
      label: "Build",
      command: "divvun-actions run apertium-build-tools",
      agents: { queue: "linux" },
    }),
  ]
  if (builder.env.branch === "main") {
    steps.push(command({
      key: "publish",
      label: "Publish (Dev)",
      command: "divvun-actions run apertium-build-publish",
      agents: { queue: "linux" },
      depends_on: "build",
    }))
  }
  return { steps }
}

/** `lttoolbox` as the Dockerfile's `LTTOOLBOX_VERSION` spells it. */
function buildArgs(): string[] {
  return Object.entries(TOOLS).flatMap(([name, { version, sha256 }]) => {
    const prefix = name.replaceAll("-", "_").toUpperCase()
    return [
      "--build-arg",
      `${prefix}_VERSION=${version}`,
      "--build-arg",
      `${prefix}_SHA256=${sha256}`,
    ]
  })
}

/** Uploads each tool as a tree to unpack at /. */
export async function runApertiumBuildTools() {
  await builder.exec("docker", [
    "build",
    "--platform=linux/amd64",
    "--progress=plain",
    "--output=type=local,dest=dist",
    ...buildArgs(),
    path.join(targetModule.projectPath, "pipelines", "apertium-build"),
  ])
  for (const name of Object.keys(TOOLS)) {
    await builder.exec("tar", [
      "-czf",
      `${name}.tgz`,
      "--owner=0",
      "--group=0",
      "-C",
      path.join("dist", name),
      ".",
    ])
    await builder.uploadArtifacts(`${name}.tgz`)
  }
}

export async function runApertiumBuildPublish() {
  if (builder.env.branch !== "main") {
    throw new Error("apertium-build-publish publishes the main branch alone")
  }
  if (!builder.env.repo) {
    throw new Error("No repo found, cannot publish Apertium's tools")
  }

  using dir = await makeTempDir({ prefix: "apertium-build-" })
  const files: string[] = []
  for (const [name, { version }] of Object.entries(TOOLS)) {
    await builder.downloadArtifacts(`${name}.tgz`, dir.path)
    const file = assetFileName(
      name,
      TARGET,
      `${version}+build.${builder.env.buildNumber}`,
      "tgz",
    )
    await Deno.rename(
      path.join(dir.path, `${name}.tgz`),
      path.join(dir.path, file),
    )
    files.push(file)
  }

  const version = `build.${builder.env.buildNumber}`
  await createSignedChecksums(
    files,
    await builder.ciKey(),
    release(builder.env, { tag: RELEASE_TAG, version }),
    dir.path,
  )
  await new GitHub(builder.env.repo).updateRelease(
    RELEASE_TAG,
    [`${dir.path}/*`],
    { draft: false, prerelease: true, name: version },
  )
}
