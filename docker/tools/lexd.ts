import type { Tool } from "../lib/image.ts"
import { versions } from "../versions.ts"

/**
 * Build Apertium's lexd from its release. lang-hil and lang-kek write their
 * lexicons for it, and their configure looks for it on PATH. It is linked to
 * Ubuntu's lttoolbox and ICU, so it is built with Ubuntu's compiler.
 */
export function lexd(): Tool {
  const { version, sha256 } = versions.lexd
  return {
    name: `lexd@${version}`,
    render: (ctx) => {
      if (ctx.platform !== "ubuntu") {
        throw new Error(
          `lexd tool: only the ubuntu image is wired up, not "${ctx.platform}"`,
        )
      }
      return [
        `RUN curl -fsSL "https://github.com/apertium/lexd/releases/download/v${version}/lexd-${version}.tar.bz2" -o /tmp/lexd.tar.bz2 && \\`,
        `    echo "${sha256}  /tmp/lexd.tar.bz2" | sha256sum -c - && \\`,
        `    tar -xf /tmp/lexd.tar.bz2 -C /tmp && \\`,
        `    cd /tmp/lexd-${version} && \\`,
        `    autoreconf -fi && \\`,
        `    ./configure CXX=g++ && \\`,
        `    make -j"$(nproc)" install && \\`,
        `    cd / && \\`,
        `    rm -r /tmp/lexd.tar.bz2 /tmp/lexd-${version} && \\`,
        `    lexd --version`,
      ].join("\n")
    },
  }
}
