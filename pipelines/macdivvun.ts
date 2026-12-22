// MacDivvun, divvun/macdivvun-service: macOS' spelling and grammar checking.

import * as path from "@std/path"
import * as yaml from "@std/yaml"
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
import macosSign from "~/services/macos-codesign.ts"
import { ExpectedError } from "~/util/error.ts"
import { repositoryLicense } from "~/util/pahkat.ts"
import { Ditto } from "~/util/shared.ts"

/** Both programs, unsigned, as the build step leaves them for the next. */
const PROGRAMS_ARTIFACT = "macdivvun-programs.zip"
const PROGRAMS_DIR = "build/programs"
const PROGRAMS = ["MacDivvun.service", "MacDivvunPreferences.app"].map((name) =>
  `${PROGRAMS_DIR}/${name}`
)
const INSTALLER = "build/MacDivvun.app"

/** Both kinds of Mac, as `lipo` and `arch` call them. */
const MAC_ARCHS = ["arm64", "x86_64"]

export const MACDIVVUN: SystemSpeller = {
  id: "macdivvun",
  name: "MacDivvun",
  description:
    "Spelling and grammar checking everywhere in macOS for the languages whose proofing tools are installed",
  kind: "outto-macos",
  arch: ["x86_64", "aarch64"],
  ending: "macos.app.zip",
  manifest: "installer/outto.macos.toml",
  version: async () => {
    const project = yaml.parse(await Deno.readTextFile("project.yml")) as {
      settings: { base: { MARKETING_VERSION: string } }
    }
    return project.settings.base.MARKETING_VERSION
  },
  license: repositoryLicense,
}

export async function pipelineMacdivvun(): Promise<BuildkitePipeline> {
  const version = await buildVersion(MACDIVVUN)
  return {
    steps: [
      command({
        key: "build",
        label: "Test and build",
        agents: { queue: "macos" },
        env: { MACDIVVUN_VERSION: version },
        command: [
          "scripts/native.sh",
          "scripts/test.sh",
          // Again as an Intel Mac, under Rosetta. The script tests for what
          // uname says, and the agents have GNU's first on their PATH, which
          // says arm64 even there.
          "PATH=/usr/bin:$$PATH arch -x86_64 /bin/sh scripts/test.sh",
          "scripts/build.sh",
          `ditto -c -k ${PROGRAMS_DIR} ${PROGRAMS_ARTIFACT}`,
          `buildkite-agent artifact upload ${PROGRAMS_ARTIFACT}`,
        ],
      }),
      command({
        key: "installer",
        label: `Installer ${version} (${signs() ? "signed" : "unsigned"})`,
        agents: { queue: "macos" },
        depends_on: "build",
        command: "divvun-actions run macdivvun-installer",
      }),
      ...publishSteps(MACDIVVUN, ["installer"]),
    ],
  }
}

/** Every executable of the bundle `bundle`. */
async function executables(bundle: string): Promise<string[]> {
  const dir = path.join(bundle, "Contents/MacOS")
  return (await Array.fromAsync(Deno.readDir(dir))).map(({ name }) =>
    path.join(dir, name)
  )
}

/** Refuse the bundle `bundle` unless both kinds of Mac can run it. */
async function requireUniversal(bundle: string, otherwise: string) {
  for (const program of await executables(bundle)) {
    const { stdout, stderr } = await builder.output("lipo", ["-archs", program])
    const archs = stdout.trim().split(/\s+/)
    if (!MAC_ARCHS.every((arch) => archs.includes(arch))) {
      throw ExpectedError.create(
        `${program} is for ${
          stdout.trim() || stderr.trim()
        }, and has to be for ${MAC_ARCHS.join(" and ")}: ${otherwise}`,
      )
    }
  }
}

/**
 * Pack both programs into the installer. A trusted build signs, notarises and
 * staples all three with `sign`.
 */
export async function runMacdivvunInstaller(
  sign: (bundle: string) => Promise<void> = macosSign,
) {
  await requirePublishedOutto()
  const version = await buildVersion(MACDIVVUN)

  await builder.downloadArtifacts(PROGRAMS_ARTIFACT, ".")
  await builder.exec("ditto", ["-x", "-k", PROGRAMS_ARTIFACT, PROGRAMS_DIR])
  for (const program of PROGRAMS) {
    await requireUniversal(program, "scripts/build.sh builds it for both")
    if (signs()) await builder.group(`Signing ${program}`, () => sign(program))
  }

  await builder.group(
    "Packing the installer",
    () =>
      builder.exec("scripts/installer.sh", [], {
        env: signs() ? {} : { MACDIVVUN_UNSIGNED: "1" },
      }),
  )
  await requireUniversal(
    INSTALLER,
    "it is a copy of this agent's outto, which has to be the one outto " +
      "publishes for universal-apple-darwin",
  )
  if (signs()) {
    await builder.group("Signing the installer", () => sign(INSTALLER))
    await builder.exec("codesign", ["--verify", "--strict", INSTALLER])
    await builder.exec("xcrun", ["stapler", "validate", INSTALLER])
  }
  // Asked for its version, it unpacks and starts the installer inside it, and
  // installs nothing.
  for (const program of await executables(INSTALLER)) {
    for (const arch of MAC_ARCHS) {
      await builder.exec("arch", [`-${arch}`, program, "--version"])
    }
  }

  const archive = path.resolve(installerName(MACDIVVUN, version))
  await Ditto.zipApp(INSTALLER, archive)
  await uploadInstaller(MACDIVVUN, archive)
}

export const runMacdivvunPublish = () => publishOnGitHub(MACDIVVUN)
export const runMacdivvunPahkatPublish = () => publishOnPahkat(MACDIVVUN)
