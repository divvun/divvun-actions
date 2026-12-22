// The tokeniser of the spelling-only pipeline (spelling-pipeline.ts.in). It
// finds the words of a text in any script, and gives each one as unknown, for
// the speller to check.
//
// A language's own tokeniser will not do. Beside the words of its analyser it
// finds unknown ones only in the letters its tokeniser-gramcheck-gt-desc.pmscript
// lists, which in nearly every language are Latin alone, so a misspelt word in
// another script passes as blank text. And its analyser has the words of the
// main orthography, not of a variant's.
//
// The words are those divvun-fst splits a text into for `spell.suggest`, by
// Unicode's UAX #29 with hyphens joining words too, so that both pipelines of a
// bundle check the same ones.

/** One of these joins the letters on its two sides into one word. */
const JOINS_LETTERS =
  "-:\u00b7\u0387\u05f4\u2010\u2011\u2027\ufe13\ufe55\ufe63\uff0d\uff1a"
/** One of these joins the digits on its two sides into one word. */
const JOINS_DIGITS =
  ",;\u037e\u0589\u060c\u060d\u066c\u07f8\u2044\ufe10\ufe14\ufe50\ufe54\uff0c\uff1b"
/** One of these does either. */
const JOINS_EITHER = "'.\u2018\u2019\u2024\ufe52\uff07\uff0e"

const DIGIT = /\p{Nd}/u
/** Part of a word, beside letters and digits alike. */
const CONNECTOR = /[\p{Pc}\u202f]/u
const SPACE = /\p{Z}/u
/**
 * What parts words, beside spaces. The marks that follow an emoji do as well,
 * or they would start the word after it.
 */
const SYMBOL = /[\p{P}\p{S}\p{No}\u20e3\ufe0e\ufe0f]/u
/** Some symbols, such as a circled A, are letters. */
const LETTER = /\p{Alphabetic}/u

function characters(matching: (character: string) => boolean): string[] {
  const found = []
  for (let code = 0x20; code <= 0x1ffff; code++) {
    const character = String.fromCodePoint(code)
    if (matching(character)) found.push(character)
  }
  return found
}

/**
 * How many characters a Lst({…}) may have. It becomes one symbol as long as
 * the list, and hfst frees its symbols a level of recursion a byte, which a
 * list of thousands overflows the stack with.
 */
const LISTED = 100

/**
 * An expression for any one of `list`. Within Lst({…}) a character stands for
 * itself, but for braces and backslashes, and for marks, which it would take
 * together with the character before them.
 */
function anyOf(list: Iterable<string>): string {
  const listed = []
  const others = []
  for (const character of list) {
    if (/[{}\\]/.test(character)) others.push(`%${character}`)
    else if (/\p{M}/u.test(character)) others.push(`"${character}"`)
    else listed.push(character)
  }
  const lists = []
  while (listed.length > 0) {
    lists.push(`Lst({${listed.splice(0, LISTED).join("")}})`)
  }
  return `[${[...lists, ...others].join("|")}]`
}

/**
 * The tokeniser's source, for hfst-pmatch2fst. A symbol is a token too, a known
 * one, as what is left between the tokens loses its brackets and backslashes on
 * the way through the pipeline, and with them the place of every later word.
 */
export function tokeniserScript(): string {
  const digit = characters((c) => DIGIT.test(c))
  const connector = characters((c) => CONNECTOR.test(c))
  const space = characters((c) => SPACE.test(c) && !CONNECTOR.test(c))
  const symbol = characters((c) =>
    SYMBOL.test(c) && !CONNECTOR.test(c) && !LETTER.test(c)
  )
  return `set need-separators off
Define Symbol ${anyOf(symbol)} ;
Define Separator Whitespace|${anyOf(space)}|Symbol ;
Define Digit ${anyOf(digit)} ;
Define Connector ${anyOf(connector)} ;
Define Letter ? - [Separator|Digit|Connector] ;
Define Letters Letter [(${anyOf(JOINS_LETTERS + JOINS_EITHER)}) Letter]* ;
Define Digits Digit [(${anyOf(JOINS_DIGITS + JOINS_EITHER)}) Digit]* ;
Define Word [Letters|Digits|Connector]+ ;
Define Unknown Word 0:[% %?] LC([Separator|#]) RC([Separator|#]) ;
regex [Unknown|Symbol] EndTag(token) ;
`
}
