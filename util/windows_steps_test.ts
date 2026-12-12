import { deepStrictEqual } from "node:assert/strict"
import type { BuildkitePipeline } from "~/builder/pipeline.ts"
import {
  failWindowsStepsOnError,
  WINDOWS_LINE_GUARD,
} from "~/util/windows_steps.ts"

Deno.test("every line of a Windows step fails the step when it fails", () => {
  const pipeline: BuildkitePipeline = {
    steps: [
      {
        key: "linux",
        command: ["cargo build", "upload"],
        agents: { queue: "linux" },
      },
      {
        group: "windows",
        steps: [{
          key: "windows",
          command: ["cargo build", "upload"],
          agents: { queue: "windows" },
        }],
      },
      { key: "one-line", command: "cargo test", agents: ["queue=windows"] },
      { wait: null },
    ],
  }

  deepStrictEqual(failWindowsStepsOnError(pipeline), {
    steps: [
      {
        key: "linux",
        command: ["cargo build", "upload"],
        agents: { queue: "linux" },
      },
      {
        group: "windows",
        steps: [{
          key: "windows",
          command: [
            `cargo build${WINDOWS_LINE_GUARD}`,
            `upload${WINDOWS_LINE_GUARD}`,
          ],
          agents: { queue: "windows" },
        }],
      },
      {
        key: "one-line",
        command: [`cargo test${WINDOWS_LINE_GUARD}`],
        agents: ["queue=windows"],
      },
      { wait: null },
    ],
  })

  const guarded = failWindowsStepsOnError(pipeline)
  deepStrictEqual(failWindowsStepsOnError(guarded), guarded)
})
