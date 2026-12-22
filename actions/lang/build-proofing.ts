// The .drbs of a language's proofing package that this repository makes: a
// speller-only language's own, and every variant's. A grammar language's own
// comes out of giella-core's build, in grammar-build.

import * as path from "@std/path"
import { checkDrb, checkWords } from "~/actions/proofing/check.ts"
import {
  LEFT_OUT,
  PROOFING_DRBS_METADATA,
  type ProofingDrb,
  proofingLocales,
  variantSpellers,
} from "~/actions/proofing/source.ts"
import {
  bundleSpeller,
  spellerFiles,
  SPELLERS_DIR,
  stageSpeller,
} from "~/actions/proofing/speller.ts"
import { requireProofingTools } from "~/actions/proofing/tools.ts"
import {
  deriveLangTag,
  deriveProofingTag,
  proofingPackageId,
  type SpellerManifest,
} from "~/actions/speller/manifest.ts"
import * as builder from "~/builder.ts"
import { uploadCompressedArtifacts } from "~/util/compressed_artifact.ts"
import logger from "~/util/log.ts"
import { makeTempDir } from "~/util/temp.ts"
import { DESKTOP_ZHFST, DHFST } from "./build-speller.ts"
import { useRustToolchain } from "./common.ts"

/** The .drbs' name in manifest.toml, and their version. */
export type ProofingInfo = { name: string; version: string }

/** Where the .drbs are left, for the packaging steps. */
const DRBS_DIR = "build/tools/proofing"

/** The names of the desktop spellers the speller build made. */
async function desktopSpellers(): Promise<string[]> {
  const { desktop } = JSON.parse(await builder.metadata("speller-paths"))
  return Object.keys(desktop)
}

async function buildDrb(
  drb: ProofingDrb,
  speller: string,
  manifest: SpellerManifest,
  info: ProofingInfo,
): Promise<void> {
  const files = spellerFiles(speller)
  for (const file of Object.values(files)) {
    const at = path.join(SPELLERS_DIR, file)
    if (!await Deno.stat(at).catch(() => null)) {
      throw new Error(
        `The speller build made no ${at}: see \`make dhfst-spellers\` in ` +
          `its log`,
      )
    }
  }
  using stage = await makeTempDir({ prefix: "proofing-speller-" })
  await stageSpeller(stage.path, {
    name: speller,
    spellersDir: SPELLERS_DIR,
    configPath: "tools/spellcheckers/config.json",
  })
  // Under its own name, for the check to call it by.
  const bundle = path.join(stage.path, path.basename(drb.path))
  await Deno.rename(
    await bundleSpeller(stage.path, {
      ...info,
      locales: proofingLocales(manifest, speller),
    }),
    bundle,
  )
  await checkDrb(
    bundle,
    await checkWords(path.join(SPELLERS_DIR, files.zhfst)),
    "spelling",
  )
  await Deno.mkdir(path.dirname(drb.path), { recursive: true })
  await Deno.copyFile(bundle, drb.path)
}

/**
 * Build and check the spelling-only .drb of each of `spellers`, by the name it
 * goes by, and upload those that are not `LEFT_OUT`.
 */
async function buildSpellerDrbs(
  spellers: Map<string, string>,
  manifest: SpellerManifest,
  info: ProofingInfo,
): Promise<ProofingDrb[]> {
  const drbs: ProofingDrb[] = []
  for (const [name, speller] of spellers) {
    const drb = { name, path: `${DRBS_DIR}/${name}.drb` }
    const leftOut = LEFT_OUT[name]
    if (leftOut == null) {
      await buildDrb(drb, speller, manifest, info)
      await uploadCompressedArtifacts(drb.path)
      drbs.push(drb)
      continue
    }
    try {
      await buildDrb(drb, speller, manifest, info)
    } catch (e) {
      logger.warning(`Leaving out ${name}.drb, as ${leftOut}: ${e}`)
      continue
    }
    await builder.annotate(
      "warning",
      `proofing-left-out-${name}`,
      `**${name}.drb now passes its check**, but is left out of the ` +
        `proofing package, as ${leftOut}. Take it off \`LEFT_OUT\` in ` +
        `divvun-actions' \`actions/proofing/source.ts\` to ship it.`,
    )
  }
  return drbs
}

/** The variants among the language's spellers: each names its own .drb. */
async function variants(
  manifest: SpellerManifest,
): Promise<Map<string, string>> {
  const main = deriveLangTag()
  const found = variantSpellers(await desktopSpellers(), main, manifest)
  // nn-Runr is lang-nno's, so lang-nno-x-ext-apertium could not name its own.
  if (found.length > 0 && main !== deriveProofingTag()) {
    throw new Error(
      `${proofingPackageId()} has no names for the .drbs of ` +
        found.join(", "),
    )
  }
  return new Map(found.map((name) => [name, name]))
}

async function record(drbs: ProofingDrb[]): Promise<void> {
  logger.info(
    `In the proofing package: ${drbs.map(({ name }) => name).join(", ")}`,
  )
  await builder.setMetadata(PROOFING_DRBS_METADATA, JSON.stringify(drbs))
}

/**
 * The proofing-build step: a speller-only language's .drb, and its variants',
 * from the spellers the speller build uploaded.
 */
export default async function langProofingBuild(
  manifest: SpellerManifest,
  info: ProofingInfo,
): Promise<void> {
  useRustToolchain()
  await requireProofingTools()
  await builder.downloadArtifacts(DESKTOP_ZHFST, ".")
  await builder.downloadArtifacts(DHFST, ".").catch((cause) => {
    throw new Error(
      "The speller build uploaded no DHFST models: see `make dhfst-spellers` " +
        "in its log",
      { cause },
    )
  })
  const spellers = new Map([
    [deriveProofingTag(), deriveLangTag()],
    ...await variants(manifest),
  ])
  await record(await buildSpellerDrbs(spellers, manifest, info))
}

/**
 * In grammar-build, once giella-core has built the language's own .drb: check
 * that, and build the variants'.
 */
export async function finishGrammarDrbs(
  grammarDrb: string,
  manifest: SpellerManifest,
  info: ProofingInfo,
): Promise<void> {
  const { zhfst } = spellerFiles(deriveLangTag())
  await checkDrb(
    grammarDrb,
    await checkWords(path.join(SPELLERS_DIR, zhfst)),
    "grammar",
  )
  await record([
    { name: deriveProofingTag(), path: grammarDrb },
    ...await buildSpellerDrbs(await variants(manifest), manifest, info),
  ])
}
