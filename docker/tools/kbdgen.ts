import type { Tool } from "../lib/image.ts"
import { assetTarget } from "../../util/asset_name.ts"
import { recordInstalledTool } from "../../util/image_manifest.ts"

const REPO = "divvun/kbdgen"

/**
 * The last build of kbdgen's `v4` branch that gives phone keyboards .bhfst
 * spellers, as the Divvun Keyboards app reads them. Its assets are never
 * replaced, unlike those of `v4-latest`, whose kbdgen names proofing packages:
 * only the Dev Keyboards app is built with that (actions/keyboard/kbdgen.ts).
 * macos-image-templates has the same tag for the macOS agents: change the two
 * together.
 */
const RELEASE_TAG = "bhfst-spellers"
const TARGET = "x86_64-unknown-linux-gnu"

/**
 * Install kbdgen v4 from RELEASE_TAG, as on the macOS agents. Its assets are
 * the bare binaries. Only the Android keyboard builds run it: the Windows ones
 * fetch theirs (actions/keyboard/build/toolchain.ts).
 */
export function kbdgen(): Tool {
  return {
    name: `kbdgen (${RELEASE_TAG})`,
    render: (ctx) => {
      if (ctx.platform !== "ubuntu") {
        throw new Error(
          `kbdgen tool: only the ubuntu image installs it, not "${ctx.platform}"`,
        )
      }
      // grep instead of jq so we don't add a dependency just for this.
      return [
        `RUN set -eu && \\`,
        `    URL=$(curl -fsSL https://api.github.com/repos/${REPO}/releases/tags/${RELEASE_TAG} \\`,
        `          | grep -oE '"browser_download_url"[[:space:]]*:[[:space:]]*"https://[^"]*/kbdgen_${
          assetTarget(TARGET)
        }_[^"]*"' \\`,
        `          | head -1 \\`,
        `          | sed -E 's/.*"(https:[^"]+)"$/\\1/') && \\`,
        `    test -n "$URL" || { echo 'no kbdgen asset for ${TARGET} on ${RELEASE_TAG}' >&2; exit 1; } && \\`,
        `    echo "installing $URL" && \\`,
        recordInstalledTool("kbdgen"),
        `    curl -fsSL "$URL" -o /tmp/kbdgen && \\`,
        `    install -m 755 /tmp/kbdgen /usr/local/bin/kbdgen && \\`,
        `    rm /tmp/kbdgen && \\`,
        `    kbdgen --version`,
      ].join("\n")
    },
  }
}
