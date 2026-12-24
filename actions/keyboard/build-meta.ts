import * as builder from "~/builder.ts"
import { Kbdgen } from "~/util/shared.ts"
import logger from "../../util/log.ts"
import { makeTempDir } from "~/util/temp.ts"
import { checkLayouts, checkTemplate } from "./compatibility.ts"
import { useAppKbdgen } from "./kbdgen.ts"
import { KeyboardType } from "./types.ts"

export type Props = {
  keyboardType: KeyboardType
  bundlePath: string
  /** Required for Android: see Kbdgen.buildAndroid. */
  androidSigningDir?: string
}

export type Output = {
  payloadPath: string
}

export default async function keyboardBuildMeta({
  keyboardType,
  bundlePath,
  androidSigningDir,
}: Props): Promise<Output> {
  if (
    keyboardType !== KeyboardType.iOS &&
    keyboardType !== KeyboardType.Android
  ) {
    throw new Error(`Unsupported keyboard type for meta build: ${keyboardType}`)
  }

  using kbdgenDir = await makeTempDir({ prefix: "kbdgen-" })
  await useAppKbdgen(kbdgenDir.path)
  await checkTemplate(keyboardType)
  await Kbdgen.fetchMetaBundle(bundlePath)
  await checkLayouts(bundlePath)
  let payloadPath

  let buildStart = 0
  const githubRepo = builder.env.repoPath

  if (githubRepo === "divvun/divvun-keyboard") {
    if (keyboardType === KeyboardType.Android) {
      buildStart = 1590918851
    }
  } else if (githubRepo === "divvun/divvun-dev-keyboard") {
    // Do nothing
  } else {
    throw new Error(`Unsupported repository for release builds: ${githubRepo}`)
  }

  const repo = builder.env.repoName
  const secrets = keyboardType === KeyboardType.Android
    ? await builder.secrets(
      `android/divvun/${repo}/keystore`,
      `android/divvun/${repo}/keyalias`,
      `android/divvun/${repo}/storePassword`,
      `android/divvun/${repo}/keyPassword`,
      "android/divvun/playStoreP12",
      "android/divvun/playStoreAccount",
    )
    : await builder.secrets(
      "github/username",
      "github/token",
      "ios/matchGitUrl",
      "ios/matchPassword",
      "ios/fastlaneUser",
      "ios/fastlanePassword",
      "macos/appStoreKeyJson",
    )

  if (keyboardType === KeyboardType.Android) {
    if (androidSigningDir == null) {
      throw new Error("An Android build requires androidSigningDir")
    }
    await Kbdgen.setBuildNumber(bundlePath, "android", buildStart)
    logger.info("Building Android")
    payloadPath = await Kbdgen.buildAndroid(bundlePath, androidSigningDir, {
      keyStore: secrets.base64ByteArray(`android/divvun/${repo}/keystore`),
      keyAlias: secrets.get(`android/divvun/${repo}/keyalias`),
      storePassword: secrets.get(`android/divvun/${repo}/storePassword`),
      keyPassword: secrets.get(`android/divvun/${repo}/keyPassword`),
      playStoreP12: secrets.base64ByteArray("android/divvun/playStoreP12"),
      playStoreAccount: secrets.get("android/divvun/playStoreAccount"),
    })
  } else if (keyboardType === KeyboardType.iOS) {
    await Kbdgen.setBuildNumber(bundlePath, "ios", buildStart)
    logger.info("Building iOS")
    payloadPath = await Kbdgen.build_iOS(bundlePath, {
      githubUsername: secrets.get("github/username"),
      githubToken: secrets.get("github/token"),
      matchGitUrl: secrets.get("ios/matchGitUrl"),
      matchPassword: secrets.get("ios/matchPassword"),
      fastlaneUser: secrets.get("ios/fastlaneUser"),
      fastlanePassword: secrets.get("ios/fastlanePassword"),
      appStoreKeyJson: secrets.get("macos/appStoreKeyJson"),
    })
  }

  if (!payloadPath) {
    throw new Error("Failed to build keyboard - no payload path generated")
  }

  // In general, this will be unused, because iOS and Android builds are
  // submitted directly to their respective app stores.
  // await builder.setOutput("payload-path", payloadPath)

  return { payloadPath }
}
