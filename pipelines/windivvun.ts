// WinDivvun, divvun/windivvun-service: Windows' spell checking.

import * as path from "@std/path"
import * as toml from "@std/toml"
import { windowsOuttoSigning } from "~/actions/outto/lib.ts"
import * as builder from "~/builder.ts"
import type { BuildkitePipeline } from "~/builder/pipeline.ts"
import {
  buildVersion,
  command,
  installerName,
  publishOnGitHub,
  publishOnPahkat,
  publishSteps,
  requirePublishedOutto,
  signs,
  type SystemSpeller,
  uploadInstaller,
} from "~/pipelines/system-speller.ts"
import * as targetModule from "~/target.ts"
import { globFiles } from "~/util/glob.ts"
import { makeTempDir } from "~/util/temp.ts"

const X64 = "x86_64-pc-windows-msvc"
const ARM64 = "aarch64-pc-windows-msvc"

const dll = (target: string) => `target/${target}/release/windivvun.dll`
/** Where the build step puts the compiled test programs. */
const TESTS = "windivvun-tests"

async function cargoPackage() {
  const cargo = toml.parse(await Deno.readTextFile("Cargo.toml")) as {
    package: { version: string; license: string }
  }
  return cargo.package
}

export const WINDIVVUN: SystemSpeller = {
  id: "windivvun",
  name: "WinDivvun",
  description:
    "Spell checking everywhere in Windows for the languages whose proofing tools are installed",
  kind: "outto-windows",
  arch: ["x86_64", "aarch64"],
  ending: "windows.exe",
  manifest: "installer/outto.toml",
  version: async () => (await cargoPackage()).version,
  license: async () => ({ license: (await cargoPackage()).license }),
}

/**
 * Checks WinDivvun on Linux and cross-compiles it with cargo-xwin. Cargo says
 * where it put the test programs, which differs between its versions.
 */
const BUILD_COMMANDS = [
  "cargo fmt --check",
  "cargo test --locked",
  ...[X64, ARM64].map((target) =>
    `cargo xwin clippy --all-targets --locked --target ${target} -- -D warnings`
  ),
  `mkdir -p ${TESTS}`,
  `cargo xwin test --no-run --locked --target ${X64} --message-format=json-render-diagnostics > built.json`,
  `jq -r 'select(.profile.test and .executable) | .executable' built.json | xargs -I{} cp {} ${TESTS}/`,
  ...[X64, ARM64].map((target) =>
    `cargo xwin build --release --locked --target ${target}`
  ),
  // spellcheck.exe is what the README's checks on real Windows use.
  `cargo xwin build --release --examples --locked --target ${X64}`,
  ...[
    `${TESTS}/*.exe`,
    `target/${X64}/release/examples/spellcheck.exe`,
    ...[X64, ARM64].flatMap((target) => [
      dll(target),
      `target/${target}/release/windivvun.pdb`,
    ]),
  ].map((file) => `buildkite-agent artifact upload "${file}"`),
]

export async function pipelineWindivvun(): Promise<BuildkitePipeline> {
  // Refuses a tag of another version before anything is built.
  const version = await buildVersion(WINDIVVUN)
  return {
    steps: [
      command({
        key: "build",
        label: "Check and build (cargo-xwin)",
        agents: { queue: "linux" },
        command: BUILD_COMMANDS,
      }),
      command({
        key: "test",
        label: "Test on Windows",
        agents: { queue: "windows" },
        depends_on: "build",
        command: "divvun-actions run windivvun-test",
      }),
      command({
        key: "installer",
        label: `Installer ${version} (${signs() ? "signed" : "unsigned"})`,
        agents: { queue: "windows" },
        depends_on: "build",
        command: "divvun-actions run windivvun-installer",
      }),
      ...publishSteps(WINDIVVUN, ["test", "installer"]),
    ],
  }
}

/** Run the test programs, which use WinDivvun's COM objects as Windows does. */
export async function runWindivvunTest() {
  using dir = await makeTempDir({ prefix: "windivvun-tests-" })
  await builder.downloadArtifacts(`${TESTS}/*.exe`, dir.path)
  for (const program of await globFiles("**/*.exe", { root: dir.path })) {
    await builder.group(
      path.basename(program),
      () => builder.exec(program, []),
    )
  }
}

export async function runWindivvunInstaller() {
  await requirePublishedOutto()
  const version = await buildVersion(WINDIVVUN)
  const installer = path.resolve(installerName(WINDIVVUN, version))
  using dlls = await makeTempDir({ prefix: "windivvun-dlls-" })
  for (const target of [X64, ARM64]) {
    await builder.downloadArtifacts(dll(target), dlls.path)
  }

  // It signs the DLLs, the uninstaller and the installer with the command.
  const signing = signs()
    ? windowsOuttoSigning(
      path.join(targetModule.projectPath, "bin/divvun-actions.bat"),
    )
    : null
  await builder.exec("deno", [
    "run",
    "-A",
    "scripts/build-installer.ts",
    "--x64",
    path.join(dlls.path, dll(X64)),
    "--arm64",
    path.join(dlls.path, dll(ARM64)),
    "--version",
    version,
    "--output",
    installer,
    ...(signing ? ["--sign", signing.signCommand] : []),
  ], { env: signing?.env })
  if (signing) {
    await builder.exec("rsigncode", ["verify", "--in", installer])
  }
  await uploadInstaller(WINDIVVUN, installer)
}

export const runWindivvunPublish = () => publishOnGitHub(WINDIVVUN)
export const runWindivvunPahkatPublish = () => publishOnPahkat(WINDIVVUN)
