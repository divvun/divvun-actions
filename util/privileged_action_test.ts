import { deepStrictEqual, equal, ok } from "node:assert/strict"
import type { BuildkitePipeline } from "~/builder/pipeline.ts"
import type { Env } from "~/util/env.ts"
import {
  commandRequiresTrustedContext,
  isPrivilegedPipelineAction,
  omittedStepsNotice,
  securePipelineForContext,
} from "~/util/privileged_action.ts"

const env = {
  branch: "main",
  tag: undefined,
  pullRequest: "42",
  repoHost: "github.com",
  repoPath: "divvun/box",
} satisfies Pick<
  Env,
  "branch" | "tag" | "pullRequest" | "repoHost" | "repoPath"
>

Deno.test("privileged action classification is fail-closed for mutations and signing", () => {
  for (
    const action of [
      "box-publish",
      "lang-proofing-deploy",
      "teaksta-bump-manifest",
      "macos-sign",
      "donate-speech-build-ios",
    ]
  ) {
    ok(isPrivilegedPipelineAction(action), action)
  }
  ok(
    isPrivilegedPipelineAction("divvun-actions-build-image", ["linux", "push"]),
  )
  equal(
    isPrivilegedPipelineAction("divvun-actions-build-image", [
      "linux",
      "no-push",
    ]),
    false,
  )
  equal(isPrivilegedPipelineAction("lang-speller-test"), false)
  ok(commandRequiresTrustedContext("divvun-actions sign app.exe"))
  ok(commandRequiresTrustedContext("divvun-actions run box-publish"))
  equal(commandRequiresTrustedContext("cargo test --all"), false)
})

Deno.test("untrusted pipelines retain builds and tests but omit privileged groups and steps", () => {
  const pipeline: BuildkitePipeline = {
    steps: [
      { key: "test", command: "cargo test --all" },
      {
        group: "release",
        steps: [
          {
            key: "sign",
            command: ["download artifact", "divvun-actions sign app.exe"],
          },
          { key: "publish", command: "divvun-actions run box-publish" },
        ],
      },
      {
        key: "unsigned-package",
        depends_on: "sign",
        command: "package --unsigned",
      },
      { key: "deploy", command: "divvun-actions run borealium-deploy" },
    ],
  }

  deepStrictEqual(securePipelineForContext(pipeline, env), {
    steps: [
      { key: "test", command: "cargo test --all" },
      {
        key: "unsigned-package",
        command: "package --unsigned",
      },
    ],
  })
  equal(
    securePipelineForContext(pipeline, { ...env, pullRequest: "false" }),
    pipeline,
  )
})

Deno.test("an untrusted build names the privileged steps it left out, and why", () => {
  const pipeline: BuildkitePipeline = {
    steps: [
      { key: "build", label: "Build", command: "cargo build" },
      {
        group: "box macos",
        steps: [{
          key: "sign",
          label: "Sign",
          command: "divvun-actions sign box",
        }],
      },
      { key: "deploy", command: "divvun-actions run box-publish" },
      {
        key: "release-only",
        branches: ["release/*", "!release/old"],
        command: "divvun-actions run box-publish",
      },
    ],
  }

  const omitted: string[] = []
  securePipelineForContext(pipeline, env, omitted)
  deepStrictEqual(omitted, ["box macos › Sign", "deploy"])

  const pullRequest = omittedStepsNotice(omitted, env)
  equal(pullRequest?.style, "info")
  ok(pullRequest?.body.includes("because it builds a pull request"))
  ok(pullRequest?.body.includes("- box macos › Sign\n- deploy"))

  const branch = omittedStepsNotice(omitted, {
    ...env,
    pullRequest: "false",
    branch: "feature",
  })
  ok(branch?.body.includes("it builds the branch `feature`, not `main`"))

  for (
    const [releaseBranch, expected] of [
      ["release/new", ["box macos › Sign", "deploy", "release-only"]],
      ["release/old", ["box macos › Sign", "deploy"]],
    ] as const
  ) {
    const onRelease: string[] = []
    securePipelineForContext(
      pipeline,
      { ...env, branch: releaseBranch },
      onRelease,
    )
    deepStrictEqual(onRelease, expected)
  }

  const unlisted = omittedStepsNotice(omitted, {
    ...env,
    pullRequest: "false",
    repoPath: "divvun/unlisted",
  })
  equal(unlisted?.style, "warning")
  ok(unlisted?.body.includes("divvun/unlisted is not one of the repositories"))
  ok(unlisted?.body.includes("deploy/openbao.sh"))

  const trusted: string[] = []
  securePipelineForContext(pipeline, { ...env, pullRequest: "false" }, trusted)
  deepStrictEqual(trusted, [])
  equal(omittedStepsNotice(trusted, env), null)
})
