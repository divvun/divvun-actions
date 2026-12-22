import { deepStrictEqual, match, ok, rejects } from "node:assert/strict"
import * as path from "@std/path"
import {
  type CommandStep,
  type Step,
  validatePipeline,
} from "~/builder/pipeline.ts"
import { commandRequiresTrustedContext } from "~/util/privileged_action.ts"
import { makeTempDir } from "~/util/temp.ts"
import { isTrustedReleaseContext } from "~/util/trusted_context.ts"

Deno.env.set("BUILDKITE", "true")
Deno.env.set("BUILDKITE_REPO", "git@github.com:divvun/windivvun-service.git")
Deno.env.delete("BUILDKITE_PLUGINS")

const builder = await import("~/builder.ts")
const { createCiPipeline } = await import("~/cli.ts")
const { pahkatRelease } = await import("~/pipelines/system-speller.ts")
const {
  runWindivvunInstaller,
  runWindivvunPublish,
  runWindivvunTest,
  WINDIVVUN,
} = await import("~/pipelines/windivvun.ts")
const { MACDIVVUN, runMacdivvunInstaller, runMacdivvunPahkatPublish } =
  await import("~/pipelines/macdivvun.ts")

const DEV = "2.0.0-dev.20261222T120000Z+build.5"

const REPOSITORIES = {
  "windivvun-service": {
    "Cargo.toml":
      '[package]\nname = "windivvun"\nversion = "2.0.0"\nlicense = "MIT"\n',
    "installer/outto.toml": '[package]\nid = "no.divvun.windivvun"\n',
  },
  "macdivvun-service": {
    "project.yml": 'settings:\n  base:\n    MARKETING_VERSION: "2.0.0"\n',
    "installer/outto.macos.toml":
      '[package]\nid = "no.divvun.MacDivvun"\nmin_macos_version = "12.0"\n',
  },
}
type Repository = keyof typeof REPOSITORIES
const NAMES = Object.keys(REPOSITORIES) as Repository[]

type Build = {
  owner?: string
  branch?: string
  tag?: string
  pullRequest?: string
}

function setBuild(repo: Repository, build: Build = {}) {
  builder.env.repoName = repo
  builder.env.repoPath = `${build.owner ?? "divvun"}/${repo}`
  builder.env.branch = build.branch ?? "main"
  builder.env.tag = build.tag
  builder.env.pullRequest = build.pullRequest ?? "false"
  builder.env.buildNumber = "5"
  builder.env.buildTimestamp = "2026-12-22T12:00:00.000Z"
}

// Stand-ins for what the steps run. Each writes its command line down in $LOG.
const COMMANDS: Record<string, string> = {
  "buildkite-agent": `case "$1 $2" in
  "artifact upload")
    mkdir -p "$ARTIFACTS/$(dirname "$3")"
    cp "$3" "$ARTIFACTS/$3" ;;
  "artifact download")
    to="$(cd "$4" && pwd)"
    cd "$ARTIFACTS"
    found=1
    for file in $(find * -type f); do
      case "$file" in
        $3) mkdir -p "$to/$(dirname "$file")"; cp "$file" "$to/$file"; found=0 ;;
      esac
    done
    exit $found ;;
esac`,
  outto: 'echo "outto 0.1.0\${OUTTO_BUILD-+build.9999}"',
  deno: `echo "signer \${DIVVUN_OUTTO_SIGNER:-none}" >> "$LOG"
while [ "$1" != --output ]; do shift; done
echo installer > "$2"`,
  rsigncode: 'exit "\${UNSIGNED:-0}"',
  lipo: `case "$2" in
  */sfx) echo "\${OUTTO_ARCHS:-x86_64 arm64}" ;;
  *) echo x86_64 arm64 ;;
esac`,
  arch: "",
  gh: `echo '{"path": "LICENSE", "license": {"spdx_id": "MIT"}}'`,
  codesign: "",
  xcrun: "",
}

type Job = {
  /** The stand-ins' command lines, without this job's own directories. */
  log: () => string[]
  /** Every artifact uploaded, by its path. */
  artifacts: () => Promise<string[]>
  /** Upload one, as an earlier step would have. */
  upload: (artifact: string, source?: string) => Promise<void>
}

/** Run `body` in a checkout of `repo`, with only stand-ins to run. */
async function inJob(
  repo: Repository,
  env: Record<string, string>,
  body: (job: Job) => Promise<void>,
) {
  await using dir = await makeTempDir({ prefix: "system-speller-test-" })
  const root = await Deno.realPath(dir.path)
  const at = (...parts: string[]) => path.join(root, ...parts)
  const write = async (file: string, text: string, mode?: number) => {
    await Deno.mkdir(path.dirname(file), { recursive: true })
    await Deno.writeTextFile(file, text, { mode })
  }
  for (const [name, script] of Object.entries(COMMANDS)) {
    await write(
      at("bin", name),
      `#!/bin/sh\nset -eu\necho "${name} $*" >> "$LOG"\n${script}\n`,
      0o755,
    )
  }
  for (const [name, text] of Object.entries(REPOSITORIES[repo])) {
    await write(at("checkout", name), text)
  }
  await write(
    at("checkout/scripts/installer.sh"),
    `#!/bin/sh
set -eu
echo "installer.sh unsigned=\${MACDIVVUN_UNSIGNED:-0}" >> "$LOG"
mkdir -p build/MacDivvun.app/Contents/MacOS
touch build/MacDivvun.app/Contents/MacOS/sfx
`,
    0o755,
  )
  await write(at("log"), "")
  await Deno.mkdir(at("artifacts"))

  const variables: Record<string, string> = {
    ...env,
    PATH: `${at("bin")}:${Deno.env.get("PATH")}`,
    LOG: at("log"),
    ARTIFACTS: at("artifacts"),
  }
  const before = Object.keys(variables).map((name) =>
    [name, Deno.env.get(name)] as const
  )
  const cwd = Deno.cwd()
  Deno.chdir(at("checkout"))
  for (const [name, value] of Object.entries(variables)) {
    Deno.env.set(name, value)
  }
  try {
    await body({
      log: () => Deno.readTextFileSync(at("log")).trim().split("\n"),
      artifacts: async () => {
        const { stdout } = await new Deno.Command("find", {
          args: [".", "-type", "f"],
          cwd: at("artifacts"),
        }).output()
        return new TextDecoder().decode(stdout).split("\n")
          .filter((line) => line !== "").map((line) => line.slice(2)).sort()
      },
      upload: async (artifact, source) => {
        await write(at("artifacts", artifact), "")
        if (source) await Deno.copyFile(source, at("artifacts", artifact))
      },
    })
  } finally {
    Deno.chdir(cwd)
    for (const [name, value] of before) {
      if (value === undefined) Deno.env.delete(name)
      else Deno.env.set(name, value)
    }
  }
}

async function steps(
  repo: Repository,
  build: Build,
): Promise<Map<string, CommandStep>> {
  setBuild(repo, build)
  let steps: Step[] = []
  await inJob(repo, {}, async () => {
    const pipeline = await createCiPipeline()
    validatePipeline(pipeline)
    steps = pipeline.steps
  })
  return new Map((steps as CommandStep[]).map((step) => [step.key!, step]))
}

const lines = (step: CommandStep | undefined) => [step?.command ?? []].flat()

const posix = { ignore: Deno.build.os === "windows" }
const mac = { ignore: Deno.build.os !== "darwin" }

Deno.test({
  name: "every build tests and packs, and only main and version tags publish",
  ...posix,
  fn: async () => {
    const checks = {
      "windivvun-service": ["build", "test", "installer"],
      "macdivvun-service": ["build", "installer"],
    }
    for (const repo of NAMES) {
      for (
        const [build, version, publishes] of [
          [{}, DEV, true],
          [{ tag: "v2.0.0-beta.1" }, "2.0.0-beta.1", true],
          [{ tag: "v2.0.0" }, "2.0.0", true],
          [{ branch: "feature" }, DEV, false],
          [{ pullRequest: "7" }, DEV, false],
          [{ tag: "dev-latest" }, DEV, false],
          // A fork of the repository, under its name.
          [{ owner: "someone" }, DEV, false],
        ] as const
      ) {
        const all = await steps(repo, build)
        const what = `${repo} ${JSON.stringify(build)}`
        deepStrictEqual([...all.keys()], [
          ...checks[repo],
          ...(publishes ? ["publish", "pahkat-publish"] : []),
        ], what)
        deepStrictEqual(
          all.get("installer")!.label,
          `Installer ${version} (${publishes ? "signed" : "unsigned"})`,
          what,
        )
        deepStrictEqual(
          [...all.values()].flatMap(lines).some(commandRequiresTrustedContext),
          publishes,
          what,
        )
        if (publishes) {
          deepStrictEqual(
            all.get("publish")!.depends_on,
            checks[repo].slice(1),
            what,
          )
          deepStrictEqual(all.get("pahkat-publish")!.depends_on, "publish")
        }
      }
    }
  },
})

Deno.test({
  name: "a tag of another version, or that Pahkat does not take, fails at once",
  ...posix,
  fn: async () => {
    for (const repo of NAMES) {
      for (const tag of ["v2.1.0", "v2.0.0-foo", "speller/v2.0.0"]) {
        await rejects(
          steps(repo, { tag }),
          /is not a release of (Win|Mac)Divvun 2\.0\.0.*v2\.0\.0-beta\.1/,
          tag,
        )
      }
    }
  },
})

Deno.test({
  name: "WinDivvun is built for x64 and Arm64, MacDivvun tested on both Macs",
  ...posix,
  fn: async () => {
    const windows = lines((await steps("windivvun-service", {})).get("build"))
    for (const target of ["x86_64", "aarch64"]) {
      const triple = `${target}-pc-windows-msvc`
      for (
        const line of [
          `cargo xwin clippy --all-targets --locked --target ${triple} -- -D warnings`,
          `cargo xwin build --release --locked --target ${triple}`,
          `buildkite-agent artifact upload "target/${triple}/release/windivvun.dll"`,
          `buildkite-agent artifact upload "target/${triple}/release/windivvun.pdb"`,
        ]
      ) ok(windows.includes(line), line)
    }

    const macos = (await steps("macdivvun-service", {})).get("build")!
    deepStrictEqual(macos.env, { MACDIVVUN_VERSION: DEV })
    deepStrictEqual(lines(macos).slice(0, 4), [
      "scripts/native.sh",
      "scripts/test.sh",
      "PATH=/usr/bin:$$PATH arch -x86_64 /bin/sh scripts/test.sh",
      "scripts/build.sh",
    ])
  },
})

Deno.test("both repositories are trusted, on main and version tags alone", async () => {
  const openbao = await Deno.readTextFile(
    new URL("../deploy/openbao.sh", import.meta.url),
  )
  const pipelines = /^PIPELINES=\(([^)]*)\)/m.exec(openbao)![1].split(/\s+/)
  for (const repo of NAMES) {
    ok(pipelines.includes(repo), `${repo} may not log in to OpenBao`)
    for (
      const [build, trusted] of [
        [{}, true],
        [{ tag: "v2.0.0" }, true],
        [{ branch: "master" }, false],
        [{ branch: "develop" }, false],
        [{ owner: "someone" }, false],
      ] as const
    ) {
      setBuild(repo, build)
      deepStrictEqual(
        isTrustedReleaseContext(builder.env),
        trusted,
        `${repo} ${JSON.stringify(build)}`,
      )
    }
  }
})

const X64_DLL = "target/x86_64-pc-windows-msvc/release/windivvun.dll"
const ARM64_DLL = "target/aarch64-pc-windows-msvc/release/windivvun.dll"

Deno.test({
  name: "WinDivvun's installer is signed on main, checked, and publishable",
  ...posix,
  fn: async () => {
    setBuild("windivvun-service")
    await inJob("windivvun-service", {}, async (job) => {
      await job.upload(X64_DLL)
      await job.upload(ARM64_DLL)
      await runWindivvunInstaller()

      const log = job.log()
      const build = log.find((line) => line.startsWith("deno "))!
      match(
        build,
        new RegExp(
          `^deno run -A scripts/build-installer\\.ts --x64 \\S+/${X64_DLL} ` +
            `--arm64 \\S+/${ARM64_DLL} --version \\S+ --output ` +
            `\\S+/windivvun_${DEV.replace("+", "\\+")}_windows\\.exe ` +
            `--sign call %DIVVUN_OUTTO_SIGNER% sign `,
        ),
      )
      ok(log.some((line) => /^signer ".*divvun-actions\.bat"$/.test(line)))
      ok(log.some((line) => /^rsigncode verify --in \S+\.exe$/.test(line)))
      ok(
        (await job.artifacts()).includes(
          `pahkat/windivvun/windivvun_${DEV}_windows.exe.pahkat`,
        ),
      )
    })
  },
})

Deno.test({
  name: "nothing is uploaded of a WinDivvun installer that is not signed",
  ...posix,
  fn: async () => {
    setBuild("windivvun-service")
    await inJob("windivvun-service", { UNSIGNED: "1" }, async (job) => {
      await job.upload(X64_DLL)
      await job.upload(ARM64_DLL)
      await rejects(
        runWindivvunInstaller(),
        /rsigncode \["verify".*exited with code 1/,
      )
      deepStrictEqual(await job.artifacts(), [ARM64_DLL, X64_DLL])
    })
  },
})

Deno.test({
  name: "a branch's WinDivvun installer is named unsigned, and not published",
  ...posix,
  fn: async () => {
    setBuild("windivvun-service", { branch: "feature" })
    await inJob("windivvun-service", {}, async (job) => {
      await job.upload(X64_DLL)
      await job.upload(ARM64_DLL)
      await runWindivvunInstaller()
      ok(!job.log().some((line) => /--sign|rsigncode/.test(line)))
      const unsigned = `windivvun_${DEV}_windows.UNSIGNED.exe`
      ok((await job.artifacts()).includes(unsigned))

      // Even where a build that publishes finds it, under either name.
      setBuild("windivvun-service")
      await job.upload(`pahkat/windivvun/${unsigned}.pahkat`)
      await rejects(runWindivvunPublish(), /No build artifact matches/)
    })
  },
})

Deno.test({
  name: "a test program that fails on Windows fails the step",
  ...posix,
  fn: async () => {
    setBuild("windivvun-service")
    await inJob("windivvun-service", {}, async (job) => {
      await rejects(runWindivvunTest(), "there are none")

      const program = async (name: string, exit: number) => {
        await Deno.writeTextFile(
          name,
          `#!/bin/sh\necho "ran ${name}" >> "$LOG"\nexit ${exit}\n`,
          { mode: 0o755 },
        )
        await job.upload(`windivvun-tests/${name}`, name)
      }
      await program("a.exe", 0)
      await program("b.exe", 0)
      await runWindivvunTest()
      deepStrictEqual(
        job.log().filter((line) => line.startsWith("ran ")).sort(),
        ["ran a.exe", "ran b.exe"],
      )
      await program("a.exe", 1)
      await rejects(runWindivvunTest(), /exited with code 1/)
    })
  },
})

Deno.test({
  name: "each is published under its id in the old index",
  ...posix,
  fn: async () => {
    const version = "2.0.0-beta.1"
    for (
      const [speller, repo, file, expected] of [
        [WINDIVVUN, "windivvun-service", "windows.exe", {
          kind: "outto-windows",
          outtoId: "no.divvun.windivvun",
          arch: ["x86_64", "aarch64"],
          minOsVersion: undefined,
        }],
        [MACDIVVUN, "macdivvun-service", "macos.app.zip", {
          kind: "outto-macos",
          outtoId: "no.divvun.MacDivvun",
          arch: ["x86_64", "aarch64"],
          minOsVersion: "12.0",
        }],
      ] as const
    ) {
      setBuild(repo, { tag: `v${version}` })
      await inJob(repo, {}, async (job) => {
        const { id } = speller
        const name = `${id}_${version}_${file}`
        await job.upload(`pahkat/${id}/${name}.pahkat`)
        using dir = await makeTempDir()
        const release = await pahkatRelease(speller, dir.path)
        deepStrictEqual(
          [release.package, release.version, release.tag],
          [repo.replace("-service", ""), version, `v${version}`],
        )
        deepStrictEqual(release.metadata.license, "MIT")
        const [{ path: installer, ...artifact }] = release.artifacts
        deepStrictEqual(path.basename(installer), name)
        deepStrictEqual(artifact, expected)
      })
    }
  },
})

/** Leave MacDivvun's programs as its build step does. */
async function uploadPrograms(job: Job) {
  for (
    const program of [
      "MacDivvun.service/Contents/MacOS/MacDivvun",
      "MacDivvunPreferences.app/Contents/MacOS/MacDivvunPreferences",
    ]
  ) {
    await Deno.mkdir(path.dirname(`built/${program}`), { recursive: true })
    await Deno.writeTextFile(`built/${program}`, "")
  }
  const { success } = await new Deno.Command("ditto", {
    args: ["-c", "-k", "built", "built.zip"],
  }).output()
  ok(success)
  await job.upload("macdivvun-programs.zip", "built.zip")
}

const log = (line: string) =>
  Deno.writeTextFile(Deno.env.get("LOG")!, `${line}\n`, { append: true })
const sign = (bundle: string) => log(`sign ${bundle}`)

Deno.test({
  name:
    "MacDivvun's programs are signed before they are packed, then all of it",
  ...mac,
  fn: async () => {
    setBuild("macdivvun-service")
    await inJob("macdivvun-service", {}, async (job) => {
      await uploadPrograms(job)
      await runMacdivvunInstaller(sign)
      deepStrictEqual(
        job.log().filter((line) =>
          !/^(buildkite-agent|outto|lipo) /.test(line)
        ),
        [
          "sign build/programs/MacDivvun.service",
          "sign build/programs/MacDivvunPreferences.app",
          "installer.sh unsigned=0",
          "sign build/MacDivvun.app",
          "codesign --verify --strict build/MacDivvun.app",
          "xcrun stapler validate build/MacDivvun.app",
          "arch -arm64 build/MacDivvun.app/Contents/MacOS/sfx --version",
          "arch -x86_64 build/MacDivvun.app/Contents/MacOS/sfx --version",
        ],
      )
      deepStrictEqual(await job.artifacts(), [
        "macdivvun-programs.zip",
        `pahkat/macdivvun/macdivvun_${DEV}_macos.app.zip.pahkat`,
      ])
    })
  },
})

Deno.test({
  name: "a branch's MacDivvun installer is unsigned, and not published",
  ...mac,
  fn: async () => {
    setBuild("macdivvun-service", { pullRequest: "7" })
    await inJob("macdivvun-service", {}, async (job) => {
      await uploadPrograms(job)
      await runMacdivvunInstaller(sign)
      ok(job.log().includes("installer.sh unsigned=1"))
      ok(!job.log().some((line) => line.startsWith("sign ")))
      deepStrictEqual(await job.artifacts(), [
        "macdivvun-programs.zip",
        `macdivvun_${DEV}_macos.UNSIGNED.app.zip`,
      ])

      setBuild("macdivvun-service")
      await rejects(runMacdivvunPahkatPublish(), /No build artifact matches/)
    })
  },
})

Deno.test({
  name: "an outto for one kind of Mac stops MacDivvun's installer",
  ...mac,
  fn: async () => {
    setBuild("macdivvun-service")
    await inJob("macdivvun-service", { OUTTO_ARCHS: "arm64" }, async (job) => {
      await uploadPrograms(job)
      await rejects(
        runMacdivvunInstaller(sign),
        /sfx is for arm64, and has to be for arm64 and x86_64: .*universal-apple-darwin/,
      )
      deepStrictEqual(await job.artifacts(), ["macdivvun-programs.zip"])
      ok(!job.log().includes("sign build/MacDivvun.app"))
    })
  },
})

Deno.test({
  name: "an outto that is too old stops both installers before anything else",
  ...posix,
  fn: async () => {
    for (
      const [repo, installer] of [
        ["windivvun-service", runWindivvunInstaller],
        ["macdivvun-service", () => runMacdivvunInstaller(sign)],
      ] as const
    ) {
      setBuild(repo)
      await inJob(repo, { OUTTO_BUILD: "+build.35" }, async (job) => {
        await rejects(installer(), /outto 0\.1\.0\+build\.35.*too old/)
        deepStrictEqual(job.log(), ["outto --version"])
      })
    }
  },
})

Deno.test({
  name: "an outto built by hand packs nothing that is published",
  ...posix,
  fn: async () => {
    const env = { OUTTO_BUILD: "" }
    for (
      const [repo, installer] of [
        ["windivvun-service", runWindivvunInstaller],
        ["macdivvun-service", () => runMacdivvunInstaller(sign)],
      ] as const
    ) {
      setBuild(repo)
      await inJob(repo, env, async (job) => {
        await rejects(installer(), /outto 0\.1\.0, which has no build number/)
        deepStrictEqual(await job.artifacts(), [])
      })
    }

    setBuild("windivvun-service", { branch: "feature" })
    await inJob("windivvun-service", env, async (job) => {
      await job.upload(X64_DLL)
      await job.upload(ARM64_DLL)
      await runWindivvunInstaller()
      deepStrictEqual((await job.artifacts()).length, 3)
    })
  },
})
