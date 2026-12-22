// divvun/divvun-runtime's packages for phone apps: divvun.DivvunRuntime in
// the Swift registry and no.divvun:divvun-runtime-android in the Maven
// namespace divvun. Every build but a release of the runtime itself builds
// and tests them, and a tag mobile/v<version> publishes what it built, as
// pahkat-next's does its mobile client.

import * as path from "@std/path"
import * as builder from "~/builder.ts"
import type { CommandStep, GroupStep } from "~/builder/pipeline.ts"
import { ExpectedError } from "~/util/error.ts"
import {
  type MavenArtifact,
  mobileRelease,
  publishMavenArtifact,
  publishSwiftArchive,
} from "~/util/mobile_packages.ts"
import { makeTempDir } from "~/util/temp.ts"

const NAMESPACE = "divvun"
const SWIFT_PACKAGE = "DivvunRuntime"
const ANDROID_LIBRARY: MavenArtifact = {
  namespace: NAMESPACE,
  group: "no.divvun",
  artifact: "divvun-runtime-android",
}

const IOS_KEY = "phones-ios"
const ANDROID_KEY = "phones-android"

/** The simulator macos-image-templates checks that every macOS image has. */
const SIMULATOR = "iPhone 18 Pro"

const swiftArchive = (version: string) =>
  `target/ios/${SWIFT_PACKAGE}-${version}.zip`

/** The repository `publishToMavenLocal` fills, for the publish step. */
const MAVEN_REPOSITORY = "target/android/maven"
const MAVEN_ARCHIVE = "divvun-runtime-android-maven.tgz"

/** `./x` puts the standard library's licences in both packages from this. */
const ADD_RUST_SRC = "rustup component add rust-src"

/** The oldest NDK divvun-runtime's bindings/android builds with. */
const NDK_MINIMUM = 28

/**
 * Fail unless the image's NDK is a final release, since the apps ship what it
 * links into the library. sdkmanager offers betas as stable, and only their
 * Pkg.Revision tells: it ends in the likes of `-beta1`.
 */
const CHECK_NDK = [
  `ndk=$$(sed -n 's/^Pkg[.]Revision = //p' "$$ANDROID_NDK_HOME/source.properties")`,
  `if ! [[ "$$ndk" =~ ^([0-9]+)[.][0-9]+[.][0-9]+$$ && "$\${BASH_REMATCH[1]}" -ge ${NDK_MINIMUM} ]]; then echo "The Android library needs a final NDK, ${NDK_MINIMUM} or later, not $$ndk: change ndk in divvun-actions' docker/versions.ts" >&2; exit 1; fi`,
]

/**
 * Refuse a tag mobile/v<version> that is not at the crate's version, which is
 * the one both packages carry.
 */
function checkRelease(release: string, version: string) {
  if (release !== version) {
    throw ExpectedError.create(
      `mobile/v${release} releases ${release}, but divvun-runtime's Cargo.toml is at ${version}, the version its phone packages are built with`,
    )
  }
}

/**
 * The steps that build and test the phone packages of the crate at `version`
 * and, on a tag mobile/v<version>, publish them once both have passed.
 * `command` adds the divvun-actions plugin, as for every step.
 *
 * No agent has a phone or an emulator to run the Android package's own tests
 * on, so its step runs the Java binding's, over the same classes, on the JVM,
 * and compiles the package's.
 */
export function phonesGroup(
  command: (step: CommandStep) => CommandStep,
  version: string,
): GroupStep {
  const steps = [
    command({
      key: IOS_KEY,
      label: `${SWIFT_PACKAGE} for iOS`,
      command: [
        ADD_RUST_SRC,
        "rustup target add aarch64-apple-ios aarch64-apple-ios-sim",
        `simulator=$$(xcrun simctl list devices available -j | jq -er 'first(.devices[][] | select(.name == "${SIMULATOR}")) | .udid')`,
        `./x test-ios --device "$$simulator"`,
        `buildkite-agent artifact upload ${swiftArchive(version)}`,
        "echo '--- Keeping the symbols for reading crash reports'",
        `tar -czf ${SWIFT_PACKAGE}-dSYM.tgz -C target/ios/aarch64-apple-ios ${SWIFT_PACKAGE}.dSYM`,
        `buildkite-agent artifact upload ${SWIFT_PACKAGE}-dSYM.tgz`,
      ],
      agents: { queue: "macos" },
    }),
    command({
      key: ANDROID_KEY,
      label: `${ANDROID_LIBRARY.artifact} for Android`,
      command: [
        ...CHECK_NDK,
        ADD_RUST_SRC,
        "echo '--- Testing the Java binding'",
        "cargo build --locked -p divvun-runtime-ffi --no-default-features",
        `bindings/java/gradlew --no-daemon -p bindings/java build "-Pdivvun.libraryDir=$$PWD/target/debug"`,
        "echo '--- Building the Android library'",
        "./x build-android",
        `bindings/java/gradlew --no-daemon -p bindings/android assembleDebugAndroidTest publishToMavenLocal "-Dmaven.repo.local=$$PWD/${MAVEN_REPOSITORY}"`,
        `tar -czf ${MAVEN_ARCHIVE} -C ${MAVEN_REPOSITORY} .`,
        `buildkite-agent artifact upload ${MAVEN_ARCHIVE}`,
        "echo '--- Keeping the symbols for reading crash reports'",
        "buildkite-agent artifact upload target/android/symbols/arm64-v8a/libdivvun_runtime.so",
      ],
      agents: { queue: "linux" },
    }),
  ]

  const release = mobileRelease(builder.env.tag)
  if (release != null) {
    checkRelease(release, version)
    // Neither registry takes a version twice, so neither gets one until both
    // packages have passed.
    const depends_on = [IOS_KEY, ANDROID_KEY]
    steps.push(
      command({
        label: `Publish ${NAMESPACE}.${SWIFT_PACKAGE}`,
        command: "divvun-actions run divvun-runtime-swift-publish",
        agents: { queue: "linux" },
        depends_on,
      }),
      command({
        label: `Publish ${ANDROID_LIBRARY.group}:${ANDROID_LIBRARY.artifact}`,
        command: "divvun-actions run divvun-runtime-maven-publish",
        agents: { queue: "linux" },
        depends_on,
      }),
    )
  }
  return { group: "Phones", key: "phones", steps }
}

/** The tag mobile/v<version> being built, and the version it releases. */
function releaseTag(): { tag: string; version: string } {
  const tag = builder.env.tag
  const version = mobileRelease(tag)
  if (tag == null || version == null) {
    throw new Error(
      "Publishing the phone packages needs a tag mobile/v<version>",
    )
  }
  return { tag, version }
}

/** Publish the archive the iOS step built and tested. */
export async function runDivvunRuntimeSwiftPublish() {
  const { tag, version } = releaseTag()
  await publishSwiftArchive({
    archive: swiftArchive(version),
    namespace: NAMESPACE,
    tag,
  })
}

/** Publish the Android library the Android step built. */
export async function runDivvunRuntimeMavenPublish() {
  const { tag, version } = releaseTag()
  using dir = await makeTempDir({ prefix: "divvun-runtime-maven-" })
  await builder.downloadArtifacts(MAVEN_ARCHIVE, dir.path)
  const repository = path.join(dir.path, "repository")
  await Deno.mkdir(repository)
  await builder.exec("tar", [
    "-xzf",
    path.join(dir.path, MAVEN_ARCHIVE),
    "-C",
    repository,
  ])
  await publishMavenArtifact({
    artifact: ANDROID_LIBRARY,
    repository,
    version,
    tag,
  })
}
