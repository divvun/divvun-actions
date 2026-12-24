// deno-lint-ignore-file no-console
import { versions } from "./versions.ts"

type Check = {
  label: string
  pinned: string
  repo: string
  /** Strip a leading 'v' or other prefix from the release tag. Defaults to stripping 'v'. */
  tagToVersion?: (tag: string) => string
  /** Finds the newest version where the repository's latest release does not name it. */
  latest?: () => Promise<string>
}

const defaultStrip = (tag: string) => tag.startsWith("v") ? tag.slice(1) : tag

async function fetchText(url: string, headers: HeadersInit = {}) {
  const res = await fetch(url, { headers })
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
  return await res.text()
}

function githubHeaders(accept: string): HeadersInit {
  const token = Deno.env.get("GITHUB_TOKEN")
  return {
    "Accept": accept,
    ...(token ? { "Authorization": `Bearer ${token}` } : {}),
  }
}

/** The AWS CLI has tags but no releases; its v2 branch names the newest. */
async function latestAwsCli(): Promise<string> {
  const source = await fetchText(
    "https://raw.githubusercontent.com/aws/aws-cli/v2/awscli/__init__.py",
  )
  const version = /^__version__ = '([^']+)'/m.exec(source)?.[1]
  if (!version) throw new Error("no __version__ in awscli/__init__.py")
  return version
}

/** The newest Node.js of the major version that `pinned` is. */
async function latestNode(pinned: string): Promise<string> {
  const line = `v${pinned.split(".")[0]}.`
  const releases = JSON.parse(
    await fetchText("https://nodejs.org/dist/index.json"),
  ) as { version: string }[]
  const newest = releases.find(({ version }) => version.startsWith(line))
  if (!newest) throw new Error(`no ${line}x in nodejs.org's releases`)
  return newest.version.slice(1)
}

const checks: Check[] = [
  {
    label: "lexd",
    pinned: versions.lexd.version,
    repo: "apertium/lexd",
  },
  {
    label: "openbao",
    pinned: versions.openbao,
    repo: "openbao/openbao",
  },
  {
    label: "gh",
    pinned: versions.gh,
    repo: "cli/cli",
  },
  {
    label: "minisign",
    pinned: versions.minisign,
    repo: "jedisct1/minisign",
    tagToVersion: (t) => t,
  },
  {
    label: "just",
    pinned: versions.just,
    repo: "casey/just",
  },
  {
    label: "deno",
    pinned: versions.deno,
    repo: "denoland/deno",
  },
  {
    label: "bun",
    pinned: versions.bun.version,
    repo: "oven-sh/bun",
    // release tags look like `bun-v1.5.0`
    tagToVersion: (t) => t.replace(/^bun-v/, ""),
  },
  {
    label: "b3sum",
    pinned: versions.b3sum,
    repo: "BLAKE3-team/BLAKE3",
  },
  {
    label: "aws-cli",
    pinned: versions.awsCli,
    repo: "aws/aws-cli",
    latest: latestAwsCli,
  },
  {
    label: "nodejs (linux)",
    pinned: versions.nodejs,
    repo: "nodejs/node",
    latest: () => latestNode(versions.nodejs),
  },
  {
    label: "nodejs (windows)",
    pinned: versions.nodeChocoVersion,
    repo: "nodejs/node",
    latest: () => latestNode(versions.nodeChocoVersion),
  },
  {
    label: "chocolatey",
    pinned: versions.chocolatey,
    repo: "chocolatey/choco",
  },
  {
    label: "buildkite-agent",
    pinned: versions.buildkiteAgent,
    repo: "buildkite/agent",
  },
  {
    label: "rust",
    pinned: versions.rust,
    repo: "rust-lang/rust",
    // release tags are bare versions, e.g. `1.98.1`
    tagToVersion: (t) => t,
  },
  {
    label: "rust nightly",
    pinned: versions.rustNightly,
    repo: "rust-lang/rust",
    latest: async () =>
      `nightly-${
        (await fetchText(
          "https://static.rust-lang.org/dist/channel-rust-nightly-date.txt",
        )).trim()
      }`,
  },
  {
    label: "cargo-binstall",
    pinned: versions.cargoBinstall,
    repo: "cargo-bins/cargo-binstall",
  },
  {
    label: "cargo-ndk",
    pinned: versions.cargoNdk,
    repo: "bbqsrc/cargo-ndk",
  },
  {
    label: "cargo-xwin",
    pinned: versions.cargoXwin,
    repo: "rust-cross/cargo-xwin",
  },
  {
    label: "cross",
    pinned: versions.cross,
    repo: "cross-rs/cross",
    // The image has a commit of its main branch, which is far ahead of its
    // newest release.
    latest: () =>
      fetchText(
        "https://api.github.com/repos/cross-rs/cross/commits/HEAD",
        githubHeaders("application/vnd.github.sha"),
      ),
  },
  {
    label: "cmake (windows)",
    pinned: versions.cmake,
    repo: "Kitware/CMake",
  },
  {
    label: "cmake (linux)",
    pinned: versions.cmakeApt,
    repo: "Kitware/CMake",
  },
  {
    label: "ninja",
    pinned: versions.ninja,
    repo: "ninja-build/ninja",
  },
  {
    label: "powershell",
    pinned: versions.powershellCore,
    repo: "PowerShell/PowerShell",
  },
  {
    label: "git-for-windows",
    pinned: versions.gitForWindows,
    repo: "git-for-windows/git",
    // release tags look like `v2.47.1.windows.1` — keep the full thing after 'v'
  },
]

type Result = {
  label: string
  pinned: string
  latest: string
  drift: boolean
  repo: string
  error?: string
}

async function fetchLatest(repo: string): Promise<string> {
  const body = JSON.parse(
    await fetchText(
      `https://api.github.com/repos/${repo}/releases/latest`,
      githubHeaders("application/vnd.github+json"),
    ),
  )
  const tag = body.tag_name as string | undefined
  if (!tag) throw new Error(`no tag_name in response`)
  return tag
}

async function run() {
  const results: Result[] = []
  for (const c of checks) {
    try {
      const latest = c.latest
        ? await c.latest()
        : (c.tagToVersion ?? defaultStrip)(await fetchLatest(c.repo))
      results.push({
        label: c.label,
        pinned: c.pinned,
        latest,
        drift: latest !== c.pinned,
        repo: c.repo,
      })
    } catch (err) {
      results.push({
        label: c.label,
        pinned: c.pinned,
        latest: "?",
        drift: false,
        repo: c.repo,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  /** A commit by its first 12 digits, and a version as it is. */
  const short = (s: string) => /^[0-9a-f]{40}$/.test(s) ? s.slice(0, 12) : s
  const pad = (s: string, n: number) =>
    s + " ".repeat(Math.max(0, n - s.length))
  console.log(
    pad("tool", 20) + pad("pinned", 20) + pad("latest", 20) + "status",
  )
  console.log("─".repeat(80))
  let drifted = 0
  for (const r of results) {
    let status = "ok"
    if (r.error) status = `ERR ${r.error}`
    else if (r.drift) {
      status = `drift → https://github.com/${r.repo}`
      drifted++
    }
    console.log(
      pad(r.label, 20) + pad(short(r.pinned), 20) + pad(short(r.latest), 20) +
        status,
    )
  }
  console.log()
  if (drifted > 0) {
    console.log(
      `${drifted} tool(s) behind. Update in docker/versions.ts and run deno task docker:gen.`,
    )
  } else {
    console.log(`All tracked tools up to date.`)
  }
  if (!Deno.env.get("GITHUB_TOKEN")) {
    console.log(
      `\nHint: export GITHUB_TOKEN to avoid rate limits (60 req/hr unauthenticated).`,
    )
  }
}

if (import.meta.main) {
  await run()
}
