import * as builder from "~/builder.ts"
import logger from "~/util/log.ts"
import { makeTempDir } from "~/util/temp.ts"

const COMMIT_AUTHOR_NAME = "divvun-actions"
const COMMIT_AUTHOR_EMAIL = "divvun-actions@users.noreply.github.com"

/** How many times a push may lose to somebody else's before the job fails. */
const PUSH_ATTEMPTS = 5

export type Change = {
  /** What to commit, as paths within the repository. */
  paths: string[]
  message: string
}

/**
 * Commit what `change` does in a clone of `repository`, and push it to its
 * default branch, with the SSH key the agent has. `change` returns null for
 * nothing to commit. Returns the pushed commit, or null if there was none.
 *
 * A push is refused when another build or a person pushed since the clone, so
 * each attempt makes the change again in a fresh one.
 */
export async function pushChange(
  repository: string,
  change: (clone: string) => Promise<Change | null>,
): Promise<string | null> {
  const name = repository.replace(/^.*\//, "").replace(/\.git$/, "")
  for (let attempt = 1;; attempt++) {
    const { commit, refused } = await tryPushChange(repository, change)
    if (refused == null) return commit
    if (attempt === PUSH_ATTEMPTS) {
      throw new Error(`Could not push to ${name}: ${refused}`)
    }
    logger.warning(`${name} refused the push, trying again: ${refused}`)
  }
}

/** `refused` is why git refused the push, else null. */
async function tryPushChange(
  repository: string,
  change: (clone: string) => Promise<Change | null>,
): Promise<{ commit: string | null; refused: string | null }> {
  await using tempDir = await makeTempDir({ prefix: "push-change-" })
  const clone = `${tempDir.path}/clone`
  const git = (...args: string[]) => builder.exec("git", args, { cwd: clone })

  await builder.exec("git", ["clone", "--depth", "1", repository, clone])

  const changed = await change(clone)
  if (changed == null) return { commit: null, refused: null }

  await git("add", "--", ...changed.paths)
  const diff = await builder.output("git", ["diff", "--cached", "--quiet"], {
    cwd: clone,
  })
  if (diff.status.code === 0) return { commit: null, refused: null }
  if (diff.status.code !== 1) {
    throw new Error(`git diff --cached --quiet failed: ${diff.stderr}`)
  }

  await git("config", "user.name", COMMIT_AUTHOR_NAME)
  await git("config", "user.email", COMMIT_AUTHOR_EMAIL)
  await git("commit", "-m", changed.message)
  const push = await builder.output("git", ["push", "origin", "HEAD"], {
    cwd: clone,
  })
  if (!push.status.success) {
    return { commit: null, refused: push.stderr.trim() }
  }
  const head = await builder.output("git", ["rev-parse", "HEAD"], {
    cwd: clone,
  })
  return { commit: head.stdout.trim(), refused: null }
}
