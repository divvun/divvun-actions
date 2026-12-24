import type { Tool } from "../lib/image.ts"
import { versions } from "../versions.ts"

/**
 * Bootstrap the buildkite-agent on Windows via the official install.ps1.
 * Adds C:\buildkite-agent\bin to system PATH.
 *
 * The placeholder `BUILDKITE_AGENT_TOKEN` env is required by the install
 * script; real tokens are injected at container start by `update.ps1`.
 */
export function buildkiteAgentWindows(
  opts: { version?: string } = {},
): Tool {
  const version = opts.version ?? versions.buildkiteAgent
  return {
    name: `buildkite-agent@${version}`,
    render: () =>
      [
        `ENV buildkiteAgentToken="XXX"`,
        `ENV BUILDKITE_AGENT_TOKEN="XXX"`,
        ``,
        `RUN Set-ExecutionPolicy Bypass -Scope Process -Force; \\`,
        `    $env:buildkiteAgentVersion = '${version}'; \\`,
        `    iex ((New-Object System.Net.WebClient).DownloadString('https://raw.githubusercontent.com/buildkite/agent/main/install.ps1')); \\`,
        `    setx /M PATH $($Env:PATH + ';C:\\buildkite-agent\\bin');`,
      ].join("\n"),
  }
}
