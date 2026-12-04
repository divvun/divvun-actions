import { ml_dsa87 } from "@noble/post-quantum/ml-dsa.js"
import { encodeBase64 } from "@std/encoding/base64"
import * as path from "@std/path"
import {
  deepStrictEqual,
  ok,
  rejects,
  strictEqual,
  throws,
} from "node:assert/strict"
import {
  blake3Hash,
  checkRelease,
  type CiKey,
  commentFields,
  createSignedChecksums,
  type Release,
  trustedComment,
  verifyHybridSignature,
} from "./hash.ts"
import { makeTempDir } from "./temp.ts"

const COMMIT = "4f2c0a9e7b1d3c5e6f8a9b0c1d2e3f4a5b6c7d8e"

const RELEASE: Release = {
  repo: "giellalt/lang-sme",
  tag: "speller-sme/v4.5.2",
  package: "main/speller-sme",
  version: "4.5.2",
  commit: COMMIT,
}

const TOOL_RELEASE: Release = {
  repo: "divvun/box",
  tag: "v0.3.0",
  version: "0.3.0",
  commit: COMMIT,
}

const DUMMY_KEY: CiKey = {
  addr: "https://vault.test",
  token: "test-token",
  name: "pahkat-ci-key",
}

Deno.test("the trusted comment names the release in quoted Styx", () => {
  strictEqual(
    trustedComment(RELEASE),
    `repo "giellalt/lang-sme", tag "speller-sme/v4.5.2", package "main/speller-sme", version "4.5.2", commit "${COMMIT}"`,
  )
  strictEqual(
    trustedComment(TOOL_RELEASE),
    `repo "divvun/box", tag "v0.3.0", version "0.3.0", commit "${COMMIT}"`,
  )
  throws(() => trustedComment({ ...RELEASE, tag: 'v1"2' }))
  throws(() => trustedComment({ ...RELEASE, version: "" }))
})

Deno.test("BLAKE3SUMS takes only bare file names and tool releases", async () => {
  await rejects(createSignedChecksums([], DUMMY_KEY, TOOL_RELEASE))
  await rejects(createSignedChecksums(["dist/a.tgz"], DUMMY_KEY, TOOL_RELEASE))
  await rejects(createSignedChecksums(["a b.tgz"], DUMMY_KEY, TOOL_RELEASE))
  await rejects(
    createSignedChecksums(["a.tgz", "a.tgz"], DUMMY_KEY, TOOL_RELEASE),
  )
  await rejects(createSignedChecksums(["a.tgz"], DUMMY_KEY, RELEASE))
})

type VectorCase = {
  name: string
  label: "pahkat key list v1" | "pahkat plan v1" | "pahkat attestation v1"
  document: string
  signature: string
  valid: boolean
}

type Vectors = {
  minisign_public_key: string
  ml_dsa_public_key: string
  cases: VectorCase[]
}

Deno.test("verifyHybridSignature matches pahkat-protocol's test vectors", async () => {
  const vectors = JSON.parse(
    await Deno.readTextFile(
      new URL("./testdata/signatures.json", import.meta.url),
    ),
  ) as Vectors
  const encoder = new TextEncoder()
  for (const c of vectors.cases) {
    const check = verifyHybridSignature({
      label: c.label,
      document: encoder.encode(c.document),
      signature: c.signature,
      minisignKey: vectors.minisign_public_key,
      mlDsaKey: vectors.ml_dsa_public_key,
    })
    if (c.valid) {
      const comment = await check
      ok(comment.length > 0, `${c.name}: expected a trusted comment`)
    } else {
      await rejects(check, `${c.name}: expected invalid vector to be refused`)
    }
  }
})

Deno.test("createSignedChecksums stages only named files and passes transit args to pahkat attest", async () => {
  using scratch = await makeTempDir({ prefix: "signed-checksums-test-" })
  const artifact = "box_0.3.0_linux_x86_64.tgz"
  await Deno.writeTextFile(path.join(scratch.path, artifact), "artifact\n")
  await Deno.writeTextFile(
    path.join(scratch.path, "extra-file.txt"),
    "must not be staged\n",
  )

  const recordPath = path.join(scratch.path, "recorded.json")
  const stubPath = path.join(scratch.path, "fake-pahkat")
  await Deno.writeTextFile(
    stubPath,
    `#!/usr/bin/env bash
set -euo pipefail
dir="$2"
ls -1 "$dir" > "${recordPath}.files"
printf '%s\\n' "$@" > "${recordPath}.args"
printf '%s\\n%s\\n' "$PAHKAT_OPENBAO_ADDR" "$PAHKAT_OPENBAO_TOKEN" > "${recordPath}.env"
printf '0000000000000000000000000000000000000000000000000000000000000000  %s\\n' "${artifact}" > "$dir/BLAKE3SUMS"
printf 'sig\\n' > "$dir/BLAKE3SUMS.minisig"
printf '{"outcome":"attested"}\\n'
`,
  )
  await Deno.chmod(stubPath, 0o755)

  const { checksumFile, signatureFile } = await createSignedChecksums(
    [artifact],
    DUMMY_KEY,
    TOOL_RELEASE,
    scratch.path,
    stubPath,
  )
  strictEqual(checksumFile, path.join(scratch.path, "BLAKE3SUMS"))
  strictEqual(signatureFile, path.join(scratch.path, "BLAKE3SUMS.minisig"))
  strictEqual(
    (await Deno.readTextFile(`${recordPath}.files`)).trim(),
    artifact,
  )
  deepStrictEqual(
    (await Deno.readTextFile(`${recordPath}.env`)).trim().split("\n"),
    [DUMMY_KEY.addr, DUMMY_KEY.token],
  )
  const args = (await Deno.readTextFile(`${recordPath}.args`)).trim().split(
    "\n",
  )
  strictEqual(args[0], "attest")
  deepStrictEqual(args.slice(2), [
    "--tool",
    "--version",
    TOOL_RELEASE.version,
    "--repo",
    TOOL_RELEASE.repo,
    "--tag",
    TOOL_RELEASE.tag,
    "--commit",
    TOOL_RELEASE.commit,
    "--transit-key",
    DUMMY_KEY.name,
    "--json",
  ])
})

async function run(command: string, args: string[], cwd: string) {
  const { code, stderr } = await new Deno.Command(command, {
    args,
    cwd,
    stdin: "null",
    stdout: "null",
    stderr: "piped",
  }).output()
  if (code !== 0) {
    throw new Error(
      `${command} failed: ${new TextDecoder().decode(stderr)}`,
    )
  }
}

/** A hybrid pair, and a release of main/pahkat 3.0.0 signed with both halves. */
async function signed(dir: string) {
  await run("minisign", ["-G", "-W", "-p", "ci.pub", "-s", "ci.key"], dir)
  const key = (await Deno.readTextFile(path.join(dir, "ci.pub")))
    .trim().split("\n")[1]
  const mlDsa = ml_dsa87.keygen()
  const mlDsaKey = encodeBase64(mlDsa.publicKey)
  const file = "pahkat_3.0.0_linux_x86_64.pkt.box"
  const saved = path.join(dir, "pahkat.pkt.box")
  await Deno.writeTextFile(saved, "the CLI")
  const hash = await blake3Hash(saved)
  const sums = path.join(dir, "BLAKE3SUMS")
  const sumsText = `${hash}  ${file}\n`
  await Deno.writeTextFile(sums, sumsText)
  const comment = trustedComment({
    repo: "divvun/pahkat-next",
    tag: "dev-latest",
    package: "main/pahkat",
    version: "3.0.0",
    commit: COMMIT,
  })
  await run("minisign", [
    "-S",
    "-s",
    "ci.key",
    "-m",
    "BLAKE3SUMS",
    "-t",
    comment,
  ], dir)
  const minisignText = await Deno.readTextFile(`${sums}.minisig`)
  const message = new TextEncoder().encode(
    `pahkat attestation v1\n${comment}\n${sumsText}`,
  )
  const mlDsaSig = encodeBase64(ml_dsa87.sign(message, mlDsa.secretKey))
  const hybridText =
    `${minisignText}untrusted comment: ML-DSA-87 signature\n${mlDsaSig}\n`
  await Deno.writeTextFile(`${sums}.minisig`, hybridText)
  return {
    sums,
    signature: `${sums}.minisig`,
    minisignOnly: minisignText,
    hybridText,
    saved,
    file,
    name: "main/pahkat",
    version: "3.0.0",
    key,
    mlDsaKey,
  }
}

Deno.test("a fetched release runs only when both halves of its attestation hold", async () => {
  using dir = await makeTempDir()
  const release = await signed(dir.path)
  await checkRelease(release)

  await rejects(checkRelease({ ...release, version: "3.0.1" }), /signed for/)
  await rejects(
    checkRelease({ ...release, name: "main/kbdgen" }),
    /signed for/,
  )
  await rejects(
    checkRelease({ ...release, file: "other.pkt.box" }),
    /not the file its BLAKE3SUMS lists/,
  )
  await rejects(
    checkRelease({
      ...release,
      key: "RWQkp7YVzweZBSfw15ZgnFk5JC2XL7RpuRMf+Py/i+THc1JMVpUzBR3r",
    }),
    /does not verify/,
  )
  await rejects(
    checkRelease({
      ...release,
      mlDsaKey: encodeBase64(ml_dsa87.keygen().publicKey),
    }),
    /ML-DSA-87 half does not verify/,
  )

  const alone = path.join(dir.path, "alone.minisig")
  await Deno.writeTextFile(alone, release.minisignOnly)
  await rejects(
    checkRelease({ ...release, signature: alone }),
    /missing ML-DSA-87 half/,
  )

  await Deno.writeTextFile(release.saved, "another CLI")
  await rejects(checkRelease(release), /not the file its BLAKE3SUMS lists/)
})

Deno.test("a trusted comment's fields are read quoted, as signed, or bare", () => {
  const expected = new Map([
    ["repo", RELEASE.repo],
    ["tag", RELEASE.tag],
    ["package", RELEASE.package!],
    ["version", RELEASE.version],
    ["commit", COMMIT],
  ])
  deepStrictEqual(commentFields(trustedComment(RELEASE)), expected)
  deepStrictEqual(
    commentFields(
      `repo giellalt/lang-sme, tag speller-sme/v4.5.2, package main/speller-sme, version 4.5.2, commit ${COMMIT}`,
    ),
    expected,
  )
  deepStrictEqual(commentFields('package "main/pahkat" junk'), new Map())
  deepStrictEqual(commentFields(""), new Map())
})
