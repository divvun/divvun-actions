import type { Tool } from "../lib/image.ts"
import { versions } from "../versions.ts"

/**
 * Install Bun, which the JavaScript suites of divvunspell's, hfst-rs's and
 * cg3-rs's npm packages run under beside Node and Deno. The baseline build
 * needs no AVX2, without which the ordinary one does not start.
 */
export function bun(): Tool {
  const { version, sha256 } = versions.bun
  const name = "bun-linux-x64-baseline"
  return {
    name: `bun@${version}`,
    render: (ctx) => {
      if (ctx.platform !== "ubuntu") {
        throw new Error(
          `bun tool: only the ubuntu image is wired up, not "${ctx.platform}"`,
        )
      }
      return [
        `RUN curl -fsSL "https://github.com/oven-sh/bun/releases/download/bun-v${version}/${name}.zip" -o /tmp/bun.zip && \\`,
        `    echo "${sha256}  /tmp/bun.zip" | sha256sum -c - && \\`,
        `    unzip -q /tmp/bun.zip -d /tmp && \\`,
        `    install -m 755 /tmp/${name}/bun /usr/local/bin/bun && \\`,
        `    rm -r /tmp/bun.zip /tmp/${name} && \\`,
        `    bun --version`,
      ].join("\n")
    },
  }
}
