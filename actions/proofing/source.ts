export type ProofingSource = "grammar" | "speller"

export function proofingSource(config?: {
  "grammar-checkers"?: boolean
  spellers?: boolean
}): ProofingSource | undefined {
  if (config?.["grammar-checkers"] === true) return "grammar"
  if (config?.spellers === true) return "speller"
}

/** One of the .drbs in a language's proofing package. */
export type ProofingDrb = {
  /**
   * The language tag it is installed under, `<name>.drb`: the package's own,
   * or a variant's, such as `crk-Cans`.
   */
  name: string
  /** Where the step that built it left it, relative to the checkout. */
  path: string
}

/** Build metadata key: the package's `ProofingDrb`s as JSON, its own first. */
export const PROOFING_DRBS_METADATA = "proofing-drbs"

/**
 * The .drbs that no package has, by name, and why the check of each fails.
 * They are built and checked all the same, and one that passes is reported,
 * to be taken off the list.
 */
export const LEFT_OUT: Record<string, string> = {
  "my": "the runtime splits Burmese, which is written without spaces between " +
    "words, into single letters",
  "qya-Teng":
    "its letters are private-use characters, which the runtime does " +
    "not take for letters, so it finds no words in a text",
  "tlh-Piqd": "its speller has no words, only the lines that say how it was " +
    "built",
}

/** A manifest.toml, as far as the proofing packages go by it. */
type LocalesManifest = {
  windows?: { extra_locales?: Record<string, string> }
}

/**
 * The tags `extra_locales` has `speller` serve: its keys whose value, the
 * name of a speller, is `speller`. Lives under `[windows]` for historical
 * reasons, but the tags are not Windows-specific: LibreOffice's language
 * table is a port of the Microsoft one, so the same set applies there.
 *
 * Passed to `divvun-runtime bundle --locales` so the bundle records which
 * regional variants to offer, instead of every consumer shipping its own
 * language table.
 */
export function proofingLocales(
  manifest: LocalesManifest,
  speller: string,
): string[] {
  return Object.entries(manifest.windows?.extra_locales ?? {})
    .filter(([, served]) => served === speller)
    .map(([tag]) => tag)
}

/**
 * Which of a language's `spellers`, named as its `<name>-desktop.zhfst`, get
 * a .drb of their own beside the `main` one's: those in another script or
 * orthography. One that `extra_locales` maps to another speller, as lang-smj
 * does smj-SE and smj-NO to smj, is served by that one's .drb.
 */
export function variantSpellers(
  spellers: string[],
  main: string,
  manifest: LocalesManifest,
): string[] {
  const served = manifest.windows?.extra_locales ?? {}
  return spellers.filter((name) => name !== main && !(name in served)).sort()
}

/**
 * Every language tag the package of `drbs` serves: each .drb's own name, by
 * which the programs find it, and the regional tags of `extra_locales`, which
 * its speller serves besides.
 */
export function servedTags(
  drbs: ProofingDrb[],
  manifest: LocalesManifest,
): string[] {
  return [
    ...new Set([
      ...drbs.map(({ name }) => name),
      ...Object.keys(manifest.windows?.extra_locales ?? {}),
    ]),
  ]
}

export function proofingPackage(
  source: ProofingSource,
  manifest: {
    package: {
      speller: { name: string; version: string }
      grammar?: { name: string; version: string }
    }
  },
  langTag = manifest.package.speller.name,
): { name: string; version: string } {
  // A grammar stanza can exist even when grammar-checkers is false (e.g. sjd).
  if (source === "speller") return manifest.package.speller
  // Preserve the existing combined bundle's metadata fallbacks.
  return {
    name: manifest.package.grammar?.name ?? langTag,
    version: manifest.package.grammar?.version ??
      manifest.package.speller.version,
  }
}
