import * as fs from "@std/fs"
import * as path from "@std/path"
import * as builder from "~/builder.ts"
import {
  downloadCompressedArtifacts,
  uploadCompressedArtifacts,
} from "~/util/compressed_artifact.ts"
import { globFiles } from "~/util/glob.ts"
import logger from "~/util/log.ts"
import { BuildProps } from "../../pipelines/lang/mod.ts"
import {
  downloadAndRestoreDependencySnapshot,
  setupLangToolchain,
} from "./common.ts"

/**
 * Build the teaksta (Konteaksta) divvun-runtime bundle for a language.
 *
 * The recipe is not this action's to own: it lives in the language repo, at
 * `tools/teaksta/{pipeline.ts, assemble-assets.sh}`. This action's job is to
 * put the inputs that script expects in place on a CI agent and then run it.
 *
 * What the script needs, and where each piece comes from:
 *
 * - `GRAMMAR_DIR` (also passed as `ZCHECK_DIR` for backwards compatibility) —
 *   the tokeniser (`tokeniser-gramcheck-gt-desc.pmhfst`), the whitespace
 *   analyser (`analyser-gt-whitespace.hfst`) and the MWE disambiguator
 *   (`mwe-dis.bin`). Locally the script reads these out of an unpacked
 *   grammar-checker bundle, because building the pmhfst needs the full hfst
 *   toolchain. On CI the grammar-build step has already produced the `.drb`
 *   bundle (`build/tools/grammarcheckers/*.drb`, a Box archive whose FSTs are
 *   already DHFST-packed) and uploaded it, so this action downloads it and
 *   extracts those three files with `box extract` rather than repeating a
 *   whole giella build. That is why the pipeline step depends on
 *   `grammar-build`.
 * - `$LANG_SME/src/cg3` and `$SHARED_SMI/src/cg3` — the CG grammar sources the
 *   script flattens (CG-3 `INCLUDE` is textual inclusion, and the runtime
 *   resolves it against the loader's cwd, which inside a .drb is not the asset
 *   store). The language's own sources are in the checkout; the shared
 *   sibling comes from the lang-deps step's dependency snapshot, since
 *   configure.ac declares it via `gt_USE_SHARED`.
 *
 * With `assets/` assembled, `divvun-runtime bundle` packages it against
 * `pipeline.ts` into `bundle.drb`.
 */

const TEAKSTA_DIR = "tools/teaksta"
const ASSEMBLE_SCRIPT = "assemble-assets.sh"
const BUNDLE_FILE = "bundle.drb"
const GRAMMAR_DRB_GLOB = "build/tools/grammarcheckers/*.drb"

/** The three model files the assemble script copies out of the grammar bundle. */
const REQUIRED_GRAMMAR_FILES = [
  "tokeniser-gramcheck-gt-desc.pmhfst",
  "analyser-gt-whitespace.hfst",
  "mwe-dis.bin",
]

export type Output = {
  teakstaBundlePath: string
}

async function run(cmd: string, args: string[], options?: {
  cwd?: string
  env?: Record<string, string>
}) {
  logger.info(`$ ${cmd} ${args.join(" ")}`)
  await builder.exec(cmd, args, options)
}

/**
 * Download the grammar-build step's `.drb` and extract the three model files
 * teaksta needs.
 */
async function unpackGrammarDrb(): Promise<string> {
  await downloadCompressedArtifacts(GRAMMAR_DRB_GLOB)

  const drbs = await globFiles(GRAMMAR_DRB_GLOB)
  if (drbs.length === 0) {
    throw new Error(
      "No grammar .drb found; the teaksta bundle build needs the grammar-build " +
        "step's output for the tokeniser, whitespace analyser and mwe-dis",
    )
  }
  if (drbs.length > 1) {
    throw new Error(
      `Expected exactly one grammar .drb, found ${drbs.length}: ${
        drbs.join(", ")
      }`,
    )
  }

  const grammarDir = path.join(Deno.cwd(), "build", "teaksta-grammar")
  await fs.ensureDir(grammarDir)
  await run("box", [
    "extract",
    "--quiet",
    "-o",
    grammarDir,
    drbs[0],
    ...REQUIRED_GRAMMAR_FILES,
  ])

  for (const file of REQUIRED_GRAMMAR_FILES) {
    if (!(await fs.exists(path.join(grammarDir, file)))) {
      throw new Error(`${file} not found in ${drbs[0]}`)
    }
  }

  return grammarDir
}

export default async function langTeakstaBundleBuild(
  buildConfig: BuildProps,
): Promise<Output> {
  logger.info("Building teaksta bundle")
  logger.info(JSON.stringify(buildConfig, null, 2))

  const assembleScript = path.join(TEAKSTA_DIR, ASSEMBLE_SCRIPT)
  if (!(await fs.exists(assembleScript))) {
    throw new Error(
      `${assembleScript} not found; this repo has no teaksta bundle recipe ` +
        `(is build["teaksta-bundle"] set in .build-config.yml by mistake?)`,
    )
  }

  // The shared-* siblings declared in configure.ac, as the rest of the build
  // uses them: where the shared CG grammars the assemble script flattens live.
  await setupLangToolchain()
  await downloadAndRestoreDependencySnapshot()

  const grammarDir = await unpackGrammarDrb()

  // lang-deps fetches declared siblings best-effort, so one it couldn't
  // clone is missing from the snapshot too — say so plainly rather than
  // letting the assemble script fail later with "unresolved INCLUDEs remain".
  const sharedSmi = path.resolve(Deno.cwd(), "..", "shared-smi")
  if (!(await fs.exists(sharedSmi))) {
    throw new Error(
      `${sharedSmi} is not checked out; the teaksta bundle's CG grammars ` +
        `INCLUDE files from it. It comes from the lang-deps step's ` +
        `dependency snapshot, so check that step's log for why it was not ` +
        `fetched.`,
    )
  }

  logger.info(`Assembling teaksta assets (GRAMMAR_DIR=${grammarDir})`)
  await run("bash", [ASSEMBLE_SCRIPT], {
    cwd: TEAKSTA_DIR,
    env: {
      GRAMMAR_DIR: grammarDir,
      ZCHECK_DIR: grammarDir,
      SHARED_SMI: sharedSmi,
    },
  })

  // `divvun-runtime bundle` writes ./bundle.drb relative to its cwd, and
  // resolves the asset/pipeline paths from there too.
  logger.info("Bundling with divvun-runtime")
  await run("divvun-runtime", [
    "bundle",
    "-a",
    "assets",
    "-p",
    "pipeline.ts",
  ], { cwd: TEAKSTA_DIR })

  const bundlePath = path.join(TEAKSTA_DIR, BUNDLE_FILE)
  if (!(await fs.exists(bundlePath))) {
    throw new Error(`teaksta ${BUNDLE_FILE} not found at ${bundlePath}!`)
  }

  await uploadCompressedArtifacts(bundlePath)

  logger.info(`teaksta bundle: ${bundlePath}`)

  await builder.setMetadata(
    "teaksta-bundle-paths",
    JSON.stringify([bundlePath]),
  )

  return {
    teakstaBundlePath: bundlePath,
  }
}
