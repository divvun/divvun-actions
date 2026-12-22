/**
 * A library's packages for phone apps, released together from a tag
 * mobile/v<version> (dec:pahkat:mobile-packages): a Swift package over an
 * xcframework in the Pahkat server's Swift registry, and an Android library
 * in its Maven repository. The xcframework is built on macOS and published
 * from Linux, where the pahkat CLI that CI fetches from the server runs.
 */
import * as path from "@std/path"
import * as builder from "~/builder.ts"
import { publishRegistryPackage } from "~/util/pahkat.ts"
import { makeTempDir } from "~/util/temp.ts"

/** The version a tag `mobile/v<version>` releases, or null for any other. */
export function mobileRelease(tag: string | undefined): string | null {
  return tag?.match(/^mobile\/v(\d.*)$/)?.[1] ?? null
}

/**
 * Publish the source archive `archive`, `<name>-<version>.zip`, that an
 * earlier step uploaded under that path, to the Swift registry's scope
 * `namespace`.
 */
export async function publishSwiftArchive(
  { archive, namespace, tag }: {
    archive: string
    namespace: string
    tag: string
  },
) {
  using downloaded = await makeTempDir({ prefix: "swift-artifact-" })
  await builder.downloadArtifacts(archive, downloaded.path)
  // The registry takes a directory with the archive alone in it.
  using release = await makeTempDir({ prefix: "swift-release-" })
  await Deno.rename(
    path.join(downloaded.path, archive),
    path.join(release.path, path.basename(archive)),
  )
  await publishRegistryPackage({
    module: "swift",
    namespace,
    dir: release.path,
    tag,
  })
}

/** An artifact of the Maven repository `namespace`. */
export type MavenArtifact = {
  namespace: string
  group: string
  artifact: string
}

/**
 * Where Gradle's `publishToMavenLocal` leaves a version's files in the
 * repository its `maven.repo.local` names.
 */
function mavenVersionDir(
  repository: string,
  { group, artifact }: MavenArtifact,
  version: string,
): string {
  return path.join(repository, ...group.split("."), artifact, version)
}

/** Publish the version of `artifact` that `repository` holds. */
export async function publishMavenArtifact(
  { artifact, repository, version, tag }: {
    artifact: MavenArtifact
    repository: string
    version: string
    tag: string
  },
) {
  await publishRegistryPackage({
    module: "maven",
    namespace: artifact.namespace,
    dir: mavenVersionDir(repository, artifact, version),
    tag,
  })
}
