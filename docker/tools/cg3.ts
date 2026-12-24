import type { Tool } from "../lib/image.ts"
import { assetGlob, assetGrepPattern } from "../../util/asset_name.ts"
import { recordInstalledTool } from "../../util/image_manifest.ts"

const REPO = "divvun/cg3-rs"
const RELEASE_TAG = "dev-latest"
const TARGET = "x86_64-unknown-linux-musl"
const PREFIX = "/opt/divvun/bin"

/**
 * Bump to pull a newer `dev-latest` build into the image.
 *
 * The RUN below is otherwise byte-identical from one generation to the next,
 * so Docker reuses the cached layer forever and the image keeps whichever
 * binaries it happened to fetch first, no matter how far `dev-latest` has
 * moved. This token is echoed inside the RUN so changing it is a cache miss.
 */
const REFRESH = "2026-12-24 (2)"

/**
 * Install the Rust cg3 tools from the rolling `dev-latest` release on
 * divvun/cg3-rs: vislcg3, cg-comp, cg-proc, cg-conv, cg-relabel, cg-mwesplit.
 *
 * In /opt/divvun/bin and off PATH: a step that wants it puts that first on
 * PATH itself, as `useRustToolchain` in actions/lang/common.ts does.
 *
 * dev-latest asset names embed a -dev.<timestamp>+build.<n> suffix so we
 * resolve the URL through the GitHub API rather than guessing it. The archive
 * is flat, so everything in it lands in the prefix. The musl build is static,
 * so it also runs on the glibc image.
 */
export function cg3(opts: { prefix?: string } = {}): Tool {
  const prefix = opts.prefix ?? PREFIX

  return {
    name: `cg3 (${RELEASE_TAG} @ ${REFRESH}, ${prefix}, off PATH)`,
    render: (ctx) => {
      if (ctx.platform === "windows") {
        throw new Error(
          `cg3 tool: only the linux/alpine images are wired up; ` +
            `current platform is "${ctx.platform}"`,
        )
      }

      // grep instead of jq so we don't add a dependency just for this.
      return [
        `RUN set -eu && \\`,
        `    echo 'cg3 ${RELEASE_TAG} refresh: ${REFRESH}' && \\`,
        `    URL=$(curl -fsSL https://api.github.com/repos/${REPO}/releases/tags/${RELEASE_TAG} \\`,
        `          | grep -oE '"browser_download_url"[[:space:]]*:[[:space:]]*"https://[^"]*${
          assetGrepPattern("cg3", TARGET, "tgz")
        }"' \\`,
        `          | head -1 \\`,
        `          | sed -E 's/.*"(https:[^"]+)"$/\\1/') && \\`,
        `    test -n "$URL" || { echo 'no cg3 asset for ${TARGET} on ${RELEASE_TAG}' >&2; exit 1; } && \\`,
        `    echo "installing $URL" && \\`,
        recordInstalledTool("cg3"),
        `    curl -fsSL "$URL" -o /tmp/cg3.tgz && \\`,
        `    tar -xf /tmp/cg3.tgz -C /tmp && \\`,
        `    install -d ${prefix} && \\`,
        `    install -D -m 644 -t /usr/local/lib/pkgconfig /tmp/${
          assetGlob("cg3", TARGET)
        }/cg3.pc && \\`,
        `    rm /tmp/${assetGlob("cg3", TARGET)}/cg3.pc && \\`,
        `    install -m 755 /tmp/${
          assetGlob("cg3", TARGET)
        }/* ${prefix}/ && \\`,
        `    test -x ${prefix}/vislcg3 || { echo 'cg3 archive is missing vislcg3' >&2; exit 1; } && \\`,
        `    rm -rf /tmp/cg3.tgz /tmp/${assetGlob("cg3", TARGET)}`,
      ].join("\n")
    },
  }
}
