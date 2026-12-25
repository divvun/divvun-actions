import { ml_dsa87 } from "@noble/post-quantum/ml-dsa.js"
import { crypto } from "@std/crypto/crypto"
import { decodeBase64 } from "@std/encoding/base64"
import * as path from "@std/path"
import type { Env } from "./env.ts"
import { makeTempDir, makeTempFile } from "./temp.ts"

const ML_DSA_PUBLIC_KEY_LEN = 2592
const ML_DSA_SIGNATURE_LEN = 4627

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("")
}

async function hashFile(
  algorithm: "BLAKE3" | "SHA-256",
  filePath: string,
): Promise<string> {
  const file = await Deno.open(filePath, { read: true })
  const hashBuffer = await crypto.subtle.digest(
    algorithm,
    file.readable as unknown as AsyncIterable<BufferSource>,
  )
  return toHex(new Uint8Array(hashBuffer))
}

export function blake3Hash(filePath: string): Promise<string> {
  return hashFile("BLAKE3", filePath)
}

export function sha256Hash(filePath: string): Promise<string> {
  return hashFile("SHA-256", filePath)
}

/**
 * The CI key pair in OpenBao's transit engine (`<name>` Ed25519 and
 * `<name>-ml-dsa` ML-DSA-87), and the OpenBao credentials used to sign
 * through it with `pahkat attest --transit-key`.
 */
export type CiKey = {
  addr: string
  token: string
  name: string
}

/**
 * What a release's signature vouches for, in its trusted comment. Pahkat
 * reads it (its attestation.comment): `package` is the package's id on the
 * Pahkat server, repository included, such as `main/speller-sme`, and only
 * releases published as Pahkat packages have one.
 */
export type Release = {
  /** The GitHub repository that built it, such as `giellalt/lang-sme`. */
  repo: string
  /** The tag of the GitHub release it is published under. */
  tag: string
  package?: string
  version: string
  /** The git commit it was built from, as 40 lowercase hex digits. */
  commit: string
}

/** The release this build makes, from its repository and commit. */
export function release(
  env: Pick<Env, "repoPath" | "commit">,
  fields: { tag: string; version: string; package?: string },
): Release {
  if (env.commit == null || !/^[0-9a-f]{40}$/.test(env.commit)) {
    throw new Error(
      `The build's commit ${env.commit} is not 40 lowercase hex digits`,
    )
  }
  return { repo: env.repoPath, commit: env.commit, ...fields }
}

/**
 * One line of Styx, every value a quoted string, which Pahkat reads as it
 * reads bare ones. A value with a quote, a backslash or anything but
 * printable ASCII is refused rather than escaped.
 */
export function trustedComment(release: Release): string {
  const fields: [string, string][] = [
    ["repo", release.repo],
    ["tag", release.tag],
  ]
  if (release.package != null) fields.push(["package", release.package])
  fields.push(["version", release.version], ["commit", release.commit])
  return fields.map(([name, value]) => {
    if (value === "" || !/^[\x20-\x7e]*$/.test(value) || /["\\]/.test(value)) {
      throw new Error(
        `The release's ${name} ${JSON.stringify(value)} cannot be signed`,
      )
    }
    return `${name} "${value}"`
  }).join(", ")
}

/**
 * Write BLAKE3SUMS for a release's files and sign it with the CI transit pair
 * through `pahkat attest --tool --transit-key`, its trusted comment naming
 * the release. The names are bare file names, which Pahkat and drb-kicker
 * match against asset names: with `directory` they are relative to it and
 * both outputs land there, otherwise relative to the working directory.
 */
export async function createSignedChecksums(
  files: string[],
  key: CiKey,
  release: Release,
  directory?: string,
  cli?: string,
): Promise<{ checksumFile: string; signatureFile: string }> {
  if (files.length === 0) {
    throw new Error("BLAKE3SUMS needs at least one file")
  }
  for (const file of files) {
    if (file === "" || /[\/\\\s]/.test(file)) {
      throw new Error(
        `BLAKE3SUMS lists bare file names, not ${JSON.stringify(file)}`,
      )
    }
  }
  if (new Set(files).size !== files.length) {
    throw new Error("BLAKE3SUMS lists each file once")
  }
  if (release.package != null) {
    throw new Error(
      `createSignedChecksums is for tool releases without a package (got ${release.package}); use publishRelease for Pahkat packages`,
    )
  }
  trustedComment(release)

  const baseDir = directory ?? "."
  using staging = await makeTempDir({ prefix: "pahkat-attest-" })
  for (const file of files) {
    const source = path.join(baseDir, file)
    const target = path.join(staging.path, file)
    try {
      await Deno.link(source, target)
    } catch {
      await Deno.copyFile(source, target)
    }
  }

  const pahkat = cli ?? await (await import("~/util/pahkat.ts")).pahkatCli()
  const { code, stdout } = await new Deno.Command(pahkat, {
    args: [
      "attest",
      staging.path,
      "--tool",
      "--version",
      release.version,
      "--repo",
      release.repo,
      "--tag",
      release.tag,
      "--commit",
      release.commit,
      "--transit-key",
      key.name,
      "--json",
    ],
    env: {
      PAHKAT_OPENBAO_ADDR: key.addr,
      PAHKAT_OPENBAO_TOKEN: key.token,
    },
    stdout: "piped",
    stderr: "inherit",
  }).output()

  if (code !== 0) {
    let reason: string | undefined
    try {
      reason = JSON.parse(new TextDecoder().decode(stdout)).reason
    } catch {
      // ignore non-JSON output
    }
    throw new Error(
      `pahkat attest --tool refused ${baseDir}: ${
        reason ?? `it exited with ${code}`
      }`,
    )
  }

  const checksumFile = path.join(baseDir, "BLAKE3SUMS")
  const signatureFile = `${checksumFile}.minisig`
  await Deno.copyFile(path.join(staging.path, "BLAKE3SUMS"), checksumFile)
  await Deno.copyFile(
    path.join(staging.path, "BLAKE3SUMS.minisig"),
    signatureFile,
  )

  return { checksumFile, signatureFile }
}

/**
 * The fields of a trusted comment: `name value` pairs joined by `, `, each
 * value quoted, as trustedComment writes it, or bare, as Styx also allows.
 * Empty for a comment of any other form.
 */
export function commentFields(comment: string): Map<string, string> {
  const fields = new Map<string, string>()
  const field = /([a-z]+) (?:"([^"\\]*)"|([^\s",]+))(?:, |$)/y
  while (field.lastIndex < comment.length) {
    const match = field.exec(comment)
    if (match == null) return new Map()
    fields.set(match[1], match[2] ?? match[3])
  }
  return fields
}

/**
 * Verify a six-line hybrid signature (minisign Ed25519 + ML-DSA-87) over
 * `document` with domain `label` against the key pair (`minisignKey`,
 * `mlDsaKey`), returning its trusted comment only when both halves verify.
 */
export async function verifyHybridSignature(
  { label, document, signature, minisignKey, mlDsaKey }: {
    label: "pahkat key list v1" | "pahkat plan v1" | "pahkat attestation v1"
    document: Uint8Array
    signature: string
    minisignKey: string
    mlDsaKey: string
  },
): Promise<string> {
  const normalized = signature.endsWith("\n")
    ? signature.slice(0, -1)
    : signature
  const lines = normalized.split("\n")
  if (lines.length !== 6) {
    throw new Error(
      `The signature has ${lines.length} lines, not six (missing ML-DSA-87 half)`,
    )
  }
  if (!lines[4].startsWith("untrusted comment:")) {
    throw new Error("The signature's fifth line is not an untrusted comment")
  }

  let mlDsaSig: Uint8Array
  let mlDsaPublicKey: Uint8Array
  try {
    mlDsaSig = decodeBase64(lines[5].trimEnd())
  } catch {
    throw new Error("The signature's sixth line is not valid base64")
  }
  if (mlDsaSig.length !== ML_DSA_SIGNATURE_LEN) {
    throw new Error(
      `The ML-DSA-87 signature is ${mlDsaSig.length} bytes, not ${ML_DSA_SIGNATURE_LEN}`,
    )
  }
  try {
    mlDsaPublicKey = decodeBase64(mlDsaKey.trim())
  } catch {
    throw new Error("The ML-DSA-87 public key is not valid base64")
  }
  if (mlDsaPublicKey.length !== ML_DSA_PUBLIC_KEY_LEN) {
    throw new Error(
      `The ML-DSA-87 public key is ${mlDsaPublicKey.length} bytes, not ${ML_DSA_PUBLIC_KEY_LEN}`,
    )
  }

  using docFile = await makeTempFile({ prefix: "pahkat-verify-doc-" })
  using sigFile = await makeTempFile({ suffix: ".minisig" })
  await Deno.writeFile(docFile.path, document)
  await Deno.writeTextFile(sigFile.path, `${lines.slice(0, 4).join("\n")}\n`)

  const verified = await new Deno.Command("minisign", {
    args: [
      "-V",
      "-Q",
      "-P",
      minisignKey,
      "-m",
      docFile.path,
      "-x",
      sigFile.path,
    ],
    stdout: "piped",
    stderr: "piped",
  }).output()
  if (verified.code !== 0) {
    throw new Error(
      `The minisign half does not verify: ${
        new TextDecoder().decode(verified.stderr).trim()
      }`,
    )
  }
  const comment = new TextDecoder().decode(verified.stdout).replace(
    /\r?\n$/,
    "",
  )

  const prefix = new TextEncoder().encode(`${label}\n${comment}\n`)
  const message = new Uint8Array(prefix.length + document.length)
  message.set(prefix, 0)
  message.set(document, prefix.length)

  if (!ml_dsa87.verify(mlDsaSig, message, mlDsaPublicKey)) {
    throw new Error("The ML-DSA-87 half does not verify")
  }

  return comment
}

/**
 * Read a release's BLAKE3SUMS once both halves of the signature over it
 * verify against the CI pair (`key`, `mlDsaKey`): the hash of each file it
 * lists, and the fields of its trusted comment, which say what release it was
 * signed for. `what` names the release in an error.
 */
export async function signedChecksums(
  { sums, signature, what, key, mlDsaKey }: {
    sums: string
    signature: string
    what: string
    key: string
    mlDsaKey: string
  },
): Promise<{ hashes: Map<string, string>; release: Map<string, string> }> {
  const document = await Deno.readFile(sums)
  let comment: string
  try {
    comment = await verifyHybridSignature({
      label: "pahkat attestation v1",
      document,
      signature: await Deno.readTextFile(signature),
      minisignKey: key,
      mlDsaKey,
    })
  } catch (e) {
    throw new Error(
      `The signature over ${what}'s BLAKE3SUMS does not verify against the CI key: ${
        e instanceof Error ? e.message : String(e)
      }`,
    )
  }
  const hashes = new Map<string, string>()
  for (const line of new TextDecoder().decode(document).split("\n")) {
    const [, hash, file] = /^([0-9a-f]{64}) {2}(.+)$/.exec(line) ?? []
    if (file != null) hashes.set(file, hash)
  }
  return { hashes, release: commentFields(comment) }
}

/**
 * Check a release fetched from the server before anything in it runs: both
 * halves of the signature over its BLAKE3SUMS verify against the CI pair
 * (`key`, `mlDsaKey`), its trusted comment names `name` at `version`, and
 * `file`, saved at `saved`, has the BLAKE3 hash BLAKE3SUMS lists for it.
 */
export async function checkRelease(
  { sums, signature, saved, file, name, version, key, mlDsaKey }: {
    sums: string
    signature: string
    saved: string
    file: string
    name: string
    version: string
    key: string
    mlDsaKey: string
  },
): Promise<void> {
  const { hashes, release } = await signedChecksums({
    sums,
    signature,
    what: `${name} ${version}`,
    key,
    mlDsaKey,
  })
  if (release.get("package") !== name || release.get("version") !== version) {
    throw new Error(
      `${name} ${version}'s BLAKE3SUMS is signed for ${
        release.get("package")
      } ${release.get("version")}`,
    )
  }
  if (await blake3Hash(saved) !== hashes.get(file)) {
    throw new Error(
      `${file} of ${name} ${version} is not the file its BLAKE3SUMS lists`,
    )
  }
}
