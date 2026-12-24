// The kbdgen that builds a phone keyboard app. The agents' images have the one
// from kbdgen's release `bhfst-spellers` (docker/tools/kbdgen.ts for Linux,
// macos-image-templates for macOS), which builds Divvun Keyboards. The Dev
// Keyboards app is built with the last one from kbdgen's `v4` branch, whose
// keyboards spell with proofing packages.

import * as path from "@std/path"
import { KBDGEN_NAME, KBDGEN_REPO, KBDGEN_V4_TAG } from "~/actions/kbdgen/v4.ts"
import * as builder from "~/builder.ts"
import { assetStem } from "~/util/asset_name.ts"
import { ExpectedError } from "~/util/error.ts"
import { downloadVerifiedReleaseAsset } from "./build/release_asset.ts"

const NEWEST_KBDGEN_APP = "divvun/divvun-dev-keyboard"

/**
 * For the Dev Keyboards app, puts the newest kbdgen in `directory`, which must
 * be empty and outlive the build, and first on PATH. Every other repository
 * keeps the agent's.
 */
export async function useAppKbdgen(
  directory: string,
  target: string = Deno.build.target,
) {
  if (builder.env.repoPath !== NEWEST_KBDGEN_APP) return

  try {
    const bin = path.join(directory, "bin")
    await Deno.mkdir(bin)
    const kbdgen = path.join(bin, KBDGEN_NAME)
    await Deno.rename(await downloadNewestKbdgen(directory, target), kbdgen)
    await Deno.chmod(kbdgen, 0o755)
    await builder.exec(kbdgen, ["--version"])
    builder.addPath(bin)
  } catch (e) {
    throw ExpectedError.create(
      `${NEWEST_KBDGEN_APP} is built with the newest kbdgen, but release ${KBDGEN_V4_TAG} of ${KBDGEN_REPO} gave none that runs on ${target}: ${
        e instanceof Error ? e.message : e
      }`,
    )
  }
}

async function downloadNewestKbdgen(
  directory: string,
  target: string,
): Promise<string> {
  const hadToken = Deno.env.has("GH_TOKEN")
  try {
    return await downloadVerifiedReleaseAsset({
      repo: KBDGEN_REPO,
      tag: KBDGEN_V4_TAG,
      ghPattern: assetStem(KBDGEN_NAME, target, "*"),
      pattern: new RegExp(`^${assetStem(KBDGEN_NAME, target, "")}`),
      label: "kbdgen",
      directory,
    })
  } finally {
    // The app's Gradle and Xcode builds would inherit it.
    if (!hadToken) Deno.env.delete("GH_TOKEN")
  }
}
