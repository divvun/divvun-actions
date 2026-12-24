// The analysers' package, `analyser-<lang>`: a .pkt.box of a language's
// analysers and generators, which its GitHub release holds beside the analyser
// .drb. lang-* builds make it; teaksta and the dictionaries read it.

/** Where Giella installs a language's transducers, under a Unix prefix. */
export function analyserPath(lang: string, file: string): string {
  return `share/giella/${lang}/${file}`
}

export function analyserPackageName(lang: string): string {
  return `analyser-${lang}`
}

/** The rolling release of `lang`'s main branch. */
export function analyserDevTag(lang: string): string {
  return `${analyserPackageName(lang)}/dev-latest`
}

/** The box's file name in a release; `version` may be `*`. */
export function analyserBoxName(lang: string, version: string): string {
  return `${analyserPackageName(lang)}_${version}_noarch.pkt.box`
}
