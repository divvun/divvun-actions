import * as path from "@std/path"
import { fastlanePilotUpload } from "~/actions/fastlane/pilot.ts"
import { publishApkToTesters } from "~/actions/google-play/publish-apk.ts"
import keyboardBuildMeta from "~/actions/keyboard/build-meta.ts"
import keyboardBuild, {
  type InstallerKind,
} from "~/actions/keyboard/build/mod.ts"
import type { KeyboardToolchainKind } from "~/actions/keyboard/build/toolchain.ts"
import { KeyboardType } from "~/actions/keyboard/types.ts"
import { NIGHTLY_CHANNEL } from "~/actions/version.ts"
import * as builder from "~/builder.ts"
import {
  BuildkitePipeline,
  CommandStep,
  GroupStep,
} from "~/builder/pipeline.ts"
import * as target from "~/target.ts"
import { globFiles, globOneFile } from "~/util/glob.ts"
import { GitHub } from "~/util/github.ts"
import logger from "~/util/log.ts"
import { uploadPahkatArtifact } from "~/util/pahkat_artifacts.ts"
import { makeTempDir } from "~/util/temp.ts"
import {
  keyboardResults,
  STATSD_URL_VARIABLE,
} from "~/actions/common/statsd.ts"
import {
  publishToStatsd,
  readConfigureAc,
} from "~/actions/common/statsd-publish.ts"
import { logXcodeVersion } from "~/util/xcode.ts"
import keyboardDeploy from "../../actions/keyboard/deploy.ts"
import { sentryUploadIOSDebugFiles } from "../../actions/sentry/upload-debug-files.ts"
import { Ditto, Kbdgen, versionAsNightly } from "../../util/shared.ts"

export async function runDivvunKeyboardIOS(kbdgenBundlePath: string) {
  const secrets = await builder.secrets(
    "macos/appStoreKeyJson",
    "sentry/token",
  )
  // await builder.group("Initializing Pahkat", async () => {
  //   await pahkatInit({
  //     repoUrl: "https://pahkat.uit.no/devtools/",
  //     channel: "nightly",
  //     packages: ["kbdgen"],
  //   })
  // })

  await logXcodeVersion()

  await builder.group("Building Divvun Keyboard for iOS", async () => {
    await keyboardBuildMeta({
      keyboardType: KeyboardType.iOS,
      bundlePath: kbdgenBundlePath,
    })
  })

  if (builder.env.branch === "main") {
    await builder.group("Uploading to TestFlight", async () => {
      const apiKey = JSON.parse(secrets.get("macos/appStoreKeyJson"))
      await fastlanePilotUpload({
        apiKey,
        ipaPath: "output/ipa/HostingApp.ipa",
      })
    })
  } else {
    logger.info("Not main branch; skipping upload")
  }

  await builder.group("Uploading debug files to Sentry", async () => {
    const projectId = builder.env.repoName === "divvun-dev-keyboard"
      ? "divvun-dev-keyboard-ios"
      : "sami-keyboards-ios"
    await sentryUploadIOSDebugFiles({
      authToken: secrets.get("sentry/token"),
      projectId: projectId,
      dsymSearchPath: "output",
    })
  })
}

export async function runDivvunKeyboardAndroid(kbdgenBundlePath: string) {
  using signingDir = await makeTempDir({ prefix: "android-signing-" })

  await builder.group("Building Divvun Keyboard for Android", async () => {
    await keyboardBuildMeta({
      keyboardType: KeyboardType.Android,
      bundlePath: kbdgenBundlePath,
      androidSigningDir: signingDir.path,
    })
  })

  if (builder.env.branch === "main") {
    await builder.group("Publishing APK to Google Play's testers", async () => {
      const secrets = await builder.secrets(
        "android/divvun/googleServiceAccountJson",
      )
      await publishApkToTesters(
        "output/repo",
        secrets.get("android/divvun/googleServiceAccountJson"),
      )
    })
  } else {
    logger.info("Not main branch; skipping upload")
  }
}

async function createWindowsPackage(
  payloadPath: string,
  packageId: string,
  version: string,
  unsigned: boolean,
  outputDir: string,
): Promise<string> {
  const pathItems = [packageId, version, "windows"]
  const unsignedSuffix = unsigned ? ".UNSIGNED" : ""
  const packageFileName = `${pathItems.join("_")}${unsignedSuffix}.exe`
  const packagePath = path.join(outputDir, packageFileName)

  await Deno.copyFile(payloadPath, packagePath)
  return packagePath
}

export async function runDesktopKeyboardWindows(
  kbdgenBundlePath: string,
  installer?: InstallerKind,
  toolchain: KeyboardToolchainKind = "production",
) {
  logger.info(
    `Building Divvun Keyboard for Windows (installer: ${
      installer ?? "default"
    }, toolchain: ${toolchain})`,
  )

  const { payloadPath, channel, unsigned } = await keyboardBuild({
    keyboardType: KeyboardType.Windows,
    bundlePath: kbdgenBundlePath,
    installer,
    toolchain,
  })

  // keyboardBuild stamped the bundle's windows target with the installer's
  // version, nightly unless a release tag is built. A v4 build is named and
  // deployed with exactly that: pahkat compares the release version with the
  // DisplayVersion outto registers, which is that version. Production builds
  // stamp the nightly version again, with the build number.
  const target = await Kbdgen.loadTarget(kbdgenBundlePath, "windows")
  const builtVersion = target.version as string
  const fullVersion = channel && toolchain !== "v4"
    ? await versionAsNightly(builtVersion, builder.env.buildNumber)
    : builtVersion

  // kbdgen v4 test builds are named apart from production ones.
  const packageId = toolchain === "v4"
    ? `${builder.env.repoName}${KBDGEN_V4_PACKAGE_SUFFIX}`
    : builder.env.repoName
  using packageDir = await makeTempDir()
  const artifactPath = await createWindowsPackage(
    payloadPath,
    packageId,
    fullVersion,
    unsigned,
    packageDir.path,
  )

  // Upload artifact for later deployment
  await builder.uploadArtifacts(artifactPath)

  // Store metadata for deployment
  await builder.setMetadata("windows-channel", channel || "")
  await builder.setMetadata("windows-version", fullVersion)
  await builder.setMetadata("bundle-path", kbdgenBundlePath)

  if (installer === "outto") {
    // Pahkat-next releases the installer under the version it records, the
    // one keyboardBuild stamped, which a production build's name does not
    // carry.
    await uploadPahkatArtifact(builder.env.repoName, artifactPath, {
      name: `${builder.env.repoName}_${builtVersion}_windows${
        unsigned ? ".UNSIGNED" : ""
      }.exe`,
      keep: true,
    })
  }

  logger.info("Windows keyboard built and artifact uploaded")
}

async function createMacosPackage(
  payloadPath: string,
  packageId: string,
  bundlePath: string,
  channel: string | null,
  outputDir: string,
): Promise<string> {
  // Get version from kbdgen bundle
  const target = await Kbdgen.loadTarget(bundlePath, "macos")
  const baseVersion = target.version as string

  // Apply channel and timestamp if this is a dev build
  const version = channel
    ? await versionAsNightly(baseVersion, builder.env.buildNumber)
    : baseVersion

  const pathItems = [packageId, version, "macos"]
  const packageFileName = `${pathItems.join("_")}.pkg`
  const packagePath = path.join(outputDir, packageFileName)

  await Deno.copyFile(payloadPath, packagePath)
  return packagePath
}

/**
 * Wrap an outto-produced .app bundle into a ditto zip so Buildkite can
 * upload it as a single artifact. ditto preserves resource forks, xattrs,
 * and codesign signatures (plain `zip` doesn't).
 */
async function createMacosOuttoArtifact(
  appPath: string,
  packageId: string,
  bundlePath: string,
  channel: string | null,
  outputDir: string,
): Promise<string> {
  const target = await Kbdgen.loadTarget(bundlePath, "macos")
  const baseVersion = target.version as string
  const version = channel
    ? await versionAsNightly(baseVersion, builder.env.buildNumber)
    : baseVersion

  const archiveName = `${packageId}_${version}_macos.app.zip`
  const archivePath = path.join(outputDir, archiveName)
  await Ditto.zipApp(appPath, archivePath)
  return archivePath
}

export async function runDesktopKeyboardMacOS(
  kbdgenBundlePath: string,
  installer?: InstallerKind,
) {
  logger.info(
    `Building Divvun Keyboard for macOS (installer: ${installer ?? "default"})`,
  )

  await logXcodeVersion()

  const { payloadPath, channel } = await keyboardBuild({
    keyboardType: KeyboardType.MacOS,
    bundlePath: kbdgenBundlePath,
    installer,
  })
  // Note: unsigned is always false for macOS builds

  // outto on macOS emits a .app *directory*. Ditto-zip it to preserve
  // codesign + xattrs and produce a single uploadable artifact. Legacy
  // path produces a single .pkg file and uses createMacosPackage().
  using packageDir = await makeTempDir()
  let artifactPath: string
  if (installer === "outto") {
    artifactPath = await createMacosOuttoArtifact(
      payloadPath,
      builder.env.repoName,
      kbdgenBundlePath,
      channel,
      packageDir.path,
    )
  } else {
    artifactPath = await createMacosPackage(
      payloadPath,
      builder.env.repoName,
      kbdgenBundlePath,
      channel,
      packageDir.path,
    )
  }

  await builder.uploadArtifacts(artifactPath)

  // Get the full version (including dev timestamp) from the artifact
  const target = await Kbdgen.loadTarget(kbdgenBundlePath, "macos")
  const baseVersion = target.version as string
  const fullVersion = channel
    ? await versionAsNightly(baseVersion, builder.env.buildNumber)
    : baseVersion

  // Store metadata for deployment
  await builder.setMetadata("macos-channel", channel || "")
  await builder.setMetadata("macos-version", fullVersion)
  await builder.setMetadata("bundle-path", kbdgenBundlePath)

  if (installer === "outto") {
    // As for Windows: the version the installer records.
    await uploadPahkatArtifact(builder.env.repoName, artifactPath, {
      name: `${builder.env.repoName}_${baseVersion}_macos.app.zip`,
      keep: true,
    })
  }

  logger.info("macOS keyboard built and artifact uploaded")
}

/**
 * Rolling pre-release the outto keyboard installers are published to.
 *
 * The legacy chain deploys to Pahkat, which outto cannot use yet: there is no
 * Pahkat payload type describing an outto `.exe` or an `.app` bundle installer
 * (see the note at the top of actions/keyboard/build/outto.ts, and the
 * hardcoded WindowsExecutableKind.Inno in actions/keyboard/deploy.ts). Until
 * that lands, publish to GitHub the way outto, divvun-wind and divvun-runtime
 * already do.
 */
const OUTTO_DEV_TAG = "dev-latest"

/**
 * The outto installers' artifact names, from createWindowsPackage and
 * createMacosOuttoArtifact: `<repoName>_<version><suffix>`. The legacy macOS
 * build uploads a .pkg into the same build, so these must stay narrow enough
 * to exclude it.
 */
const OUTTO_ARTIFACTS = [
  { platform: "macos", label: "macOS", suffix: "_macos.app.zip" },
  { platform: "windows", label: "Windows", suffix: "_windows.exe" },
]

/**
 * Names the release after the kbdgen target version of each platform in it.
 * Each target carries its own version, so they can differ.
 */
async function outtoReleaseName(files: string[]): Promise<string> {
  const bundlePath = desktopKeyboardBundlePath()
  const versions: { label: string; version: string }[] = []
  for (const { platform, label, suffix } of OUTTO_ARTIFACTS) {
    if (!files.some((file) => file.endsWith(suffix))) continue
    const target = await Kbdgen.loadTarget(bundlePath, platform)
    versions.push({ label, version: target.version as string })
  }

  const name = new Set(versions.map((v) => v.version)).size === 1
    ? `v${versions[0].version}`
    : versions.map((v) => `${v.label} v${v.version}`).join(", ")
  const buildNumber = builder.env.buildNumber
  return buildNumber ? `${name} (build ${buildNumber})` : name
}

/** Download one artifact glob, tolerating the producing step having soft-failed. */
async function downloadOuttoArtifacts(pattern: string, outputDir: string) {
  try {
    await builder.downloadArtifacts(pattern, outputDir)
  } catch {
    // `buildkite-agent artifact download` exits non-zero when nothing matches.
    // Both outto builds are soft_fail, so one platform missing is expected
    // rather than fatal — publishing the one that did build is still useful.
    logger.warning(`No artifacts matched ${pattern}; skipping`)
  }
}

export async function runDesktopKeyboardDeployOutto() {
  using tempDir = await makeTempDir()

  for (const { suffix } of OUTTO_ARTIFACTS) {
    await downloadOuttoArtifacts(`*${suffix}`, tempDir.path)
  }

  const files: string[] = []
  for await (const entry of Deno.readDir(tempDir.path)) {
    if (!entry.isFile) continue
    // An unsigned installer on a public release is worse than no installer,
    // so drop any that reach here and say so loudly.
    if (entry.name.includes(".UNSIGNED.")) {
      logger.warning(`Refusing to publish unsigned installer: ${entry.name}`)
      continue
    }
    files.push(path.join(tempDir.path, entry.name))
  }

  if (files.length === 0) {
    throw new Error(
      "No signed outto keyboard installers to publish. Both outto build steps " +
        "are soft_fail, so check whether they actually produced an artifact.",
    )
  }

  const name = await outtoReleaseName(files)
  logger.info(
    `Publishing ${name} to ${OUTTO_DEV_TAG}: ${
      files.map((f) => path.basename(f)).join(", ")
    }`,
  )
  const gh = new GitHub(builder.env.repo)
  await gh.updateRelease(OUTTO_DEV_TAG, files, {
    draft: false,
    prerelease: true,
    name,
  })
}

export async function runDesktopKeyboardDeploy(keyboardType: KeyboardType) {
  const allSecrets = await builder.secrets(
    "s3/accessKeyId",
    "s3/secretAccessKey",
    "pahkat/apiKey",
  )
  const secrets = {
    awsAccessKeyId: allSecrets.get("s3/accessKeyId"),
    awsSecretAccessKey: allSecrets.get("s3/secretAccessKey"),
    pahkatApiKey: allSecrets.get("pahkat/apiKey"),
  }

  using tempDir = await makeTempDir()

  // Download artifacts from build step to temp directory based on platform
  if (keyboardType === KeyboardType.Windows) {
    await builder.downloadArtifacts("*.exe", tempDir.path)
  } else if (keyboardType === KeyboardType.MacOS) {
    await builder.downloadArtifacts("*.pkg", tempDir.path)
  }

  const bundlePath = await builder.metadata("bundle-path")

  let payloadPath: string | null = null
  let channel: string | null = null
  let version: string

  if (keyboardType === KeyboardType.Windows) {
    payloadPath = await globOneFile("**/*.exe", { root: tempDir.path })
    channel = await builder.metadata("windows-channel") || null
    version = await builder.metadata("windows-version")
    logger.debug(`Deploying Windows keyboard: ${payloadPath}`)
  } else if (keyboardType === KeyboardType.MacOS) {
    payloadPath = await globOneFile("**/*.pkg", { root: tempDir.path })
    channel = await builder.metadata("macos-channel") || null
    version = await builder.metadata("macos-version")
    logger.debug(`Deploying macOS keyboard: ${payloadPath}`)
  } else {
    throw new Error(`Unsupported keyboard type: ${keyboardType}`)
  }

  if (!payloadPath) {
    throw new Error(`No ${keyboardType} keyboard artifact found for deployment`)
  }

  if (!version) {
    throw new Error(
      `No version metadata found for ${keyboardType} keyboard deployment`,
    )
  }

  logger.debug(`- Bundle path: ${bundlePath}`)
  logger.debug(`- Channel: ${channel}`)
  logger.debug(`- Version: ${version}`)

  await keyboardDeploy({
    packageId: builder.env.repoName,
    keyboardType,
    bundlePath,
    channel,
    version,
    pahkatRepo: "https://pahkat.uit.no/main/",
    payloadPath,
    secrets,
  })

  logger.info(`${keyboardType} keyboard deployment completed`)
}

function command(input: CommandStep): CommandStep {
  return {
    ...input,
    plugins: [
      ...(input.plugins ?? []),
      `ssh://git@github.com/divvun/divvun-actions.git#${target.gitHash}`,
    ],
  }
}

export function pipelineDivvunKeyboard() {
  const pipeline: BuildkitePipeline = {
    steps: [
      command({
        label: "Build Divvun Keyboard for iOS",
        command: "divvun-actions run divvun-keyboard-ios",
        agents: {
          queue: "macos",
        },
      }),
      command({
        label: "Build Divvun Keyboard for Android",
        command: "divvun-actions run divvun-keyboard-android",
        agents: {
          queue: "linux",
        },
      }),
    ],
  }

  return pipeline
}

/** The kbdgen bundle of a `keyboard-<name>` repository, `<name>.kbdgen`. */
export function desktopKeyboardBundlePath(): string {
  return builder.env.repoName.split("-")[1] + ".kbdgen"
}

/** A top-level `format: 4`, matched rather than parsed so it cannot throw. */
const FORMAT_4 = /^format:\s*4\s*(?:#.*)?$/m

/**
 * Whether any of the bundle's layouts is format 4, which only kbdgen v4
 * reads. Pipelines are generated in the checkout; an unreadable bundle is
 * left to the production steps, as before.
 */
function isFormat4Bundle(bundlePath: string): boolean {
  const layoutsDir = path.join(bundlePath, "layouts")
  try {
    return [...Deno.readDirSync(layoutsDir)].some((entry) =>
      entry.isFile && entry.name.endsWith(".yaml") &&
      FORMAT_4.test(Deno.readTextFileSync(path.join(layoutsDir, entry.name)))
    )
  } catch {
    return false
  }
}

/**
 * Whether the bundle has a target for the platform, `targets/<platform>.yaml`.
 * A phone-only keyboard has neither desktop one: its layouts are built into
 * the Divvun Keyboards apps, and nothing in its own repository. A bundle whose
 * targets cannot be read is left to the build steps, which say what is wrong.
 */
function hasTarget(
  bundlePath: string,
  platform: "macos" | "windows",
): boolean {
  try {
    return [...Deno.readDirSync(path.join(bundlePath, "targets"))].some(
      (entry) => entry.name === `${platform}.yaml`,
    )
  } catch {
    return true
  }
}

/** What a kbdgen v4 build's installer name adds to the repository's name. */
const KBDGEN_V4_PACKAGE_SUFFIX = "-kbdgen-v4-outto"

/**
 * The branch whose kbdgen v4 builds are published: keyboard-vro's format 4
 * bundle lives on `v4`. The "kbdgen v4 (test)" group builds every branch of
 * a format 4 bundle, but only pushes to this one deploy.
 */
const KBDGEN_V4_PUBLISH_BRANCH = "v4"

/**
 * The rolling prerelease of the keyboard's repository that kbdgen v4
 * installers are published to. Like production's dev-latest, which main
 * replaces, each build replaces its assets.
 */
const KBDGEN_V4_RELEASE_TAG = "v4-latest"

/** A push to KBDGEN_V4_PUBLISH_BRANCH, outside a pull request and a tag. */
function isKbdgenV4Publish(): boolean {
  if (builder.env.pullRequest && builder.env.pullRequest !== "false") {
    return false
  }
  return !builder.env.tag && builder.env.branch === KBDGEN_V4_PUBLISH_BRANCH
}

/**
 * Publishes the signed installer of a kbdgen v4 build: replaces the assets of
 * the KBDGEN_V4_RELEASE_TAG prerelease of the keyboard's repository and makes
 * that asset's download URL the Windows payload of a nightly release of the
 * keyboard's pahkat package, the one production deploys to.
 */
export async function runDesktopKeyboardDeployWindowsV4() {
  if (!isKbdgenV4Publish()) {
    throw new Error(
      `kbdgen v4 keyboards are deployed from pushes to ` +
        `${KBDGEN_V4_PUBLISH_BRANCH} only`,
    )
  }

  using tempDir = await makeTempDir()
  await builder.downloadArtifacts(
    `*${KBDGEN_V4_PACKAGE_SUFFIX}_*_windows*.exe`,
    tempDir.path,
  )
  const files = await globFiles("*.exe", { root: tempDir.path })
  if (files.length !== 1) {
    throw new Error(`Expected one kbdgen v4 installer, found ${files.length}`)
  }
  const payloadPath = files[0]
  const assetName = path.basename(payloadPath)
  if (assetName.includes(".UNSIGNED.")) {
    throw new Error(`Refusing to publish unsigned installer: ${assetName}`)
  }

  const bundlePath = await builder.metadata("bundle-path")
  const version = await builder.metadata("windows-version")
  const channel = await builder.metadata("windows-channel")
  if (channel !== NIGHTLY_CHANNEL) {
    throw new Error(
      `kbdgen v4 keyboards are deployed to pahkat's ${NIGHTLY_CHANNEL} ` +
        `channel only, not "${channel}"`,
    )
  }

  const buildNumber = builder.env.buildNumber
  const releaseName = buildNumber
    ? `v${version} (build ${buildNumber})`
    : `v${version}`
  logger.info(
    `Publishing ${assetName} to ${KBDGEN_V4_RELEASE_TAG} as ${releaseName}`,
  )
  const gh = new GitHub(builder.env.repo)
  await gh.updateRelease(KBDGEN_V4_RELEASE_TAG, [payloadPath], {
    draft: false,
    prerelease: true,
    name: releaseName,
  })
  const artifactUrl = await gh.releaseAssetUrl(
    KBDGEN_V4_RELEASE_TAG,
    assetName,
  )
  logger.info(`Registering ${artifactUrl} with pahkat (${channel})`)

  const allSecrets = await builder.secrets(
    "s3/accessKeyId",
    "s3/secretAccessKey",
    "pahkat/apiKey",
  )
  await keyboardDeploy({
    packageId: builder.env.repoName,
    keyboardType: KeyboardType.Windows,
    bundlePath,
    channel,
    version,
    pahkatRepo: "https://pahkat.uit.no/main/",
    payloadPath,
    artifactUrl,
    installer: "outto",
    secrets: {
      awsAccessKeyId: allSecrets.get("s3/accessKeyId"),
      awsSecretAccessKey: allSecrets.get("s3/secretAccessKey"),
      pahkatApiKey: allSecrets.get("pahkat/apiKey"),
    },
  })
}

/**
 * The outto Windows installer built with kbdgen v4, its text service and
 * kbdi with text service profiles (actions/keyboard/build/toolchain.ts),
 * uploaded as a build artifact. Pushes to KBDGEN_V4_PUBLISH_BRANCH also
 * deploy it (runDesktopKeyboardDeployWindowsV4).
 */
function kbdgenV4Group(): GroupStep {
  const steps: CommandStep[] = [
    command({
      label: "Build Windows keyboard with kbdgen v4 (outto)",
      key: "build-windows-kbdgen-v4-outto",
      command: "divvun-actions run divvun-keyboard-windows-v4 outto",
      agents: {
        queue: "windows",
      },
    }),
  ]
  if (isKbdgenV4Publish()) {
    steps.push(command({
      label: `Deploy (${KBDGEN_V4_RELEASE_TAG}, pahkat ${NIGHTLY_CHANNEL})`,
      command: "divvun-actions run divvun-keyboard-deploy-windows-v4",
      depends_on: "build-windows-kbdgen-v4-outto",
      agents: {
        queue: "linux",
      },
      // Two builds adding to the release at once could both try to create it.
      concurrency: 1,
      concurrency_group: `${builder.env.repoName}/kbdgen-v4-deploy`,
    }))
  }
  steps.push(command({
    label: "Publish to Pahkat",
    command: "divvun-actions run keyboard-pahkat-publish",
    depends_on: "build-windows-kbdgen-v4-outto",
    soft_fail: true,
    agents: {
      queue: "linux",
    },
  }))
  return {
    group: "kbdgen v4 (test)",
    key: "kbdgen-v4",
    steps,
  }
}

export function pipelineDesktopKeyboard() {
  // Production kbdgen cannot read a format 4 bundle, so such a bundle gets
  // only the kbdgen v4 builds.
  if (isFormat4Bundle(desktopKeyboardBundlePath())) {
    const pipeline: BuildkitePipeline = { steps: [kbdgenV4Group()] }
    return pipeline
  }

  // Only main publishes to the rolling dev-latest release; a branch build
  // would otherwise overwrite its assets with a one-off.
  const isMain = builder.env.branch === "main"
  const bundlePath = desktopKeyboardBundlePath()
  const hasMacos = hasTarget(bundlePath, "macos")
  const hasWindows = hasTarget(bundlePath, "windows")

  const outtoSteps: CommandStep[] = []
  const outtoBuilds: string[] = []
  if (hasWindows) {
    outtoBuilds.push("build-windows-outto")
    outtoSteps.push(command({
      label: "Build Divvun Keyboard for Windows (outto)",
      key: "build-windows-outto",
      command: "divvun-actions run divvun-keyboard-windows outto",
      soft_fail: true,
      agents: {
        queue: "windows",
      },
    }))
  }
  if (hasMacos) {
    outtoBuilds.push("build-macos-outto")
    outtoSteps.push(command({
      label: "Build Divvun Keyboard for macOS (outto)",
      key: "build-macos-outto",
      command: "divvun-actions run divvun-keyboard-macos outto",
      soft_fail: true,
      agents: {
        queue: "macos",
      },
    }))
  }

  if (isMain) {
    outtoSteps.push(
      command({
        label: `Deploy outto installers (${OUTTO_DEV_TAG})`,
        command: "divvun-actions run divvun-keyboard-deploy-outto",
        // The builds are soft_fail, so this still runs when one platform did
        // not produce an installer. It publishes whatever did build and fails
        // only when nothing signed came out of either.
        depends_on: outtoBuilds,
        agents: {
          queue: "linux",
        },
      }),
    )
  }

  outtoSteps.push(command({
    label: "Publish to Pahkat",
    command: "divvun-actions run keyboard-pahkat-publish",
    depends_on: outtoBuilds,
    allow_dependency_failure: true,
    soft_fail: true,
    agents: {
      queue: "linux",
    },
  }))

  const pipeline: BuildkitePipeline = { steps: [] }
  if (outtoBuilds.length === 0) {
    pipeline.steps.push({
      label: "No desktop keyboard",
      command:
        `echo '${bundlePath} has neither a macOS nor a Windows target, so this repository builds nothing: its layouts go into the phone apps'`,
      agents: {
        queue: "linux",
      },
    })
  }
  // TODO: 2025-09-04 re-enable this once windows bundling components are updated.
  // This is turned off for now because it currently creates an installer that appears
  // to work, but does not actually install a keyboard on Win10/Win11.
  // command({
  //   label: "Build Divvun Keyboard for Windows",
  //   key: "build-windows",
  //   command: "divvun-actions run divvun-keyboard-windows",
  //   agents: {
  //     queue: "windows",
  //   },
  // }),
  // command({
  //   label: "Deploy Windows",
  //   command: "divvun-actions run divvun-keyboard-deploy-windows",
  //   depends_on: "build-windows",
  //   agents: {
  //     queue: "linux",
  //   },
  // }),
  if (hasMacos) {
    pipeline.steps.push(
      command({
        label: "Build Divvun Keyboard for macOS",
        key: "build-macos",
        command: "divvun-actions run divvun-keyboard-macos",
        agents: {
          queue: "macos",
        },
      }),
      command({
        label: "Deploy macOS",
        command: "divvun-actions run divvun-keyboard-deploy-macos",
        depends_on: "build-macos",
        agents: {
          queue: "linux",
        },
      }),
    )
  }
  if (outtoBuilds.length > 0) {
    // Side group: outto builds, plus the dev-latest publish on main. Still
    // isolated from the legacy Pahkat build/deploy chain — group key "outto"
    // is intentionally not used in any depends_on outside this group, and
    // the builds stay soft_fail so an outto regression cannot redden a
    // keyboard build.
    pipeline.steps.push({
      group: "Outto",
      key: "outto",
      steps: outtoSteps,
    })
  }

  if (isMain && Deno.env.get(STATSD_URL_VARIABLE)) {
    pipeline.steps.push(command({
      label: "Publish results",
      command: "divvun-actions run keyboard-statsd-publish",
      soft_fail: true,
      agents: {
        queue: "linux",
      },
    }))
  }

  return pipeline
}

/** The YAML files in `dir`, by name without `.yaml`; none if it is absent. */
async function yamlFiles(dir: string): Promise<Map<string, string>> {
  const files: Array<[string, string]> = []
  try {
    for await (const entry of Deno.readDir(dir)) {
      if (!entry.isFile || !entry.name.endsWith(".yaml")) continue
      files.push([
        path.basename(entry.name, ".yaml"),
        await Deno.readTextFile(path.join(dir, entry.name)),
      ])
    }
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e
  }
  return new Map(files.sort(([a], [b]) => a.localeCompare(b)))
}

/**
 * Upload the keyboard's versions, and the maturity its package version and
 * layouts give it, to divvun-statsd.
 */
export async function runKeyboardStatsdPublish() {
  const bundle = desktopKeyboardBundlePath()
  await publishToStatsd(async () => ({
    kinds: keyboardResults(
      await readConfigureAc(),
      await yamlFiles(path.join(bundle, "targets")),
      [...(await yamlFiles(path.join(bundle, "layouts"))).values()],
    ),
    files: new Map(),
  }))
}
