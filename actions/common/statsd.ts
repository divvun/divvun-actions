import * as path from "@std/path"
import * as yaml from "@std/yaml"

/**
 * Publishing a build's results to divvun-statsd
 * (https://github.com/divvun/divvun-statsd), which stores them in PostgreSQL
 * and serves the same files `generated/docs-data` holds. It runs beside the
 * branch until the docs site and the READMEs read from the service.
 *
 * The manifest carries exact values: versions as configure.ac declares them
 * and counts as integers, never badge text, and the raw reports `make check`
 * wrote rather than the docs site's digests of them. The service makes the
 * badges and the docs files from those.
 *
 * Kept free of `~/builder.ts` so it can be unit-tested; `publishToStatsd` in
 * `actions/common/statsd-publish.ts` requests the token and sends the upload.
 */

/**
 * The service's URL, which is also the audience of the job's OIDC token.
 * Nothing is published while it is unset.
 */
export const STATSD_URL_VARIABLE = "DIVVUN_STATSD_URL"

/**
 * One expected item: its value, the upload part holding it, or why it could
 * not be produced. An empty item was expected and is missing.
 */
export type Item =
  | { value: string | number }
  | { file: string }
  | { error: string }
  | Record<string, never>

/** One expected result kind. With no items, it is missing. */
export type Kind = { items: Record<string, Item> } | { error: string }

export type Manifest = {
  generated_at: string
  build_url: string | null
  /** A kind the build was not expected to produce is left out. */
  results: Record<string, Kind>
}

/** The service's components, by the name configure.ac gives their version. */
const COMPONENTS: Array<[string, string]> = [
  ["SPELLER", "speller"],
  ["HYPH", "hyphenator"],
  ["GRAMCHECK", "grammar_checker"],
  ["TTSTEXTPROC", "tts_textproc"],
]

/**
 * A version configure.ac declares, as giella-core's `make-version-json.sh`
 * reads it: `PKG` from `AC_INIT([name], [version], ...)`, any other `X` from
 * `AC_SUBST([XVERSION], [version])`.
 */
export function configureVersion(
  configureAc: string,
  name: string,
): string | null {
  const pattern = name === "PKG"
    ? /^AC_INIT\(\[[^\]]*\],\s*\[([^\]]*)\]/m
    : new RegExp(`AC_SUBST\\(\\[${name}VERSION\\],\\s*\\[([^\\]]*)\\]\\)`)
  const version = configureAc.match(pattern)?.[1]?.trim()
  return version ? version : null
}

/**
 * The `component_versions` kind from configure.ac: the package's version,
 * missing if AC_INIT has none, and each other component's where it declares
 * one. A component it does not declare is one the repository does not have.
 */
export function componentVersions(configureAc: string | null): Kind {
  if (configureAc === null) return { error: "configure.ac not found" }
  const items: Record<string, Item> = {}
  const pkg = configureVersion(configureAc, "PKG")
  items.package = pkg === null ? {} : { value: pkg }
  for (const [name, component] of COMPONENTS) {
    const version = configureVersion(configureAc, name)
    if (version !== null) items[component] = { value: version }
  }
  return { items }
}

/**
 * A statistic a giella-core script printed, such as `count-all-lemmas.sh`'s
 * lemma count: `stdout` when it succeeded, otherwise `null`.
 */
export function countItem(script: string, stdout: string | null): Item {
  if (stdout === null) return { error: `${script} failed` }
  const text = stdout.trim()
  if (!/^\d+$/.test(text)) {
    return { error: `${script} printed ${JSON.stringify(text)}, not a count` }
  }
  return { value: Number(text) }
}

/**
 * Items read from files, each the part of the same name under `prefix`.
 * `itemName` names a file's item, or `null` for a file that is not one.
 */
export function fileItems(
  files: string[],
  prefix: string,
  itemName: (file: string) => string | null,
): { items: Record<string, Item>; parts: Map<string, string> } {
  const items: Record<string, Item> = {}
  const parts = new Map<string, string>()
  for (const file of [...files].sort()) {
    const item = itemName(path.basename(file))
    if (item === null) continue
    const part = `${prefix}/${path.basename(file)}`
    items[item] = { file: part }
    parts.set(part, file)
  }
  return { items, parts }
}

/**
 * `report.json` → the speller variant `default`; `report-se_FI.json` →
 * `se_FI`, as `speller-accuracy[-<variant>].json.gz` names them.
 */
export function accuracyItem(file: string): string | null {
  const m = file.match(/^report(?:-(.+))?\.json$/)
  return m ? m[1] ?? "default" : null
}

/** The platforms a kbdgen layout can target, as layouts name them. */
const KEYBOARD_PLATFORMS = ["iOS", "android", "macOS", "windows", "chromeOS"]

/** The platforms a beta keyboard has default and shift layers for. */
const BETA_PLATFORMS = ["iOS", "android", "macOS", "windows"]

/**
 * Each platform's layers across a kbdgen bundle's layouts (the YAML of each
 * `layouts/*.yaml`), whichever of the platform's modes (`primary`,
 * `iPad-9in`, ...) they are in. A layer counts when it has keys.
 */
export function keyboardLayers(layouts: string[]): Map<string, Set<string>> {
  const layers = new Map<string, Set<string>>()
  for (const text of layouts) {
    const layout = yaml.parse(text) as Record<string, unknown> | null
    for (const platform of KEYBOARD_PLATFORMS) {
      const modes = layout?.[platform]
      if (typeof modes !== "object" || modes === null) continue
      for (const mode of Object.values(modes)) {
        const modeLayers = (mode as { layers?: unknown } | null)?.layers
        if (typeof modeLayers !== "object" || modeLayers === null) continue
        for (const [layer, keys] of Object.entries(modeLayers)) {
          if (typeof keys !== "string" || keys.trim() === "") continue
          if (!layers.has(platform)) layers.set(platform, new Set())
          layers.get(platform)!.add(layer)
        }
      }
    }
  }
  return layers
}

/**
 * A keyboard's maturity by the criteria of giellalt/giellalt.github.io#56:
 * `production` from package version 1.0.0; before it, `beta` with default
 * and shift layers for iOS, Android, macOS and Windows, `alpha` with layouts
 * for at least three platforms, and `experimental` with at most two.
 */
export function keyboardMaturity(
  packageVersion: string | null,
  layers: Map<string, Set<string>>,
): Item {
  if (packageVersion === null) {
    return { error: "configure.ac declares no package version" }
  }
  const major = packageVersion.match(/^(\d+)\.\d+\.\d+/)?.[1]
  if (major === undefined) {
    return {
      error: `package version ${packageVersion} is not a semantic version`,
    }
  }
  if (Number(major) >= 1) return { value: "production" }
  const beta = BETA_PLATFORMS.every((platform) =>
    layers.get(platform)?.has("default") && layers.get(platform)?.has("shift")
  )
  if (beta) return { value: "beta" }
  return { value: layers.size >= 3 ? "alpha" : "experimental" }
}

/**
 * A kbdgen target's `version` (`targets/ios.yaml`), as written: read from
 * the text, since YAML would read `1.0` as the number 1.
 */
export function targetVersion(target: string): string | null {
  return target.match(/^version:\s*["']?([^"'\s#]+)["']?\s*(?:#.*)?$/m)?.[1] ??
    null
}

/**
 * The `component_versions` and `maturity` kinds of a kbdgen bundle: the
 * package version from configure.ac, each target's version under its
 * platform's name (`ios` for `targets/ios.yaml`), and the maturity they
 * and the layouts give.
 */
export function keyboardResults(
  configureAc: string | null,
  targets: Map<string, string>,
  layouts: string[],
): Record<string, Kind> {
  const versions = componentVersions(configureAc)
  if ("items" in versions) {
    for (const [platform, target] of targets) {
      const version = targetVersion(target)
      versions.items[platform] = version === null ? {} : { value: version }
    }
  }
  const packageVersion = configureAc === null
    ? null
    : configureVersion(configureAc, "PKG")
  return {
    component_versions: versions,
    maturity: {
      items: {
        package: keyboardMaturity(packageVersion, keyboardLayers(layouts)),
      },
    },
  }
}

export type ResultReport = {
  kind: string
  item?: string | null
  status: string
  error?: string | null
}

/** What the service answers an upload with. */
export type Receipt = {
  build_id: number
  current: boolean
  results: ResultReport[]
  unknown_fields: Array<{ file: string; field: string }>
  ignored_files: string[]
}

/**
 * Post `manifest` and `files` (local paths by part name) as the build of
 * `repo` (`owner/name`), with the job's OIDC token, as one gzipped
 * `multipart/form-data` request. Returns the service's receipt, for a build
 * it stored now or had already.
 */
export async function postBuild(
  url: string,
  repo: string,
  token: string,
  manifest: Manifest,
  files: Map<string, string>,
): Promise<Receipt> {
  const form = new FormData()
  form.append(
    "manifest",
    new Blob([JSON.stringify(manifest)], { type: "application/json" }),
    "manifest.json",
  )
  for (const [part, file] of files) {
    form.append(part, new Blob([await Deno.readFile(file)]), part)
  }
  const encoded = new Response(form)
  const contentType = encoded.headers.get("content-type")!
  const body = new Uint8Array(
    await new Response(
      encoded.body!.pipeThrough(new CompressionStream("gzip")),
    ).arrayBuffer(),
  )

  const response = await fetch(
    new URL(`v1/repositories/${repo}/builds`, url.replace(/\/?$/, "/")),
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": contentType,
        "content-encoding": "gzip",
      },
      body,
    },
  )
  if (response.status !== 200 && response.status !== 201) {
    throw new Error(
      `divvun-statsd answered HTTP ${response.status}: ${await response
        .text()}`,
    )
  }
  return await response.json() as Receipt
}

/** Lines that say what the service made of an upload, for the job's log. */
export function describeReceipt(receipt: Receipt): {
  info: string[]
  warnings: string[]
} {
  const info = [
    `Stored as build ${receipt.build_id}` +
    (receipt.current ? ", now the repository's current build" : ""),
  ]
  const warnings: string[] = []
  for (const r of receipt.results) {
    if (r.status === "available" || r.status === "not_applicable") continue
    const what = r.item ? `${r.kind} ${r.item}` : r.kind
    warnings.push(`${what}: ${r.status}${r.error ? `: ${r.error}` : ""}`)
  }
  for (const f of receipt.unknown_fields) {
    warnings.push(`${f.file}: a field the service does not know: ${f.field}`)
  }
  for (const f of receipt.ignored_files) {
    warnings.push(`${f}: not in the manifest, ignored`)
  }
  return { info, warnings }
}
