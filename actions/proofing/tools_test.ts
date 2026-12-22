import { rejects } from "node:assert/strict"
import * as path from "@std/path"
import { makeTempDir } from "~/util/temp.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:giellalt/lang-sme.git")
Deno.env.delete("BUILDKITE_PLUGINS")
const { requireProofingTools } = await import("./tools.ts")

// Stand-ins on PATH for the tools of an agent.
Deno.test({
  name: "tools too old for the .drbs are refused, by name",
  ignore: Deno.build.os === "windows",
  fn: async () => {
    using bin = await makeTempDir({ prefix: "proofing-tools-test-" })
    const oldPath = Deno.env.get("PATH")!
    Deno.env.set("PATH", `${bin.path}:${oldPath}`)
    const agent = async (hfst: string, cg3: string, bindings: string) => {
      const tools = {
        "hfst": `echo "Divvun HFST v0.1.0 (${hfst}, 0b367bc)"`,
        "vislcg3": `echo "Divvun CG-3 Disambiguator v0.5.0 (${cg3} d4d42e7)"`,
        "divvun-runtime": `if [ "$1" = sync ]; then
  mkdir "$2/.divvun-rt" && echo "${bindings}" > "$2/.divvun-rt/divvun.ts"
else
  echo "Divvun Runtime v0.4.0 (2026-12-22, 388807a)"
fi`,
      }
      for (const [tool, script] of Object.entries(tools)) {
        await Deno.writeTextFile(
          path.join(bin.path, tool),
          `#!/bin/sh\n${script}\n`,
          { mode: 0o755 },
        )
      }
    }
    const current = "check_first?: boolean;"
    try {
      await agent("2026-12-04", "2026-12-16", current)
      await requireProofingTools()
      await agent("2026-10-05", "2026-12-16", current)
      await rejects(requireProofingTools(), /This agent's hfst is too old/)
      await agent("2026-12-04", "2026-12-08", current)
      await rejects(requireProofingTools(), /This agent's cg3 is too old/)
      await agent("2026-12-04", "2026-12-16", "config?: SpellerConfig;")
      await rejects(
        requireProofingTools(),
        /divvun-runtime is too old.*rebuild the agent images/,
      )
    } finally {
      Deno.env.set("PATH", oldPath)
    }
  },
})
