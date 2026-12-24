import type { Tool } from "../lib/image.ts"
import { versions } from "../versions.ts"

/** Install the prebuilt b3sum binary (linux x64). */
export function b3sum(opts: { version?: string } = {}): Tool {
  const version = opts.version ?? versions.b3sum
  return {
    name: `b3sum@${version}`,
    render: () =>
      [
        `RUN curl -fsSL "https://github.com/BLAKE3-team/BLAKE3/releases/download/${version}/b3sum_linux_x64_bin" -o /usr/local/bin/b3sum && \\`,
        `    chmod +x /usr/local/bin/b3sum`,
      ].join("\n"),
  }
}
