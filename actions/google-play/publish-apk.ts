import * as path from "@std/path"
import * as builder from "~/builder.ts"

/** Google Play's closed testing track. */
const TESTERS_TRACK = "alpha"

/**
 * Publish the release APK of the generated keyboard project `project` to the
 * closed testers alone; it reaches production when someone promotes it in the
 * Play Console. The track is given here, over the one the project's Gradle
 * script sets, because that script is whatever is on the template's `main`.
 */
export async function publishApkToTesters(
  project: string,
  serviceAccountJson: string,
) {
  await builder.exec(path.resolve(project, "gradlew"), [
    "publishApk",
    "--track",
    TESTERS_TRACK,
    "--release-status",
    "completed",
  ], {
    cwd: project,
    env: { ANDROID_PUBLISHER_CREDENTIALS: serviceAccountJson },
  })
}
