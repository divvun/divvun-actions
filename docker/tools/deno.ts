import type { Tool } from "../lib/image.ts"
import { versions } from "../versions.ts"

/**
 * Install Deno.
 *
 * - linux (ubuntu): official install.sh
 * - alpine: uses the `deno` apk package instead — do NOT use this tool for alpine
 * - windows: install.ps1, which takes the version from `$v`
 */
export function deno(opts: { version?: string } = {}): Tool {
  const version = opts.version ?? versions.deno
  return {
    name: `deno@${version}`,
    render: (ctx) => {
      if (ctx.platform === "alpine") {
        throw new Error(
          "deno() tool is not needed on alpine — use the `deno` apk package instead",
        )
      }
      if (ctx.platform === "windows") {
        return `RUN $v = '${version}' ; irm https://deno.land/install.ps1 | iex`
      }
      return `RUN curl -fsSL https://deno.land/install.sh | bash -s -- -y v${version}`
    },
  }
}
