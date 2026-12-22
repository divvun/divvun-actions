# Proofing packages

Every language with spellers or a grammar checker has one proofing package,
which every program that checks its spelling or grammar uses: the desktop ones,
the cluster's workers and the phone keyboards. It holds Divvun Runtime Bundles
(`.drb`), one for each variant of the language.

## Names

| What                                                         | Name                                                             | Example, lang-sme and lang-crk             |
| ------------------------------------------------------------ | ---------------------------------------------------------------- | ------------------------------------------ |
| Pahkat package, GitHub releases, release tags                | the repository's, `proofing-<repository>` (`proofingPackageId`)  | `main/proofing-sme`, `proofing-sme/v1.3.6` |
| The `.drb`, the installers' own id, the macOS service bundle | the language tag, private-use part and all (`deriveProofingTag`) | `se.drb`, `no.divvun.proofing.se`          |
| A variant's `.drb`                                           | its speller's, as in `<name>-desktop.zhfst`                      | `crk-Cans.drb`, `crk-x-macron.drb`         |

Both functions are in `actions/speller/manifest.ts`, and nothing else turns a
repository's name into a tag. The old speller packages have their own,
`deriveLangTag`, which drops the private-use part.

A variant is any desktop speller but the language's main one, unless
`extra_locales` in `manifest.toml` maps it to another speller: lang-smj's
`smj-SE` and `smj-NO` are served by `smj.drb`.

`LEFT_OUT` in `actions/proofing/source.ts` lists the few `.drb`s that cannot
work and are left out of their packages, with the reason. They are built and
checked all the same, and the build's page says when one starts to pass.

## Where the .drbs come from

| Language               | Its own `.drb`                                               | The variants'    |
| ---------------------- | ------------------------------------------------------------ | ---------------- |
| With a grammar checker | giella-core's, in `grammar-build`, version `package.grammar` | `grammar-build`  |
| With spellers alone    | `proofing-build`, version `package.speller`                  | `proofing-build` |

`speller-build` runs giella-core's `dhfst-spellers` target, which makes
`<name>.acceptor.dhfst` and `<name>.errmodel.dhfst` for each desktop speller. If
that fails it says so on the build's page and goes on: the old speller packages
do not need them, and whatever makes a `.drb` then fails.

The step that makes the `.drb`s records them in the `proofing-drbs` metadata,
which the packaging and publishing steps go by.

## The spelling-only .drb

`actions/proofing/speller.ts` makes it from one speller, with two pipelines
(`speller-pipeline.ts.in`):

- `speller` is the speller itself, `spell.suggest` on the DHFST models. It is
  what programs check spelling with, and grammar bundles have it too.
- `spelling`, the default, gives the same answers as a grammar checker's output,
  for programs that ask for that.

`spelling` finds the words with a tokeniser of its own
(`actions/proofing/tokeniser.ts`), the same for every language, and gives each
one to `cgspell` as unknown. With `check_first`, `cgspell` marks a word the
speller accepts as `<correct>` and gives the others its suggestions;
`spelling.cg3` makes errors of those. The language's own tokeniser will not do:
beside the words it knows it finds only words in Latin letters, in all but three
languages, so that nothing was ever wrong in a text in another script.

Both pipelines use the language's `tools/spellcheckers/config.json`, where there
is one.

## The check

No `.drb` is uploaded before `checkDrb` (`actions/proofing/check.ts`) has passed:

- it has a default pipeline and `speller`, and every pipeline in it runs, which
  divvun-runtime refuses to do with a grammar it cannot read;
- `speller` accepts a correct word and not a misspelt one, and `spelling` agrees;
- the default pipeline gives the text back unchanged, with its errors in their
  places, also after marks, emoji, brackets and line ends. `KNOWN_FAILURES`
  lists what divvun-runtime does not manage yet.

The words come from the lexicon of the `.zhfst` the models were made of: the
most frequent word in the language's corpus, by its weight, that the lexicon
still knows, and the same word with a letter doubled, which it does not. So the
DHFST models are checked against what they were made from, and no language has to
supply test words.

## Packaging

`actions/proofing/bundle.ts` puts all of a package's `.drb`s into each of:

- a Windows installer (outto), into `%ProgramData%\Divvun\Proofing`;
- a macOS one, into
  `/Library/Services/no.divvun.proofing.<tag>.bundle/Contents/Resources`;
- one `.pkt.box` for Linux, iOS and Android, at `share/divvun/proofing`. The
  keyboards read them in place, so they are stored uncompressed and start on 16
  bytes (`util/pkt_box.ts`).

`proofing-pahkat-publish` publishes the three to Pahkat, and
`lang-proofing-deploy` makes a GitHub release of the installers and a tarball.

## What fails what

A step that fails fails the build; none is `soft_fail`. What it holds back:

| Fails                                                                                         | Holds back                                                      | Does not hold back                               |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------ |
| `proofing-tools`: an agent's hfst, cg3 or divvun-runtime is too old                           | every step that makes a `.drb`                                  | the speller release                              |
| `grammar-build` or `proofing-build`, the check included                                       | the proofing package, and for grammar the teaksta bundle        | the speller release                              |
| One installer or the box                                                                      | the Pahkat release; an installer also the GitHub one            | the other two, and the speller release           |
| `proofing-pahkat-publish`: the server does not answer, or the release cannot name its licence | nothing                                                         | the GitHub releases. Run the step again for them |
| No licence: no LICENSE, or the template's with `__FIXME__` in it (`actions/lang/licence.ts`)  | every release of the repository. Each deploy step fails with it | building and testing                             |

A repository whose licence GitHub does not recognise can say what it is in
`manifest.toml`, which the Pahkat release then goes by:

```toml
[package]
license = "AGPL-3.0-only"
```

A repository named `-x-private` or `-x-sensitive` makes GitHub releases but is
not published to Pahkat, and that is no failure. Any other private repository is
published: its package has the `.drb`s and its own description, and no link into
the repository. The release's attestation names the repository, the commit and
the tag, as every package's does.

## Release tags

`proofing-<repository>/v<version>` releases the package. `grammar-*` and
`x-proofing-*` tags, which did before, are refused with the tag to use. The
`grammar-*` and `x-proofing-*` releases that exist stay as they are: the live
grammar workers still download the first.
