import * as fs from "@std/fs"
import * as path from "@std/path"
import * as toml from "@std/toml"
import * as builder from "~/builder.ts"
import {
  isKbdgenV4Build,
  KBDGEN_NAME,
  KBDGEN_WINDOWS_TARGET,
  type KbdgenPrerelease,
  kbdgenPrerelease,
} from "~/actions/kbdgen/v4.ts"
import { hasTextService } from "~/actions/kbd-tsf/installer.ts"
import type { CommandStep } from "~/builder/pipeline.ts"
import { assetFileName, assetStem } from "~/util/asset_name.ts"
import { GitHub } from "~/util/github.ts"
import { createSignedChecksums, release } from "~/util/hash.ts"
import logger from "~/util/log.ts"
import { versionAsDev } from "~/util/shared.ts"
import { makeTempDir } from "~/util/temp.ts"
import { downloadTipAsset } from "./tip.ts"

/**
 * Publishes the kbdgen binary of every target, signed for Windows and macOS,
 * to `prerelease`, and from the v4 branch the text service with them.
 */
export function kbdgenPublishStep(
  prerelease: KbdgenPrerelease,
  dependsOn: string[],
  command: (input: CommandStep) => CommandStep,
): CommandStep {
  return command({
    label: `Publish (${prerelease.tag})`,
    command: "divvun-actions run kbdgen-publish",
    depends_on: dependsOn,
    agents: { queue: "linux" },
    concurrency: 1,
    concurrency_group: `kbdgen/${prerelease.tag}`,
  })
}

/**
 * The kbdgen binaries the pipeline ships, by Rust target: the ones the sign
 * steps uploaded under `signed/` for Windows and macOS, and the ones the
 * build steps uploaded for Linux. A path stored with backslashes can keep
 * them in a Linux download's file name, so the target is read from the path
 * split on either separator.
 */
async function downloadKbdgenBinaries(
  directory: string,
): Promise<Map<string, string>> {
  for (
    const pattern of [
      "signed/target/*-pc-windows-msvc/release/kbdgen.exe",
      "signed/target/*-apple-darwin/release/kbdgen",
      "target/*-linux-*/release/kbdgen",
    ]
  ) {
    try {
      await builder.downloadArtifacts(pattern, directory)
    } catch {
      logger.info(`No kbdgen artifacts match ${pattern}`)
    }
  }
  const binaries = new Map<string, string>()
  for await (const entry of fs.walk(directory, { includeDirs: false })) {
    const parts = path.relative(directory, entry.path).split(/[\\/]/)
    const signed = parts[0] === "signed"
    const [root, triple, release, name] = signed ? parts.slice(1) : parts
    if (
      parts.length === (signed ? 5 : 4) && root === "target" &&
      release === "release" &&
      (name === "kbdgen" || name === "kbdgen.exe") &&
      signed === !triple.includes("-linux-")
    ) {
      binaries.set(triple, entry.path)
    }
  }
  return binaries
}

/**
 * Replaces the assets of this branch's prerelease (kbdgenPrerelease) with
 * this build's kbdgen for every target, as `kbdgen_<target>_<version>[.exe]`,
 * and from the v4 branch its signed text service installer,
 * `divvun-tip_windows_<version>.exe`, with a minisigned BLAKE3SUMS of all of
 * them. A text service built from main has a prerelease of its own
 * (runTipPublish).
 */
export async function runKbdgenPublish() {
  const prerelease = kbdgenPrerelease()
  if (!prerelease || !builder.env.repo) {
    throw new Error("Publishing kbdgen needs a push to the main or v4 branch")
  }
  const cargo = toml.parse(await Deno.readTextFile("Cargo.toml")) as {
    package?: { version?: string }
  }
  const version = versionAsDev(
    cargo.package?.version,
    builder.env.buildTimestamp,
    prerelease.buildNumber ? builder.env.buildNumber : undefined,
  )

  using work = await makeTempDir({ prefix: "kbdgen-publish-" })
  const downloads = path.join(work.path, "artifacts")
  const assets = path.join(work.path, "assets")
  await Deno.mkdir(downloads)
  await Deno.mkdir(assets)

  const binaries = await downloadKbdgenBinaries(downloads)
  if (!binaries.has(KBDGEN_WINDOWS_TARGET)) {
    throw new Error(
      `No kbdgen for ${KBDGEN_WINDOWS_TARGET}, which keyboard builds need`,
    )
  }
  const names: string[] = []
  for (const [triple, binary] of binaries) {
    const name = binary.endsWith(".exe")
      ? assetFileName(KBDGEN_NAME, triple, version, "exe")
      : assetStem(KBDGEN_NAME, triple, version)
    await Deno.copyFile(binary, path.join(assets, name))
    names.push(name)
  }

  if (isKbdgenV4Build()) {
    if (hasTextService(".")) {
      names.push((await downloadTipAsset(assets)).name)
    } else {
      logger.warning("No crates/kbd-tsf in this commit; publishing kbdgen only")
    }
  }

  const { checksumFile, signatureFile } = await createSignedChecksums(
    names,
    await builder.ciKey(),
    release(builder.env, { tag: prerelease.tag, version }),
    assets,
  )
  logger.info(`Publishing to ${prerelease.tag}: ${names.join(", ")}`)
  await new GitHub(builder.env.repo).updateRelease(
    prerelease.tag,
    [
      ...names.map((name) => path.join(assets, name)),
      checksumFile,
      signatureFile,
    ],
    {
      draft: false,
      prerelease: true,
      name: prerelease.name(version),
    },
  )
}
