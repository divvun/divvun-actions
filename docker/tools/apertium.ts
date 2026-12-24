import type { Tool } from "../lib/image.ts"
import { assetGrepPattern } from "../../util/asset_name.ts"
import { recordInstalledTool } from "../../util/image_manifest.ts"

const REPO = "divvun/apertium-build"
const RELEASE_TAG = "dev-latest"
const TARGET = "x86_64-unknown-linux-gnu"
const TOOLS = ["lttoolbox", "lexd", "apertium", "apertium-lex-tools"]

/**
 * Bump to pull newer builds of Apertium's tools into the image: Docker reuses
 * the cached layer until the RUN below changes.
 */
const REFRESH = "2026-12-24"

/**
 * Install Apertium's tools from divvun/apertium-build `dev-latest`, whose
 * pipeline is pipelines/apertium-build. lang-hil and lang-kek write their
 * lexicons for lexd, and lang-gag and the lang-*-x-ext-apertium repositories
 * build Apertium's language data. They go in /usr/local, where configure,
 * aclocal and pkg-config look.
 */
export function apertium(): Tool {
  return {
    name: `Apertium's tools (${RELEASE_TAG} @ ${REFRESH})`,
    render: (ctx) => {
      if (ctx.platform !== "ubuntu") {
        throw new Error(
          `apertium tool: only the ubuntu image is wired up, not "${ctx.platform}"`,
        )
      }
      const installs = TOOLS.flatMap((name) => [
        `    URL=$(grep -oE '"browser_download_url"[[:space:]]*:[[:space:]]*"https://[^"]*/${
          assetGrepPattern(name, TARGET, "tgz")
        }"' /tmp/release.json | head -1 | sed -E 's/.*"(https:[^"]+)"$/\\1/') && \\`,
        `    test -n "$URL" || { echo 'no ${name} asset for ${TARGET} on ${RELEASE_TAG}' >&2; exit 1; } && \\`,
        `    echo "installing $URL" && \\`,
        recordInstalledTool(name),
        `    curl -fsSL "$URL" | tar -xzf - -C / --no-same-owner --no-overwrite-dir && \\`,
      ])
      return [
        `RUN set -eu && \\`,
        `    echo 'apertium-build ${RELEASE_TAG} refresh: ${REFRESH}' && \\`,
        `    curl -fsSL https://api.github.com/repos/${REPO}/releases/tags/${RELEASE_TAG} -o /tmp/release.json && \\`,
        ...installs,
        `    rm /tmp/release.json && \\`,
        // Ubuntu's aclocal looks in /usr/share/aclocal alone, unless told.
        `    echo /usr/local/share/aclocal > /usr/share/aclocal/dirlist && \\`,
        `    lexd --version`,
      ].join("\n")
    },
  }
}
