import { parseArgs } from "@std/cli/parse-args"
import { pooledMap } from "@std/async/pool"
import { requiredArgs } from "./utils.ts"
import {
  deleteGithubRelease,
  hasGrammar,
  isDevLatestRelease,
  listGithubReleases,
  listGithubRepos,
} from "./github-client.ts"
import { listBuildkitePipelines } from "./buildkite-client.ts"
import { getStatus, syncAndFix, writeStatusJson } from "./core.ts"
import { prettyPrintSyncResults } from "./formatters.ts"
import { parseReleasesByPackage } from "./release-parser.ts"
import type { PackageChannels, SyncGithubProps } from "./types.ts"
import logger from "~/util/log.ts"

function showHelp() {
  logger.info(`
Sync GitHub repositories with Buildkite pipelines

USAGE:
  deno run services/sync-github/cli.ts <COMMAND> [OPTIONS]

COMMANDS:
  status              Check sync status without making changes
  sync                Full sync with auto-fixes
  list-repos          List all GitHub repositories
  list-pipelines      List all Buildkite pipelines
  clear-dev-releases  Delete all dev-latest releases across all repos
  help                Show this help message

OPTIONS:
  --bk-key <key>         Buildkite API key (required for most commands)
  --bk-org <org>         Buildkite organization name (required for most commands)
  --gh-key <key>         GitHub API key (required for most commands)
  --gh-orgs <orgs>       Comma-separated list of GitHub orgs (required for most commands)
  --repo <owner/name>    Limit status/sync to one repo; comma-separated names are accepted
  --output <path>        Write status.json to specified path (optional, for status command)
  --dry-run              Preview changes without making them (for sync/clear-dev-releases)

EXAMPLES:
  # Check sync status (read-only)
  deno run services/sync-github/cli.ts status \\
    --bk-key=\${BK_TOKEN} --bk-org=divvun \\
    --gh-key=\${GH_TOKEN} --gh-orgs=divvun,giellalt

  # Check status and write status.json
  deno run services/sync-github/cli.ts status \\
    --bk-key=\${BK_TOKEN} --bk-org=divvun \\
    --gh-key=\${GH_TOKEN} --gh-orgs=divvun,giellalt \\
    --output=status.json

  # Full sync with auto-fixes
  deno run services/sync-github/cli.ts sync \\
    --bk-key=\${BK_TOKEN} --bk-org=divvun \\
    --gh-key=\${GH_TOKEN} --gh-orgs=divvun,giellalt

  # Sync only one repository
  deno run services/sync-github/cli.ts sync \\
    --bk-key=\${BK_TOKEN} --bk-org=divvun \\
    --gh-key=\${GH_TOKEN} --gh-orgs=divvun \\
    --repo=divvun/keyboard-viewer

  # Preview fixes for one repository
  deno run services/sync-github/cli.ts sync \\
    --bk-key=\${BK_TOKEN} --bk-org=divvun \\
    --gh-key=\${GH_TOKEN} --gh-orgs=divvun \\
    --repo=divvun/keyboard-viewer --dry-run

  # List GitHub repositories
  deno run services/sync-github/cli.ts list-repos \\
    --gh-key=\${GH_TOKEN} --gh-orgs=divvun,giellalt

  # List Buildkite pipelines
  deno run services/sync-github/cli.ts list-pipelines \\
    --bk-key=\${BK_TOKEN} --bk-org=divvun

  # Preview dev-latest releases that would be deleted
  deno run services/sync-github/cli.ts clear-dev-releases \\
    --gh-key=\${GH_TOKEN} --gh-orgs=divvun,giellalt --dry-run

  # Delete all dev-latest releases
  deno run services/sync-github/cli.ts clear-dev-releases \\
    --gh-key=\${GH_TOKEN} --gh-orgs=divvun,giellalt
`)
}

function parseRepoNames(value: unknown): string[] | undefined {
  if (typeof value !== "string") return undefined

  const repoNames = value.split(",").map((repoName) => repoName.trim()).filter(
    (repoName) => repoName.length > 0,
  )

  return repoNames.length > 0 ? repoNames : undefined
}

if (import.meta.main) {
  const args = parseArgs(Deno.args, {
    string: ["bk-key", "bk-org", "gh-key", "gh-orgs", "repo", "output"],
    boolean: ["help", "dry-run"],
  })

  const command = args._[0] as string
  const validCommands = [
    "status",
    "sync",
    "list-repos",
    "list-pipelines",
    "clear-dev-releases",
    "help",
  ]

  if (
    !command || !validCommands.includes(command) || args.help ||
    command === "help"
  ) {
    showHelp()
    Deno.exit(command === "help" ? 0 : 1)
  }

  const props: SyncGithubProps = {
    buildkite: {
      apiKey: args["bk-key"],
      orgName: args["bk-org"],
    },
    github: {
      apiKey: args["gh-key"],
      repoNames: parseRepoNames(args["repo"]),
      orgs: args["gh-orgs"]?.split(",").map((org) => ({
        name: org,
      })),
    },
  }

  switch (command) {
    case "status": {
      requiredArgs(["bk-key", "bk-org", "gh-key", "gh-orgs"], args)
      const results = await getStatus(props)
      prettyPrintSyncResults(results)

      if (args.output) {
        const githubProps = props.github as Required<SyncGithubProps["github"]>
        const releasesByRepo: Record<string, Record<string, PackageChannels>> =
          {}

        logger.info("\n🔍 Fetching releases for status.json...")
        for await (
          const { repoName, packages } of pooledMap(
            5,
            results,
            async (result) => {
              logger.info(`🔍 Checking releases for ${result.repoName}...`)
              try {
                const releases = await listGithubReleases(
                  githubProps,
                  result.repoName,
                )
                const packages = parseReleasesByPackage(releases)
                return { repoName: result.repoName, packages }
              } catch (error) {
                logger.warning(
                  `⚠️ Could not fetch releases for ${result.repoName}: ${error}`,
                )
                return { repoName: result.repoName, packages: {} }
              }
            },
          )
        ) {
          releasesByRepo[repoName] = packages
        }

        logger.info("\n🔍 Checking which languages have grammar...")
        const grammarByRepo: Record<string, boolean> = {}
        const languages = results.filter(({ repoName }) =>
          /\/lang-/.test(repoName)
        )
        for await (
          const [repoName, grammar] of pooledMap(
            5,
            languages,
            async ({ repoName }) => {
              const grammar = await hasGrammar(githubProps, repoName).catch(
                (error) => {
                  logger.warning(`⚠️ ${error}`)
                },
              )
              return [repoName, grammar] as const
            },
          )
        ) {
          if (grammar != null) grammarByRepo[repoName] = grammar
        }

        await writeStatusJson(
          results,
          releasesByRepo,
          grammarByRepo,
          args.output,
        )
      }
      break
    }

    case "sync": {
      requiredArgs(["bk-key", "bk-org", "gh-key", "gh-orgs"], args)
      await syncAndFix(props, { dryRun: args["dry-run"] })
      break
    }

    case "list-repos": {
      requiredArgs(["gh-key", "gh-orgs"], args)
      const githubProps = props.github as Required<SyncGithubProps["github"]>
      const repos = await listGithubRepos(githubProps)
      logger.info(`\n📦 Found ${repos.length} repositories:\n`)
      for (const repo of repos) {
        logger.info(`  📁 ${repo.name}`)
        if (repo.description) {
          logger.info(`     ${repo.description}`)
        }
        if (repo.topics.length > 0) {
          logger.info(`     🏷️  ${repo.topics.join(", ")}`)
        }
        logger.info()
      }
      break
    }

    case "list-pipelines": {
      requiredArgs(["bk-key", "bk-org"], args)
      const buildkiteProps = props.buildkite as Required<
        SyncGithubProps["buildkite"]
      >
      const pipelines = await listBuildkitePipelines(buildkiteProps)
      logger.info(`\n🔧 Found ${pipelines.length} pipelines:\n`)
      for (const pipeline of pipelines) {
        logger.info(`  🔨 ${pipeline.name} (${pipeline.slug})`)
        logger.info(`     ${pipeline.url}`)
        if (pipeline.tags.length > 0) {
          logger.info(`     🏷️  ${pipeline.tags.join(", ")}`)
        }
        logger.info()
      }
      break
    }

    case "clear-dev-releases": {
      requiredArgs(["gh-key", "gh-orgs"], args)
      const githubProps = props.github as Required<SyncGithubProps["github"]>
      const dryRun = args["dry-run"]

      logger.info(
        `\n${dryRun ? "[DRY RUN] " : ""}Clearing dev-latest releases...\n`,
      )

      const repos = await listGithubRepos(githubProps)
      logger.info(`Found ${repos.length} repositories to check\n`)

      let totalDeleted = 0
      let totalFound = 0

      for await (
        const { repoName, releases, deleted } of pooledMap(
          5,
          repos,
          async (repo) => {
            try {
              const releases = await listGithubReleases(githubProps, repo.name)
              const devReleases = releases.filter((r) =>
                isDevLatestRelease(r.tag_name)
              )

              if (devReleases.length === 0) {
                return { repoName: repo.name, releases: [], deleted: 0 }
              }

              if (!dryRun) {
                for (const release of devReleases) {
                  await deleteGithubRelease(githubProps, repo.name, release.id)
                }
              }

              return {
                repoName: repo.name,
                releases: devReleases,
                deleted: devReleases.length,
              }
            } catch (error) {
              logger.warning(
                `  Warning: Could not process ${repo.name}: ${error}`,
              )
              return { repoName: repo.name, releases: [], deleted: 0 }
            }
          },
        )
      ) {
        if (releases.length > 0) {
          logger.info(`${repoName}:`)
          for (const release of releases) {
            logger.info(
              `  ${
                dryRun ? "[would delete]" : "[deleted]"
              } ${release.tag_name}`,
            )
          }
          totalFound += releases.length
          totalDeleted += deleted
        }
      }

      logger.info(`\n${dryRun ? "[DRY RUN] " : ""}Summary:`)
      logger.info(`  Total dev-latest releases found: ${totalFound}`)
      if (!dryRun) {
        logger.info(`  Total releases deleted: ${totalDeleted}`)
      } else {
        logger.info(`  Run without --dry-run to delete these releases`)
      }
      break
    }

    default: {
      logger.error(`Unknown command: ${command}`)
      showHelp()
      Deno.exit(1)
    }
  }
}
