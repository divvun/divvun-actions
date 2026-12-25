// Publishing releases to the Pahkat server, and installing from it, with
// the pahkat CLI of divvun/pahkat-next, whose docs/spec/upload.md is the
// upload protocol.

import { exists } from "@std/fs"
import * as path from "@std/path"
import * as builder from "~/builder.ts"
import { ExpectedError } from "~/util/error.ts"
import { ghWithRetry } from "~/util/github.ts"
import { globFiles } from "~/util/glob.ts"
import { checkRelease } from "~/util/hash.ts"
import logger from "~/util/log.ts"
import {
  pahkatArtifactName,
  pahkatArtifactPath,
} from "~/util/pahkat_artifacts.ts"
import { makeTempDir } from "~/util/temp.ts"

export const PAHKAT_SERVER = "https://pahkat-3.giellalt.org/"

/** The server's one repository, which every package name starts with. */
export const PAHKAT_REPOSITORY = "main"

/** The CLI's package, which divvun/pahkat-next's main builds publish. */
export const PAHKAT_CLI_PACKAGE = "pahkat"

/**
 * A module of the server that serves a registry, each with namespaces,
 * a key list and a CI key of its own (registries.key-list).
 */
export type RegistryModule = "cargo" | "npm" | "swift" | "maven"

/**
 * Who a `pahkat upload` publishes as: a repository of the Pahkat module, or
 * a registry module's namespace.
 */
export type PahkatPublisher =
  | { repository: string }
  | { module: RegistryModule; namespace: string }

/**
 * The CI key pair the server's key list names (`pahkat-ci-key` and
 * `pahkat-ci-key-ml-dsa`), which signs every release's BLAKE3SUMS, the CLI's
 * too. A CLI fetched from the server runs only once both halves of its
 * release signature verify against it.
 */
export const PAHKAT_CI_KEY =
  "RWSx3gEFCowoe0vISzJJ0bEMc+4eQJuYzv02FWCzHtimyiMkJHdDeIwJ"
export const PAHKAT_CI_ML_DSA_KEY =
  "mud+sywSN+1CGiFsqikhwGd0sG8r9pKotmZqQ0ZlSuGzP4RS9ulsYrcT1nJmUslpUFVnFCpY70BjET3F2QHbFIZntW/QGuzB7oyZIPLFynqSlNE9fOdFfe8cMSVRZxQRsbeW2bmkIVNaDM0D8tLQKcbXMBN3wAldu5HekZPsusyTP9RoFK/THDyK5V1VTUWcaSaW0j5jLFSWaN3h6VioyC5KDgxW3QWLQqiZiaTiXi/T8/hOpfm/mbduNIzG/FOGL2v7vsQk5RiZSCoWM9feRyMzPIHEwFjVIOQTCbo9zL7oxIUQWUH7veyByHjCXPm/v7popwR9xSgJZ3z7vGsvvILFa3W4WLbalKITFpONmg2dMDyjptOXmZJl1T2IOL1OR3IrEsw8OU7gFGUfhOedsUyr0pRB1M86FgE8msrtIsU3VHZiioaJMGakpMat9mItgjWCe1L/rpknrQW8+IRCGGNL5jq9YSj+kL+C50zUeggM4vRXH3vFSnEZ6vZaW+Xb1pGa1j+PF5sKa3BKZUAwKadlZAUv2ca2Onc8dj7PTO3ACKvfGL7TxZuHAZPIe4k/tjfKeAdK3KFIDb/ofz5PD6xzp3cAN5Qk0mVMJErB010Sx5B+XAn1G6wTxPGeZdpzQoGGA2T50vYezrg6KP54d1WNxuU4coZqdCJy/VXV9lBwnsbX5jPSVVlSODryRbLySKfdRW7abXqLo8iRLcn+psRnqDHnxCIMgcXAH4QmBTiANRilSmh3DyvKyX7wCT2Qd0fZdJt+lP7bBxBF1JVvQ4Zz/unlHHaIHC73FkMF699ggKLPasZ3u4qDaHOFcETgH9/EFkoCjyMJO+SbrzHfCTcDzGjmVm0Kpg8D79RuIw6Y3ff1iPUnexcJf+wiRJDc7EJfTQJeXqS7CqWxlaWsvkUYaibAeIxdHFEUIX/GiOhS+mAf/NvWJuCt2IFtbrYdkwbONuRgroy3MMajdGLcDJ1gTXwgjAsl7rFPw9g11kNCoJllW5Wc8wUxHP2KKl+/mDrB2W6pCO2LWS4oljAgDJhmHUlFtV45qCmx6O3qz7PunfR3o39VFzSN1z8KhDvfebr8wldUnEnGijkoB1uniVNl7yLb6G1NmWJdvOet1yHqdem/bUjWmVY6y+iMYu2AHl4O22ZL2AKbJxXlCVPdExAFwkIbWNoZ+zWPfJYPriuET0zdVo7GwOjzrKCSybgDi1gYJ4xT7kLiRO8/GZQqMWfP25yOQz0xC/jtPhqHM+1LMJ0o6JiqF7O7zulBzDzu8vXMGeJYbBm5RbAtOQDeycKTA5XyKPKyXUeC6hEU3gEzTXlC+0MzlV8/T6mrda2HVKcInY1UciXOqwq9iaCRtNko1HfOsqUu5qJLShlKzfPrkIVHBm+2FJFu5dDEVG+qaV+8oN22KCHMdaZBE8qqlVR7DXDJCr6XEaZaxFL1vMX2Yy4rFMyoaZbODsme1X834FPwHx38Nygi+hlZbJMdzBzxGFCtxGwZDFjGyHBmK7HdB2pL4lo2H12lKIMDyrkwygs5CgSq0ymaLgf1kukYqNrm7iulPNk6+6Hl5P10risnrqzLsAMQ3wQTvOCSCJ7upctYnoarbps5SdDrKCiDKsz0hLQoRUwLW5Q1bLIUgL+Z2PPPu4gje+M7drSCpERRrHLmXVwJuG3px/KjydFCMNlloX42eG2adkkAOGZ1wFE0wPESPFbSWIEfTF3XCK4TygDaNsLQMCdtdefjs0+5Q/i4cfk0aC+4gXw2wXdJ23qq2ivSiDgpPWE7vILoiySm6Mrg8J+jOdjwBHk+jjHglhs254Ft8lpuMQxChKN2O4HDRMJEPNYmZjVJO6BUX3W0ZQ/4K6TJimJx0WrToiLtRLjvDfElJrI4do4bHUAskhNWEOUleUEBEMczxZMfrfXFmdnGWD9CrtJ6D9pckndWbhGpfk2GNwqzxw4sOB/U2ty5zca1m/1XxL67NHdCkScPloc1yYV4fQ2dl9S0Lg3W31mNgHAZ4KbOJcd9ShnBYEheYM0Nf11N4x7UNv7rY3EGSSB9vWgN1FPr1iI4l9ozzi2U9h2/sOi6Bbb3wPdlIZcy1X0O0p+QkupbUKB06iCj6LUZMxklwulOXEJl6xZjj4NhpJVGUxhri6etZwsA0vawwqtoEVRXgPogl4jVw9j5Y8Ya2s4NMygenBgf6TWaalZQmXqOzxtiJTKHYdXfhaFwxpBI32zPrVVrNGDi9s5lt2OhnC+KWsMhpUm+TM72YPEmNhZzoMcxw8PLbgSsyfkXYwQFGcHN4EXllZGMx3ZkrBj57OuxXk77ZJQsH8QFvazxtUeQkxqrV9X2XCvpwTZTI0OYDgHoEsg0gudg9Si2HOl+sqU43GfwudlDfkVjbNJ4cszEV5TicwuIdv0RDWh5m5UXJNy0vSgetKkRUYfYsaSnMVYQIE+OLqt+7pAA13Xncrgeiw8ox4YIu4bZmg5PsahLBo9yyeucJBVBtU/5l2Qs3KhAdi7b/itjNF70PPRkSVMTabc9MKqP9s8qc3eEqHYdoV8/KTCySBbq9SQ4ueBSwGZ4zCbJtK7aBPTnXMhQ7oMF+YENM1GMoEQJ4cbbTIgRuY2ZJPX+aL9l6DgZuJTEqt6XPlVpFksiRrpJhnqhev0hL7xGqy52chLEhsTUF19UE+S8odOnCd9i59YmHuacJWhOHSZA1PFzd5FXduRoMCW1mFLppREXCPVvS4gENSxl46OaYVZpIYzxxGgZY5P2wSZWqJtw9wWHpiolWZuriWcUqT8IXgMgzTuhKGLnEPxKU6lpf9kDAooJSwXuv+yx2M/z0gsx6NzrxeRXPoEfsFKWanYQeQcxRn+L8jMrfZjyYyL/2l65NGEfYR5kzcc1ilhZRMKuZZ2bByajZezi0XAZVHwO3ZBzUG0Go6tIBBSNSdlWZEiPy+OOKGzzoM8Dx+74ip2MxO+U565Hh2Ji46LzqKEnI0P2ghT6t+COjuSmJJ2rE4lw7CYNsHUsTcMhaFGvGqIk1lxfFhZfjF9j5itixf4OH4SEq9n7Vh5YrA8VQW5dpqFLrJr4EbOy74UKIqqaFkOYmkoFc3NQ+glXtRmBpdNV1U15Ei48IBg7Y3DNnRQ75fCYo/nypvWLZpxQ2ncqqOWI6jb5qDJfeL1/XdkvBY0yxR9b+F8cq7mctYWPSWWqa6BJO7mGZ3tICG8nyRrxuZA2swn4cZvkIsr6K0Abkewk0RNTuTLcZOoZj2s7Q9x89XyaA/tPWawS8GvqO6rj1fbnHoShVTP7SV8kA2fWnehHl8kJysagzSiWVGzMImSte7cc5S3Qcds66H/lkde80Cyq+LW+fXWvSorHTRZccXiXlPzvO5hBaXqc+r1vr5FL+9KY3FZcboMgHQ+LHQ7lesc04sJoe+uiTwtRjjeZWC2+aY+8RztwLt0eSnDuK5tNjloQt0WiBKxZ"

let fetched: Promise<string> | undefined

/** The pahkat CLI, fetched from the server once per process. */
export function pahkatCli(): Promise<string> {
  fetched ??= fetchCli()
  return fetched
}

/**
 * The newest release of `name`, repository included, that the server offers
 * on the dev channel for `os` and `arch`, through its download link
 * (download.latest): the release link it leads to names the release. Null
 * when it offers none.
 */
export async function latestDevRelease(
  name: string,
  os: Os,
  arch: string,
): Promise<{ link: URL; version: string; file: string } | null> {
  const query = new URLSearchParams({ os, arch, channel: "dev" })
  const latest = new URL(
    `v1/download/${name}/latest?${query}`,
    PAHKAT_SERVER,
  )
  const answer = await fetch(latest, { redirect: "manual" })
  await answer.body?.cancel()
  if (answer.status === 404) return null
  const location = answer.headers.get("location")
  if (answer.status !== 303 || location == null) {
    throw new Error(`${latest} answered ${answer.status}`)
  }
  const link = new URL(location, latest)
  const [version, file] = link.pathname.split("/").slice(-2)
    .map(decodeURIComponent)
  return { link, version, file }
}

/**
 * The version of the newest release that the server offers on the dev channel
 * of each of `packages`, ids without their repository, that has one. It is one
 * request however many they are, and a package the server lacks is no 404,
 * of which it bans a network that gets a few in a row.
 */
export async function latestDevVersions(
  packages: string[],
): Promise<Map<string, string>> {
  const url = new URL("graphql", PAHKAT_SERVER)
  const fields = packages.map((id, i) =>
    `p${i}: packageByKey(repository: ${JSON.stringify(PAHKAT_REPOSITORY)}, ` +
    `key: ${JSON.stringify(id)}) { latest(channel: DEV) { version } }`
  )
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: `{ ${fields.join(" ")} }` }),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`${url} answered ${response.status}`)
  }
  const { data, errors } = await response.json() as {
    data: Record<string, { latest: { version: string } | null } | null> | null
    errors?: { message: string }[]
  }
  if (data == null || errors != null) {
    throw new Error(
      `${url} answered ${errors?.map((e) => e.message).join("; ")}`,
    )
  }
  return new Map(packages.flatMap((id, i) => {
    const version = data[`p${i}`]?.latest?.version
    return version == null ? [] : [[id, version]]
  }))
}

/**
 * The newest pahkat CLI the server offers for this agent on the dev
 * channel, whose BLAKE3SUMS and signature lie beside it. The CLI runs only
 * when the signature verifies against the CI key, its trusted comment names
 * that release, and the box's hash is the one listed.
 */
async function fetchCli(): Promise<string> {
  const name = `${PAHKAT_REPOSITORY}/${PAHKAT_CLI_PACKAGE}`
  const os = Deno.build.os === "darwin" ? "macos" : Deno.build.os as Os
  const latest = await latestDevRelease(name, os, Deno.build.arch)
  if (latest == null) {
    throw ExpectedError.create(
      `${PAHKAT_SERVER} offers no ${name} for ${os} on ${Deno.build.arch}, so there is no pahkat CLI to run`,
    )
  }
  const { link, version, file } = latest

  // The CLI is run until the process exits, so its directory lasts as long.
  const temp = await makeTempDir({ prefix: "pahkat-cli-" })
  globalThis.addEventListener("unload", () => temp[Symbol.dispose]())
  const dir = temp.path
  const save = async (url: URL, as: string) => {
    const response = await fetch(url)
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error(`Could not fetch ${url}: ${response.status}`)
    }
    const target = path.join(dir, as)
    await Deno.writeFile(target, new Uint8Array(await response.arrayBuffer()))
    return target
  }
  const sums = await save(new URL("BLAKE3SUMS", link), "BLAKE3SUMS")
  const signature = await save(
    new URL("BLAKE3SUMS.minisig", link),
    "BLAKE3SUMS.minisig",
  )
  const box = await save(link, "pahkat.pkt.box")

  await checkRelease({
    sums,
    signature,
    saved: box,
    file,
    name,
    version,
    key: PAHKAT_CI_KEY,
    mlDsaKey: PAHKAT_CI_ML_DSA_KEY,
  })

  const root = path.join(dir, "root")
  await builder.exec("box", ["extract", "--quiet", "-o", root, box])
  const cli = path.join(root, "bin", os === "windows" ? "pahkat.exe" : "pahkat")
  if (os !== "windows") await Deno.chmod(cli, 0o755)
  const { stdout } = await new Deno.Command(cli, {
    args: ["--version"],
    stdout: "piped",
    stderr: "inherit",
  }).output()
  logger.info(
    `Using ${new TextDecoder().decode(stdout).trim()}, ${name} ${version}`,
  )
  return cli
}

export type ArtifactKind = "box" | "outto-windows" | "outto-macos"
export type Os = "windows" | "macos" | "linux" | "ios" | "android"
export type Arch = "x86_64" | "aarch64" | "i686" | "armv7"

/** A file of a release, and what its pahkat.styx says it is. */
export type Artifact = {
  /** The file, published under its own name. */
  path: string
  kind: ArtifactKind
  /** An installer's outto id, which keys what outto records on the machine. */
  outtoId?: string
  /** The systems a box serves, none for any; an installer serves its own. */
  os?: Os[]
  /** None for any. */
  arch?: Arch[]
  /** The OS's own version, dot-separated numbers, such as 10.0.22000. */
  minOsVersion?: string
}

/** What pahkat.styx says about a release besides its artifacts. */
export type Metadata = {
  /** Language tag to text. */
  names: Record<string, string>
  descriptions?: Record<string, string>
  authors: string[]
  /** An SPDX licence expression. */
  license: string
  licenseUrl?: string
  /** The server derives the release's `lang:` tags from these. */
  languages?: string[]
  /** `class:key`, never `lang:`. */
  tags?: string[]
  /** A full package name to the lowest version that will do, or null. */
  dependencies?: Record<string, string | null>
}

export type PahkatRelease = {
  /** The package's id without its repository, such as `speller-sme`. */
  package: string
  version: string
  /** The tag of the GitHub release this build is published under. */
  tag: string
  metadata: Metadata
  artifacts: Artifact[]
  /**
   * The pahkat CLI to publish with, rather than the server's. pahkat-next
   * publishes its CLI with the one it has just built.
   */
  cli?: string
}

/** A Pahkat version (version.grammar): no `v`, and only these suffixes. */
const VERSION = new RegExp(
  String.raw`^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)` +
    String.raw`(?:-(?:alpha|beta|rc)\.(?:0|[1-9]\d*)|-dev\.\d{8}T\d{6}Z)?` +
    String.raw`(?:\+build\.(?:0|[1-9]\d*))?$`,
)

export function isPahkatVersion(version: string): boolean {
  return VERSION.test(version)
}

/**
 * The version an artifact of the package `id` carries in its name, which
 * the builds write as `<id>_<version>_<platform>…`.
 */
export function versionInName(file: string, id: string): string {
  const name = path.basename(file)
  const version = name.startsWith(`${id}_`)
    ? name.slice(id.length + 1).split("_", 1)[0]
    : ""
  if (!VERSION.test(version)) {
    throw ExpectedError.create(
      `${name} is not named ${id}_<version>_… with a Pahkat version`,
    )
  }
  return version
}

/** The one version the artifacts of a release of `id` all carry. */
export function oneVersion(artifacts: Artifact[], id: string): string {
  const versions = [...byVersion(artifacts, id).keys()]
  if (versions.length !== 1) {
    throw ExpectedError.create(
      `The artifacts of one release of ${id} carry ${
        versions.length === 0 ? "no version" : versions.join(", ")
      }: ${artifacts.map((a) => path.basename(a.path)).join(", ")}`,
    )
  }
  return versions[0]
}

/** The artifacts of the package `id` by the version their names carry. */
export function byVersion(
  artifacts: Artifact[],
  id: string,
): Map<string, Artifact[]> {
  const versions = new Map<string, Artifact[]>()
  for (const artifact of artifacts) {
    const version = versionInName(artifact.path, id)
    versions.set(version, [...versions.get(version) ?? [], artifact])
  }
  return versions
}

/** Where an artifact is among the build's Pahkat artifacts. */
export type ArtifactSource = Omit<Artifact, "path"> & {
  /**
   * A pattern for exactly one file of the package's Pahkat artifacts
   * (util/pahkat_artifacts.ts), by its own name, such as
   * `*_noarch-mobile.pkt.box`.
   */
  name: string
  /** Leave the artifact out when the build did not make it, not fail. */
  optional?: boolean
}

/**
 * Download the artifact each source names among the Pahkat artifacts the
 * build uploaded for the package `pkg`, into `dir` under its own name. An
 * unsigned Windows installer (`.UNSIGNED.` in its name, from an outto build
 * whose signing failed) is never published.
 */
export async function downloadArtifacts(
  pkg: string,
  sources: ArtifactSource[],
  dir: string,
): Promise<Artifact[]> {
  const artifacts: Artifact[] = []
  for (const [index, { name, optional, ...artifact }] of sources.entries()) {
    const pattern = pahkatArtifactPath(pkg, name)
    const into = path.join(dir, String(index))
    await Deno.mkdir(into)
    try {
      await builder.downloadArtifacts(pattern, into)
    } catch (e) {
      if (!optional) {
        throw ExpectedError.create(
          e instanceof Error ? e : new Error(String(e)),
          `No build artifact matches ${pattern}`,
        )
      }
    }
    const found = await globFiles("**/*", { root: into })
    const signed = found.filter((file) => {
      const unsigned = path.basename(file).includes(".UNSIGNED.")
      if (unsigned) {
        logger.warning(`Not publishing an unsigned installer: ${file}`)
      }
      return !unsigned
    })
    if (signed.length > 1) {
      throw ExpectedError.create(
        `${pattern} matches more than one artifact: ${signed.join(", ")}`,
      )
    }
    if (signed.length === 0) {
      if (optional) {
        logger.warning(`No signed artifact matches ${pattern}; leaving it out`)
        continue
      }
      throw ExpectedError.create(`No signed artifact matches ${pattern}`)
    }
    const file = path.join(into, pahkatArtifactName(signed[0]))
    await Deno.rename(signed[0], file)
    artifacts.push({ ...artifact, path: file })
  }
  return artifacts
}

/**
 * A repository's licence, as an SPDX expression, and its file at `commit`:
 * `stated`, where the repository says it itself, and otherwise the one GitHub
 * recognises. `stateIn` says where it could, for the error. The repository is
 * this build's, at the commit being built, unless another is given.
 */
export async function repositoryLicense(
  {
    stated,
    stateIn,
    repo = builder.env.repoPath,
    commit = builder.env.commit,
  }: {
    stated?: string
    stateIn?: string
    repo?: string
    commit?: string
  } = {},
): Promise<Pick<Metadata, "license" | "licenseUrl">> {
  const { code, stdout, stderr } = await ghWithRetry(
    ["api", `repos/${repo}/license`],
    { capture: true },
  )
  const found = code === 0
  if (!found && !/HTTP 404/.test(stderr)) {
    throw new Error(`Could not ask GitHub for ${repo}'s licence: ${stderr}`)
  }
  const answer = found
    ? JSON.parse(new TextDecoder().decode(stdout)) as {
      path?: string
      license?: { spdx_id?: string | null } | null
    }
    : {}
  const recognised = answer.license?.spdx_id
  const license = stated ??
    (recognised === "NOASSERTION" ? undefined : recognised)
  if (!license) {
    throw ExpectedError.create(
      `A release has to name its licence, and GitHub ` +
        (answer.path
          ? `does not recognise the one in ${answer.path} of ${repo}`
          : `finds none in ${repo}`) +
        (stateIn ? `. State its SPDX identifier in ${stateIn}` : ""),
    )
  }
  if (!answer.path) return { license }
  const file = answer.path.split("/").map(encodeURIComponent).join("/")
  return {
    license,
    licenseUrl: `https://github.com/${repo}/blob/${commit}/${file}`,
  }
}

const METADATA = "pahkat.styx"

/** Every value quoted, as Styx reads it, except the enums', which are bare. */
function quote(text: string): string {
  return `"${
    // deno-lint-ignore no-control-regex
    text.replace(/[\\"\x00-\x1f\x7f]/g, (c) => {
      switch (c) {
        case "\\":
          return "\\\\"
        case '"':
          return '\\"'
        case "\n":
          return "\\n"
        case "\r":
          return "\\r"
        case "\t":
          return "\\t"
        default:
          return `\\u{${c.charCodeAt(0).toString(16)}}`
      }
    })}"`
}

/**
 * The pahkat.styx (upload.metadata) of a release with `metadata` and
 * `artifacts`, by the file name each is published under.
 */
export function pahkatStyx(
  metadata: Metadata,
  artifacts: Map<string, Artifact>,
): string {
  const lines: string[] = []
  const map = (field: string, entries: [string, string][]) => {
    if (entries.length === 0) return
    lines.push(`${field} {`)
    for (const [key, value] of entries) lines.push(`    ${key} ${value}`)
    lines.push("}")
  }
  const texts = (record: Record<string, string> | undefined) =>
    Object.entries(record ?? {}).map(([key, value]): [string, string] => [
      quote(key),
      quote(value),
    ])
  const seq = (field: string, items: string[] | undefined) => {
    if (items != null && items.length > 0) {
      lines.push(`${field} (${items.map(quote).join(" ")})`)
    }
  }

  map("names", texts(metadata.names))
  map("descriptions", texts(metadata.descriptions))
  lines.push(`authors (${metadata.authors.map(quote).join(" ")})`)
  lines.push(`license ${quote(metadata.license)}`)
  if (metadata.licenseUrl != null) {
    lines.push(`license-url ${quote(metadata.licenseUrl)}`)
  }
  seq("languages", metadata.languages)
  seq("tags", metadata.tags)
  map(
    "dependencies",
    Object.entries(metadata.dependencies ?? {}).map((
      [name, version],
    ): [string, string] => [
      quote(name),
      version == null ? "@" : quote(version),
    ]),
  )
  lines.push("artifacts {")
  for (const [name, artifact] of artifacts) {
    lines.push(`    ${quote(name)} {`)
    lines.push(`        kind ${artifact.kind}`)
    if (artifact.outtoId != null) {
      lines.push(`        outto-id ${quote(artifact.outtoId)}`)
    }
    if (artifact.os != null && artifact.os.length > 0) {
      lines.push(`        os (${artifact.os.join(" ")})`)
    }
    if (artifact.arch != null && artifact.arch.length > 0) {
      lines.push(`        arch (${artifact.arch.join(" ")})`)
    }
    if (artifact.minOsVersion != null) {
      lines.push(`        min-os-version ${quote(artifact.minOsVersion)}`)
    }
    lines.push("    }")
  }
  lines.push("}")
  return lines.join("\n") + "\n"
}

/**
 * Publish a release: copy its artifacts into a directory of their own with
 * its pahkat.styx, write BLAKE3SUMS over exactly those, signed with the CI
 * key and a trusted comment naming the package, and `pahkat upload` it.
 */
export async function publishRelease(pahkat: PahkatRelease): Promise<void> {
  const name = `${PAHKAT_REPOSITORY}/${pahkat.package}`
  if (!VERSION.test(pahkat.version)) {
    throw ExpectedError.create(
      `${pahkat.version} is not a Pahkat version, so ${name} cannot be published with it`,
    )
  }
  if (Object.keys(pahkat.metadata.names).length === 0) {
    throw ExpectedError.create(`${name} has no name to publish it under`)
  }

  using dir = await makeTempDir({ prefix: "pahkat-release-" })
  const artifacts = new Map<string, Artifact>()
  for (const artifact of pahkat.artifacts) {
    const file = path.basename(artifact.path)
    if (
      artifacts.has(file) ||
      [METADATA, "BLAKE3SUMS", "BLAKE3SUMS.minisig"].includes(file)
    ) {
      throw ExpectedError.create(
        `${name} ${pahkat.version} cannot have two files named ${file}`,
      )
    }
    artifacts.set(file, artifact)
    await Deno.copyFile(artifact.path, path.join(dir.path, file))
  }
  const metadata = pahkatStyx(pahkat.metadata, artifacts)
  await Deno.writeTextFile(path.join(dir.path, METADATA), metadata)
  logger.info(`${name} ${pahkat.version}, ${METADATA}:\n${metadata}`)

  const commit = builder.env.commit
  if (commit == null) {
    throw new Error("BUILDKITE_COMMIT is not set")
  }
  const cli = pahkat.cli ?? await pahkatCli()
  const key = await builder.ciKey()
  const { code, stdout } = await new Deno.Command(cli, {
    args: [
      "attest",
      dir.path,
      "--package",
      name,
      "--version",
      pahkat.version,
      "--repo",
      builder.env.repoPath,
      "--tag",
      pahkat.tag,
      "--commit",
      commit,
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
  const attested = outcome(stdout)
  if (code !== 0) {
    throw ExpectedError.create(
      `pahkat attest refused ${name} ${pahkat.version}: ${
        attested.reason ?? `it exited with ${code}`
      }`,
    )
  }

  await upload(
    dir.path,
    `${name} ${pahkat.version}`,
    { repository: PAHKAT_REPOSITORY },
    cli,
  )
}

/**
 * A version of a package for one of the server's registries whose
 * namespace `pahkat attest` is given by a flag: a crate, a Swift package or
 * a Maven version.
 */
export type RegistryPackage = {
  module: Exclude<RegistryModule, "npm">
  namespace: string
  /**
   * A directory holding only its files, as `pahkat attest` takes them: a
   * Swift package's `<name>-<version>.zip`, or the files Gradle's
   * `publishToMavenLocal` lays out for one Maven version.
   */
  dir: string
  /** The tag the version is built from, which its trusted comment names. */
  tag: string
}

/**
 * Publish a registry package: `pahkat attest` its directory with its
 * module's CI key, which writes and signs its BLAKE3SUMS after checking it
 * as the server will, then `pahkat upload` it as the module's namespace.
 */
export async function publishRegistryPackage(
  pkg: RegistryPackage,
): Promise<void> {
  const commit = builder.env.commit
  if (commit == null) {
    throw new Error("BUILDKITE_COMMIT is not set")
  }
  const cli = await pahkatCli()
  const key = await builder.ciKey(pkg.module)
  const { code, stdout } = await new Deno.Command(cli, {
    args: [
      "attest",
      pkg.dir,
      `--${pkg.module}`,
      pkg.namespace,
      "--repo",
      builder.env.repoPath,
      "--tag",
      pkg.tag,
      "--commit",
      commit,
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
  const attested = outcome(stdout)
  if (code !== 0) {
    throw ExpectedError.create(
      `pahkat attest refused ${pkg.dir} for ${pkg.module}:${pkg.namespace}: ${
        attested.reason ?? `it exited with ${code}`
      }`,
    )
  }
  const name = `${attested.package} ${attested.version}`
  logger.info(`Attested ${name}`)

  await upload(pkg.dir, name, { module: pkg.module, namespace: pkg.namespace })
}

/** What `pahkat upload --json` and the client commands print. */
type Outcome = {
  outcome?: string
  upload?: number
  package?: string
  version?: string
  reason?: string
}

function outcome(stdout: Uint8Array): Outcome {
  try {
    return JSON.parse(new TextDecoder().decode(stdout)) as Outcome
  } catch {
    return {}
  }
}

/** How long to wait for the server to serve a build before giving up. */
const SERVING_TIMEOUT_MS = 15 * 60_000
/** How long to wait between asks while the server serves another build. */
const SERVING_POLL_MS = 5_000
/**
 * Answers in a row naming a build that show every replica serves it:
 * requests reach the server's three replicas in turn.
 */
const SERVING_IN_A_ROW = 10

/** What `waitUntilServing` asks with, and how it waits; tests replace them. */
export type ServingClock = {
  fetch: typeof fetch
  sleep: (ms: number) => Promise<void>
  now: () => number
}

const realClock: ServingClock = {
  fetch: (input, init) => fetch(input, init),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
}

/**
 * Wait until `server` answers `GET /version` with `commit` ten times in a
 * row, so that every replica serves the build made from it
 * (dec:pahkat:public-version), failing after 15 minutes.
 */
export async function waitUntilServing(
  commit: string,
  server: string = PAHKAT_SERVER,
  clock: ServingClock = realClock,
): Promise<void> {
  const url = new URL("version", server)
  const started = clock.now()
  let inARow = 0
  let last = "nothing"
  for (;;) {
    try {
      const response = await clock.fetch(url)
      const answer = response.ok ? await response.json() : null
      last = answer == null
        ? `${response.status}`
        : `commit ${answer.commit ?? "null"}`
      inARow = answer?.commit === commit ? inARow + 1 : 0
    } catch (e) {
      last = `${e}`
      inARow = 0
    }
    if (inARow >= SERVING_IN_A_ROW) {
      logger.info(`${server} serves ${commit} on every replica`)
      return
    }
    if (clock.now() - started >= SERVING_TIMEOUT_MS) {
      throw new Error(
        `${server} did not serve ${commit} within ${
          SERVING_TIMEOUT_MS / 60_000
        } minutes; it last answered ${last}`,
      )
    }
    await clock.sleep(inARow > 0 ? 0 : SERVING_POLL_MS)
  }
}

/** Runs of `pahkat upload` before a failure fails the step. */
const UPLOAD_ATTEMPTS = 3
const UPLOAD_RETRY_DELAY_MS = 30_000

/**
 * `pahkat upload` the release prepared in `dir`, as `publisher`, with a
 * fresh token for each attempt. It exits 0 when the server
 * committed it, 1 when the server refused it, which running it again would
 * only repeat, and 2 when it failed in a way a fresh run with a fresh
 * token may fix (upload.client-outcome).
 */
async function upload(
  dir: string,
  release: string,
  publisher: PahkatPublisher,
  cli?: string,
): Promise<void> {
  const pahkat = cli ?? await pahkatCli()
  const job = Deno.env.get("BUILDKITE_BUILD_URL")
  const build = job == null ? [] : [
    "--build",
    `job=${job}${builder.env.jobId ? `#${builder.env.jobId}` : ""}`,
  ]
  let opened: number | undefined

  for (let attempt = 1;; attempt++) {
    const token = await builder.pahkatUploadToken(publisher)
    const { code, stdout } = await new Deno.Command(pahkat, {
      args: ["upload", dir, "--server", PAHKAT_SERVER, "--json", ...build],
      env: { PAHKAT_UPLOAD_TOKEN: token },
      stdout: "piped",
      stderr: "inherit",
    }).output()
    const result = outcome(stdout)

    if (code === 0) {
      logger.info(
        `Published ${release} to ${PAHKAT_SERVER} (upload ${result.upload})`,
      )
      return
    }
    if (code === 1) {
      const earlier = opened == null
        ? ""
        : ` (an earlier attempt failed after opening upload ${opened}, which may have published it)`
      throw ExpectedError.create(
        `${PAHKAT_SERVER} refused ${release}${earlier}: ${result.reason}`,
      )
    }

    opened = result.upload ?? opened
    const reason = result.reason ?? `pahkat upload exited with ${code}`
    if (attempt === UPLOAD_ATTEMPTS) {
      throw new Error(
        `Could not publish ${release} to ${PAHKAT_SERVER} in ${UPLOAD_ATTEMPTS} attempts: ${reason}`,
      )
    }
    logger.warning(
      `Publishing ${release} failed (attempt ${attempt} of ${UPLOAD_ATTEMPTS}): ${reason}. Trying again with a fresh token in ${
        UPLOAD_RETRY_DELAY_MS / 1000
      }s`,
    )
    await new Promise((resolve) => setTimeout(resolve, UPLOAD_RETRY_DELAY_MS))
  }
}

/**
 * Install `packages`, named in full such as `main/kbdgen`, from the Pahkat
 * server into the client directory `dir`, following `channel`; a directory
 * without a config gets one first. Returns where each box package is
 * unpacked, `<dir>/packages/<repository>/<id>`.
 */
export async function installPackages(
  dir: string,
  packages: string[],
  channel: "stable" | "testing" | "dev" = "stable",
): Promise<string[]> {
  const pahkat = await pahkatCli()
  const run = async (args: string[]) => {
    const { code, stdout } = await new Deno.Command(pahkat, {
      args: ["--dir", dir, "--json", ...args],
      stdout: "piped",
      stderr: "inherit",
    }).output()
    if (code !== 0) {
      throw new Error(
        `pahkat ${args.join(" ")} exited with ${code}: ${
          outcome(stdout).reason ?? "see its output above"
        }`,
      )
    }
  }

  if (!await exists(path.join(dir, "config.styx"))) {
    await run(["init", "--server", PAHKAT_SERVER, "--channel", channel])
  }
  await run(["install", "--yes", ...packages])
  return packages.map((name) => path.join(dir, "packages", ...name.split("/")))
}
