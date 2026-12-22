import { deepStrictEqual, ok, rejects, strictEqual } from "node:assert/strict"
import { type CommandStep, validatePipeline } from "~/builder/pipeline.ts"
import * as path from "@std/path"
import * as toml from "@std/toml"
import { makeTempDir } from "~/util/temp.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:divvun/msgrammar.git")
Deno.env.delete("BUILDKITE_PLUGINS")
const {
  MSGRAMMAR_PAYLOADS,
  MSGRAMMAR_TARGET,
  msgrammarManifest,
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
    const pipeline = await createCiPipeline()
    validatePipeline(pipeline)
    strictEqual(msgrammarReleaseMode(), mode)
    strictEqual(pipeline.steps.length, mode ? 3 : 2)
    const step = pipeline.steps[0] as CommandStep
    strictEqual(step.key, "check-build-x86_64-pc-windows-msvc")
    strictEqual(step.command, "pwsh -NoProfile -File scripts/buildkite.ps1")
    deepStrictEqual(step.agents, { queue: "windows" })
    deepStrictEqual(step.plugins, [
      `ssh://git@github.com/divvun/divvun-actions.git#${target.gitHash}`,
    ])
    strictEqual(step.timeout_in_minutes, 45)
    ok(!step.soft_fail)
    ok(!step.allow_dependency_failure)
    ok(!step.skip)
    const installer = pipeline.steps[1] as CommandStep
    strictEqual(installer.depends_on, step.key)
    strictEqual(installer.command, "divvun-actions run msgrammar-installer")
    deepStrictEqual(installer.agents, { queue: "windows" })
    if (mode) {
      const publish = pipeline.steps[2] as CommandStep
      deepStrictEqual(publish.depends_on, [step.key, installer.key])
      strictEqual(publish.command, "divvun-actions run msgrammar-publish")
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

Deno.test("msgrammar registers with Word on install, and unregisters on uninstall", () => {
  const manifest = toml.parse(msgrammarManifest(".", "0.1.0"))
  const pkg = manifest.package as Record<string, unknown>
  strictEqual(pkg.id, "no.divvun.msgrammar")
  strictEqual(pkg.architecture, "x64")
  strictEqual(pkg.privileges, "user")
  strictEqual(pkg.default_dir, "#{localappdata}/Divvun/WordAddin/setup")
  deepStrictEqual(manifest.reboot, { restart_manager: false })
  const files = (manifest.files as Array<{ source: string }>).map((file) =>
    file.source
  )
  deepStrictEqual(files, [
    "divvun_msproofing_addin.dll",
    "divvun-msproofing-worker.exe",
    "divvun-msproofing-install.exe",
    "divvun-msproofing-probe.exe",
    "Install-WordAddin.ps1",
    "Register-WordAddin.ps1",
    "New-WordAddinPackage.ps1",
    "INSTALL.md",
  ])
  // Each has to succeed: a failed registration is a failed install, and a
  // failed unregistration leaves the add-in installed.
  const powershell = {
    command: "#{sys}/WindowsPowerShell/v1.0/powershell.exe",
    wait: true,
    show: "hidden",
    required: true,
  }
  deepStrictEqual(manifest.run, [
    {
      ...powershell,
      phase: "after_install",
      arguments:
        '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "#{app}/Install-WordAddin.ps1"',
    },
    {
      ...powershell,
      phase: "before_uninstall",
      arguments:
        "-NoProfile -NonInteractive -Command \"if (Get-Process WINWORD -ErrorAction SilentlyContinue) { [Console]::Error.WriteLine('Close Word and uninstall again.'); exit 1 }\"",
    },
    {
      ...powershell,
      phase: "before_uninstall",
      arguments:
        '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "#{app}/Register-WordAddin.ps1" -Unregister',
    },
  ])
  strictEqual(manifest.registry, undefined)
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
while [ "$1" != --output ]; do shift; done
echo installer > "$2"
`,
      0o755,
    )
    await write(
      "checkout/Cargo.toml",
      '[workspace.package]\nversion = "0.1.0"\n',
    )
    await write("checkout/docs/install.md", "")
    for (
      const name of [
        "Install-WordAddin",
        "Register-WordAddin",
        "New-WordAddinPackage",
      ]
    ) await write(`checkout/scripts/${name}.ps1`, "")

    const release = "target/x86_64-pc-windows-msvc/release"
    const files = []
    for (const name of MSGRAMMAR_PAYLOADS) {
      const file = await write(`artifacts/${release}/${name}`, name)
      files.push({
        path: `${release}/${name}`,
        bytes: name.length,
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

Deno.test("msgrammar registration keeps unknown repositories rejected", async () => {
  builder.env.repoName = "unrecognized-msgrammar-repo"
  try {
    await rejects(
      createCiPipeline(),
      /Unknown repo: unrecognized-msgrammar-repo/,
    )
  } finally {
    builder.env.repoName = "msgrammar"
  }
})
