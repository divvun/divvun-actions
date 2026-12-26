import type { Tool } from "../lib/image.ts"
import { assetGlob, assetGrepPattern } from "../../util/asset_name.ts"
import { recordInstalledTool } from "../../util/image_manifest.ts"

const REPO = "bbqsrc/box"
const RELEASE_TAG = "dev-latest"
const TARGET = "x86_64-unknown-linux-musl"

/** Bump to pull a newer `dev-latest` build into the image. */
const REFRESH = "2026-12-26"

/**
 * Install the box archive CLI from the rolling `dev-latest` release on
 * bbqsrc/box, which packs generated TTS bundles and .pkt.box packages.
 * `createPktBox` needs `box create --attr`.
 *
 * The musl build is static, so it runs on the Ubuntu image without compiling
 * inside the Dockerfile.
 */
export function box(): Tool {
  return {
    name: `box (${RELEASE_TAG} @ ${REFRESH})`,
    render: (ctx) => {
      if (ctx.platform !== "ubuntu") {
        throw new Error(
          `box: only the ubuntu image is configured; current platform is "${ctx.platform}"`,
        )
      }
      return [
        `RUN set -eu && \\`,
        `    echo 'box ${RELEASE_TAG} refresh: ${REFRESH}' && \\`,
        `    URL=$(curl -fsSL https://api.github.com/repos/${REPO}/releases/tags/${RELEASE_TAG} \\`,
        `          | grep -oE '"browser_download_url"[[:space:]]*:[[:space:]]*"https://[^"]*${
          assetGrepPattern("box", TARGET, "tgz")
        }"' \\`,
        `          | head -1 \\`,
        `          | sed -E 's/.*"(https:[^"]+)"$/\\1/') && \\`,
        `    test -n "$URL" || { echo 'no box asset for ${TARGET} on ${RELEASE_TAG}' >&2; exit 1; } && \\`,
        `    echo "installing $URL" && \\`,
        recordInstalledTool("box"),
        `    curl -fsSL "$URL" -o /tmp/box.tgz && \\`,
        `    tar -xf /tmp/box.tgz -C /tmp && \\`,
        `    install -m 755 /tmp/${
          assetGlob("box", TARGET)
        }/box /usr/local/bin/box && \\`,
        `    rm -rf /tmp/box.tgz /tmp/${assetGlob("box", TARGET)} && \\`,
        `    box --version`,
      ].join("\n")
    },
  }
}
