import type { Tool } from "../lib/image.ts"
import { versions } from "../versions.ts"

/** Install the official AWS CLI v2 bundle. */
export function awsCli(opts: { version?: string } = {}): Tool {
  const version = opts.version ?? versions.awsCli
  return {
    name: `aws-cli@${version}`,
    render: (ctx) => {
      if (ctx.platform === "windows") {
        return `RUN msiexec.exe /i https://awscli.amazonaws.com/AWSCLIV2-${version}.msi /qn`
      }
      return [
        `RUN curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-x86_64-${version}.zip" -o "awscliv2.zip" && \\`,
        `    unzip awscliv2.zip && \\`,
        `    ./aws/install && \\`,
        `    rm awscliv2.zip`,
      ].join("\n")
    },
  }
}
