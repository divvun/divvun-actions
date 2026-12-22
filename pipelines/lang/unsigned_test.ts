import { deepStrictEqual, rejects } from "node:assert/strict"
import * as path from "@std/path"
import { globFiles } from "~/util/glob.ts"
import { makeTempDir } from "~/util/temp.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:giellalt/lang-sjd.git")
Deno.env.delete("BUILDKITE_PLUGINS")
const builder = await import("~/builder.ts")
const { runLangDeploy, runLangProofingDeploy } = await import("./mod.ts")

const SJD_DRB = "build/tools/proofing/sjd.drb"

/**
 * Run `deploy` for a main build of lang-sjd whose steps left `files`, with
 * stand-ins on PATH for buildkite-agent, which finds them already
 * downloaded and has the .drbs' names in its metadata, and for bsdtar.
 */
async function deployWith(deploy: () => Promise<void>, files: string[]) {
  using dir = await makeTempDir({ prefix: "unsigned-deploy-test-" })
  const bin = path.join(dir.path, "bin")
  const checkout = path.join(dir.path, "checkout")
  await Deno.mkdir(bin)
  for (
    const [name, script] of [
      [
        "buildkite-agent",
        `if [ "$1" = meta-data ]; then echo '${
          JSON.stringify([{ name: "sjd", path: SJD_DRB }])
        }'; fi`,
      ],
      ["bsdtar", "touch ../file.tar.zst"],
    ]
  ) {
    await Deno.writeTextFile(path.join(bin, name), `#!/bin/sh\n${script}\n`, {
      mode: 0o755,
    })
  }
  for (const file of files) {
    const at = path.join(checkout, file)
    await Deno.mkdir(path.dirname(at), { recursive: true })
    await Deno.writeTextFile(at, "")
  }
  await Deno.writeTextFile(
    path.join(checkout, "manifest.toml"),
    `[package.speller]\nname = "Kildin Sami"\nversion = "1.0.0"\n`,
  )
  await Deno.writeTextFile(
    path.join(checkout, ".build-config.yml"),
    "build:\n  spellers: true\n",
  )

  const cwd = Deno.cwd()
  const oldPath = Deno.env.get("PATH")!
  const { branch, tag } = builder.env
  Deno.chdir(checkout)
  Deno.env.set("PATH", `${bin}:${oldPath}`)
  builder.env.branch = "main"
  builder.env.tag = undefined
  try {
    await rejects(deploy(), /Refusing to publish an unsigned installer/)
    const names = (await globFiles("**/*.exe", { root: checkout }))
      .map((file) => path.basename(file))
    deepStrictEqual(names.filter((name) => !name.includes(".UNSIGNED.")), [])
  } finally {
    builder.env.branch = branch
    builder.env.tag = tag
    Deno.env.set("PATH", oldPath)
    Deno.chdir(cwd)
  }
}

Deno.test({
  name: "the speller deploy refuses an unsigned Windows installer",
  ignore: Deno.build.os === "windows",
  fn: () =>
    deployWith(runLangDeploy, [
      "speller-sjd_1.0.0_noarch-windows.UNSIGNED.exe",
      "speller-sjd_1.0.0_noarch-macos.pkg",
      "speller-sjd_1.0.0_noarch-mobile.pkt.tar.zst",
    ]),
})

Deno.test({
  name: "the proofing deploy refuses an unsigned Windows installer",
  ignore: Deno.build.os === "windows",
  fn: () =>
    deployWith(runLangProofingDeploy, [
      "pahkat/proofing-sjd/proofing-sjd_1.0.0_noarch-windows.UNSIGNED.exe.pahkat",
      "pahkat/proofing-sjd/proofing-sjd_1.0.0_noarch-macos.app.zip.pahkat",
      SJD_DRB,
    ]),
})
