import type {
  Agents,
  BuildkitePipeline,
  CommandStep,
  Step,
} from "~/builder/pipeline.ts"

/**
 * Appended to each command line of a step on a Windows agent. The agents run
 * a step's lines as one `pwsh -Command` script, which runs on past a failed
 * native command and exits by the last line alone: a failed `cargo build`
 * followed by an artifact upload that finds nothing passed. `$?` is false
 * when the line's last command failed, native or cmdlet. `$$` is Buildkite's
 * escape for `$`.
 */
export const WINDOWS_LINE_GUARD = "; if (-not $$?) { exit 1 }"

function isWindowsAgent(agents: Agents | undefined): boolean {
  if (agents == null) return false
  if (Array.isArray(agents)) {
    return agents.some((rule) => /^queue=windows/.test(rule))
  }
  return agents.queue?.startsWith("windows") ?? false
}

function guardStep(step: Step): Step {
  if ("group" in step) {
    return { ...step, steps: step.steps.map(guardStep) }
  }
  if (!("command" in step) || step.command == null) return step
  if (!isWindowsAgent((step as CommandStep).agents)) return step
  const lines = typeof step.command === "string" ? [step.command] : step.command
  return {
    ...step,
    command: lines.map((line) =>
      line.trimEnd().endsWith(WINDOWS_LINE_GUARD)
        ? line
        : `${line}${WINDOWS_LINE_GUARD}`
    ),
  }
}

/** Fail every Windows step at the first command line that fails. */
export function failWindowsStepsOnError(
  pipeline: BuildkitePipeline,
): BuildkitePipeline {
  return { ...pipeline, steps: pipeline.steps.map(guardStep) }
}
