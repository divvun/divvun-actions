import { deepStrictEqual, ok, rejects, strictEqual } from "node:assert/strict"
import {
  type BuildkitePipeline,
  type CommandStep,
  validatePipeline,
} from "~/builder/pipeline.ts"
import * as path from "@std/path"
import * as toml from "@std/toml"
import {
  edition,
  newestProfiles,
  nothing,
  withCheckout,
} from "~/pipelines/msgrammar_testing.ts"
import { makeTempDir } from "~/util/temp.ts"
import { isTrustedReleaseContext } from "~/util/trusted_context.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:divvun/divvun-msproofing.git")
Deno.env.delete("BUILDKITE_PLUGINS")
const {
  MSGRAMMAR_PAYLOADS,
  MSGRAMMAR_TARGET,
  sha256,
  verifyMsgrammarBuild,
} = await import("~/actions/msgrammar/bundle.ts")
const builder = await import("~/builder.ts")
const { createCiPipeline } = await import("~/cli.ts")
const target = await import("~/target.ts")
const {
  msgrammarReleaseMode,
  msgrammarVersion,
  runMsgrammarInstaller,
  runMsgrammarPublish,
  verifyMsgrammarInstaller,
} = await import("~/pipelines/msgrammar.ts")

async function ciPipeline(answer: () => Response): Promise<BuildkitePipeline> {
  let pipeline: BuildkitePipeline = { steps: [] }
  await withCheckout(edition("1.0.0"), answer, async () => {
    pipeline = await createCiPipeline()
  })
  return pipeline
}

Deno.test("msgrammar is on Pahkat only after the profiles it depends on", async () => {
  builder.env.branch = "main"
  builder.env.tag = undefined
  builder.env.pullRequest = "false"
  for (
    const [answer, after] of [
      [nothing, ["publish", "word-profiles-publish"]],
      [newestProfiles("1.0.0-dev.20261225T101500Z+build.7"), ["publish"]],
    ] as const
  ) {
    const steps = (await ciPipeline(answer)).steps as CommandStep[]
    const last = steps.at(-1)!
    strictEqual(
      last.command,
      "divvun-actions run divvun-msproofing-pahkat-publish",
    )
    deepStrictEqual(last.depends_on, after)
    const keys = steps.map((step) => step.key)
    ok(after.every((key) => keys.includes(key)))
  }
})

Deno.test("msgrammar packages after checks and publishes only trusted main/version builds", async () => {
  for (
    const [branch, tag, pullRequest, mode] of [
      ["main", undefined, "false", "dev"],
      ["feature", undefined, "false", null],
      ["feature", undefined, "42", null],
      ["main", "v0.1.0", "false", "release"],
      ["main", "v0.1.0-beta.1", "false", "release"],
      ["main", undefined, "42", null],
      ["main", "v0.1.0", "42", null],
      ["main", "dev-latest", "false", null],
      ["main", "v01.2.3", "false", null],
      ["main", "vgarbage", "false", null],
    ] as const
  ) {
    builder.env.branch = branch
    builder.env.tag = tag
    builder.env.pullRequest = pullRequest
    const pipeline = await ciPipeline(nothing)
    validatePipeline(pipeline)
    strictEqual(msgrammarReleaseMode(), mode)
    // Only main is published on Pahkat too: there, tags would be stable.
    strictEqual(
      pipeline.steps.length,
      mode === "dev" ? 7 : mode === "release" ? 3 : 2,
    )
    const step = pipeline.steps[0] as CommandStep
    strictEqual(step.key, "check-build-x86_64-pc-windows-msvc")
    strictEqual(step.command, "pwsh -NoProfile -File scripts/buildkite.ps1")
    deepStrictEqual(step.agents, { queue: "windows" })
    deepStrictEqual(step.plugins, [
      `ssh://git@github.com/divvun/divvun-actions.git#${target.gitHash}`,
    ])
    strictEqual(step.timeout_in_minutes, 45)
    strictEqual(step.concurrency, 1)
    strictEqual(step.concurrency_group, "divvun-msproofing/windows-build")
    deepStrictEqual(step.env, { CARGO_BUILD_JOBS: "4" })
    ok(!step.soft_fail)
    ok(!step.allow_dependency_failure)
    ok(!step.skip)
    const installer = pipeline.steps[1] as CommandStep
    strictEqual(installer.depends_on, step.key)
    strictEqual(
      installer.command,
      "divvun-actions run divvun-msproofing-installer",
    )
    deepStrictEqual(installer.agents, { queue: "windows" })
    if (mode) {
      const publish = pipeline.steps[2] as CommandStep
      deepStrictEqual(publish.depends_on, [step.key, installer.key])
      strictEqual(
        publish.command,
        "divvun-actions run divvun-msproofing-publish",
      )
      deepStrictEqual(publish.agents, { queue: "linux" })
      strictEqual(publish.concurrency, 1)
    }
    for (const command of pipeline.steps as CommandStep[]) {
      deepStrictEqual(command.plugins, [
        `ssh://git@github.com/divvun/divvun-actions.git#${target.gitHash}`,
      ])
      ok(!command.soft_fail && !command.allow_dependency_failure)
    }
  }
})

Deno.test("msgrammar rejects failed checks, mixed builds and modified payloads before signing", async () => {
  const dir = (await makeTempDir()).path
  try {
    const record = {
      version: 1,
      commit: "a".repeat(40),
      target: MSGRAMMAR_TARGET,
      signed: false,
      checks: ["format", "lint", "test", "powershell", "release-build"],
      files: [] as Array<{ path: string; bytes: number; sha256: string }>,
    }
    for (const name of MSGRAMMAR_PAYLOADS) {
      const file = path.join(dir, name)
      await Deno.writeTextFile(file, "test payload")
      record.files.push({
        path: `target/${MSGRAMMAR_TARGET}/release/${name}`,
        bytes: (await Deno.stat(file)).size,
        sha256: await sha256(file),
      })
    }
    const save = () =>
      Deno.writeTextFile(
        path.join(dir, "divvun-msproofing-build.json"),
        JSON.stringify(record),
      )
    await save()
    await verifyMsgrammarBuild(dir, record.commit)
    await rejects(verifyMsgrammarBuild(dir, "b".repeat(40)), /provenance/)
    record.checks.pop()
    await save()
    await rejects(verifyMsgrammarBuild(dir, record.commit), /provenance/)
    record.checks.push("release-build")
    await save()
    await Deno.writeTextFile(
      path.join(dir, MSGRAMMAR_PAYLOADS[0]),
      "modified payload",
    )
    await rejects(
      verifyMsgrammarBuild(dir, record.commit),
      /artifact does not match/,
    )
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

// With stand-ins on PATH for outto and for a buildkite-agent that finds, as
// the real one does, only an artifact whose path is the one asked for.
Deno.test({
  name: "msgrammar packs what the build step uploaded",
  ignore: Deno.build.os === "windows",
  fn: async () => {
    using dir = await makeTempDir({ prefix: "msgrammar-installer-test-" })
    const root = await Deno.realPath(dir.path)
    const write = async (file: string, text: string, mode?: number) => {
      const target = path.join(root, file)
      await Deno.mkdir(path.dirname(target), { recursive: true })
      await Deno.writeTextFile(target, text, { mode })
      return target
    }
    await write(
      "bin/buildkite-agent",
      `#!/bin/sh
set -eu
echo "$*" >> "$MSGRAMMAR_TEST/log"
case "$2" in
  upload) cp "$3" "$MSGRAMMAR_TEST/artifacts/$3" ;;
  download)
    mkdir -p "$4/$(dirname "$3")"
    cp "$MSGRAMMAR_TEST/artifacts/$3" "$4/$3" ;;
esac
`,
      0o755,
    )
    await write(
      "bin/outto",
      `#!/bin/sh
if [ "$1" = --version ]; then echo "outto 0.1.0+build.9999"; exit; fi
cp -R "$5" "$MSGRAMMAR_TEST/staged"
echo installer > "$7"
`,
      0o755,
    )
    await write(
      "checkout/Cargo.toml",
      '[workspace.package]\nversion = "0.1.0"\n',
    )
    await write(
      "checkout/installer/outto.toml",
      '[package]\nid = "no.divvun.msproofing"\nversion = "0.1.0"\n',
    )
    for (const name of ["LICENSE-APACHE", "LICENSE-MIT"]) {
      await write(`checkout/${name}`, name)
    }

    const release = "target/x86_64-pc-windows-msvc/release"
    const files = []
    for (const name of MSGRAMMAR_PAYLOADS) {
      // This one writes the configuration, once the worker is signed.
      const text = name === "divvun-msproofing-install.exe"
        ? `#!/bin/sh\n[ "$1" = machine ] && cat "$2"/*worker.exe > "$2/made.json"\n`
        : name
      const file = await write(`artifacts/${release}/${name}`, text, 0o755)
      files.push({
        path: `${release}/${name}`,
        bytes: text.length,
        sha256: await sha256(file),
      })
    }
    builder.env.branch = "feature"
    builder.env.tag = undefined
    builder.env.pullRequest = "false"
    builder.env.commit = "a".repeat(40)
    await write(
      `artifacts/${release}/divvun-msproofing-build.json`,
      JSON.stringify({
        version: 1,
        commit: builder.env.commit,
        target: MSGRAMMAR_TARGET,
        signed: false,
        checks: ["format", "lint", "test", "powershell", "release-build"],
        files,
      }),
    )

    const oldPath = Deno.env.get("PATH")!
    const cwd = Deno.cwd()
    Deno.env.set("PATH", `${root}/bin:${oldPath}`)
    Deno.env.set("MSGRAMMAR_TEST", root)
    Deno.chdir(`${root}/checkout`)
    try {
      await runMsgrammarInstaller()
    } finally {
      Deno.chdir(cwd)
      Deno.env.set("PATH", oldPath)
      Deno.env.delete("MSGRAMMAR_TEST")
    }

    const log = (await Deno.readTextFile(`${root}/log`)).trim().split("\n")
    deepStrictEqual(
      log.map((line) => line.split(" ").slice(0, 3).join(" ")),
      [
        `artifact download ${release}/divvun_msproofing_addin.dll`,
        `artifact download ${release}/divvun-msproofing-worker.exe`,
        `artifact download ${release}/divvun-msproofing-install.exe`,
        `artifact download ${release}/divvun-msproofing-probe.exe`,
        `artifact download ${release}/divvun-msproofing-build.json`,
        "artifact upload divvun-msproofing_x86-64-pc-windows-msvc.UNSIGNED.exe",
        "artifact upload divvun-msproofing_x86-64-pc-windows-msvc.UNSIGNED.outto.toml",
        "artifact upload divvun-msproofing_x86-64-pc-windows-msvc.UNSIGNED.build.json",
      ],
    )
    deepStrictEqual(
      Array.from(Deno.readDirSync(`${root}/staged`), ({ name }) => name).sort(),
      [
        "LICENSE-APACHE",
        "LICENSE-MIT",
        "divvun-msproofing-worker.exe",
        "divvun_msproofing_addin.dll",
        "made.json",
        "outto.toml",
      ],
    )
    const manifest = toml.parse(
      await Deno.readTextFile(`${root}/staged/outto.toml`),
    ) as { package: { id: string; version: string } }
    strictEqual(manifest.package.id, "no.divvun.msproofing")
    ok(manifest.package.version.startsWith("0.1.0-dev."))
  },
})

Deno.test("msgrammar publication rejects PRs before accessing credentials and checks version and artifact identity", async () => {
  builder.env.branch = "main"
  builder.env.tag = undefined
  builder.env.pullRequest = "42"
  await rejects(runMsgrammarPublish(), /outside a pull request/)
  builder.env.pullRequest = "false"
  builder.env.commit = "a".repeat(40)
  const dir = (await makeTempDir()).path
  const cwd = Deno.cwd()
  try {
    await Deno.writeTextFile(
      path.join(dir, "Cargo.toml"),
      '[workspace.package]\nversion = "0.1.0"\n',
    )
    Deno.chdir(dir)
    builder.env.tag = "v0.1.0"
    strictEqual(await msgrammarVersion(), "0.1.0")
    builder.env.tag = "v0.2.0"
    await rejects(msgrammarVersion(), /does not match Cargo version/)
    const installer = "divvun-msproofing_x86-64-pc-windows-msvc.exe"
    const manifest = installer.replace(".exe", ".outto.toml")
    await Deno.writeTextFile(installer, "installer")
    await Deno.writeTextFile(manifest, "manifest")
    const record = {
      signed: true,
      version: "0.1.0",
      commit: builder.env.commit,
      target: MSGRAMMAR_TARGET,
      installer_sha256: await sha256(installer),
      manifest_sha256: await sha256(manifest),
    }
    await Deno.writeTextFile(
      installer.replace(".exe", ".build.json"),
      JSON.stringify(record),
    )
    await verifyMsgrammarInstaller(dir, "0.1.0")
    await rejects(verifyMsgrammarInstaller(dir, "0.2.0"), /provenance/)
    builder.env.commit = "b".repeat(40)
    await rejects(verifyMsgrammarInstaller(dir, "0.1.0"), /provenance/)
    builder.env.commit = record.commit
    record.version = "0.1.0-dev.20260916T060000Z+build.3"
    await Deno.writeTextFile(
      installer.replace(".exe", ".build.json"),
      JSON.stringify(record),
    )
    builder.env.buildTimestamp = "2026-09-16T06:31:51.000Z"
    strictEqual(await verifyMsgrammarInstaller(dir), record.version)
    await Deno.writeTextFile(installer, "tampered installer")
    await rejects(verifyMsgrammarInstaller(dir), /checksum/)
  } finally {
    Deno.chdir(cwd)
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test("the repository is known and trusted by its new name alone", async () => {
  const openbao = await Deno.readTextFile(
    new URL("../deploy/openbao.sh", import.meta.url),
  )
  const pipelines = /^PIPELINES=\(([^)]*)\)/m.exec(openbao)![1].split(/\s+/)
  builder.env.branch = "main"
  builder.env.tag = undefined
  builder.env.pullRequest = "false"
  try {
    for (
      const [name, known] of [["divvun-msproofing", true], [
        "msgrammar",
        false,
      ]] as const
    ) {
      builder.env.repoName = name
      builder.env.repoPath = `divvun/${name}`
      strictEqual(isTrustedReleaseContext(builder.env), known, name)
      strictEqual(pipelines.includes(name), known, name)
      if (known) ok((await ciPipeline(nothing)).steps.length > 2)
      else await rejects(ciPipeline(nothing), /Unknown repo: msgrammar/)
    }
  } finally {
    builder.env.repoName = "divvun-msproofing"
    builder.env.repoPath = "divvun/divvun-msproofing"
  }
})
