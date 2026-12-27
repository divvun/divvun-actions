// The spelling-only .drb: a speller-only language's own, and each variant's.
//
// Everything in it but the pipeline comes from one speller: the lexicon and
// error model giella-core's `dhfst-spellers` target makes of
// `<name>-desktop.zhfst`, and that archive's own lexicon (packed as DHFST type
// 4 lookup where hfst and divvun-runtime support it, as `cgspell` cannot read
// a DHFST type 2 acceptor). The default pipeline, `spelling`, gives a grammar
// checker's output, and the other, `speller`, the speller's own.

import * as path from "@std/path"
import { tokeniserScript } from "~/actions/proofing/tokeniser.ts"
import * as builder from "~/builder.ts"

/** Where giella-core builds the spellers, in the checkout. */
export const SPELLERS_DIR = "build/tools/spellcheckers"

/** The files of the speller `name`, in `SPELLERS_DIR`. */
export const spellerFiles = (name: string) => ({
  zhfst: `${name}-desktop.zhfst`,
  acceptor: `${name}.acceptor.dhfst`,
  errmodel: `${name}.errmodel.dhfst`,
})

/** Whether this agent's hfst-fst2fst writes and divvun-runtime reads DHFST type 4 lookup. */
async function supportsDhfstLookup(): Promise<boolean> {
  try {
    const [hfst, drt] = await Promise.all([
      new Deno.Command("hfst-fst2fst", { args: ["--help"], stderr: "null" })
        .output(),
      new Deno.Command("divvun-runtime", {
        args: ["--version"],
        stderr: "null",
      }).output(),
    ])
    if (hfst.code !== 0 || drt.code !== 0) return false
    const hfstHelp = new TextDecoder().decode(hfst.stdout)
    if (!/--dhfst-type[^\n]*lookup/.test(hfstHelp)) return false
    const ver = new TextDecoder().decode(drt.stdout).match(
      /^Divvun Runtime v(\d+)\.(\d+)\.(\d+)/m,
    )
    if (!ver) return false
    const [major, minor, patch] = ver.slice(1).map(Number)
    return major > 0 || minor > 4 || (minor === 4 && patch >= 4)
  } catch {
    return false
  }
}

/** Unpack the HFST lexicon of a .zhfst into `dir`, and return its path. */
export async function unpackAcceptor(
  zhfst: string,
  dir: string,
): Promise<string> {
  const name = "acceptor.default.hfst"
  await builder.exec("bsdtar", ["-xf", path.resolve(zhfst), "-C", dir, name])
  return path.join(dir, name)
}

/**
 * Stage the .drb of the speller `name` in `stage`, an empty directory, for
 * `divvun-runtime bundle`. `configPath` is the language's speller
 * configuration, which is optional.
 */
export async function stageSpeller(
  stage: string,
  { name, spellersDir, configPath }: {
    name: string
    spellersDir: string
    configPath: string
  },
): Promise<void> {
  const assets = path.join(stage, "assets")
  await Deno.mkdir(assets)

  const files = spellerFiles(name)
  const acceptorPath = await unpackAcceptor(
    path.join(spellersDir, files.zhfst),
    assets,
  )
  if (await supportsDhfstLookup()) {
    const tmp = `${acceptorPath}.dhfst.tmp`
    await builder.exec("hfst-fst2fst", [
      "-f",
      "dhfst",
      "--dhfst-type",
      "lookup",
      "-i",
      acceptorPath,
      "-o",
      tmp,
    ])
    await Deno.rename(tmp, acceptorPath)
  }
  for (const model of ["acceptor", "errmodel"] as const) {
    await Deno.copyFile(
      path.join(spellersDir, files[model]),
      path.join(assets, `${model}.default.dhfst`),
    )
  }

  const script = path.join(stage, "words.pmscript")
  await Deno.writeTextFile(script, tokeniserScript())
  await builder.exec("hfst-pmatch2fst", [
    "--quiet",
    "--output",
    path.join(assets, "words.pmhfst"),
    script,
  ])

  await Deno.copyFile(
    new URL("./speller-pipeline.ts.in", import.meta.url),
    path.join(stage, "pipeline.ts"),
  )
  await Deno.writeTextFile(
    path.join(stage, "config.json"),
    await Deno.readTextFile(configPath).catch((e) => {
      if (e instanceof Deno.errors.NotFound) return "{}"
      throw e
    }),
  )
  await Deno.copyFile(
    new URL("./spelling.cg3", import.meta.url),
    path.join(assets, "spelling.cg3"),
  )
  await Deno.writeTextFile(
    path.join(assets, "errors.json"),
    JSON.stringify({ "spelling-error": [{ id: "typo" }] }),
  )
  await Deno.writeTextFile(
    path.join(assets, "errors-en.ftl"),
    "spelling-error = Spelling error\n    .desc = Check the spelling of this word.\n",
  )
}

/** Bundle `stage` and return the .drb's path in it. */
export async function bundleSpeller(
  stage: string,
  { name, version, locales }: {
    /** The language's name in manifest.toml. */
    name: string
    version: string
    locales: string[]
  },
): Promise<string> {
  await builder.exec("divvun-runtime", [
    "bundle",
    "--type",
    "spellcheck",
    "--name",
    name,
    "--vers",
    version,
    // Left out rather than empty, so that a bundle that declares no regional
    // variants says nothing about them.
    ...locales.length > 0 ? ["--locales", locales.join(",")] : [],
  ], { cwd: stage })
  return path.join(stage, "bundle.drb")
}
