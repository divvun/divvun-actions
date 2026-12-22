// A lang-* build's Pahkat package, main/proofing-<repository>, published to
// the Pahkat server beside the build's GitHub releases. Spellers are not
// Pahkat-3 packages: proofing does their work, spelling always and grammar
// where the language has it.

import { getAutonym, init as initIso639 } from "@divvun/iso639"
import { requireLicence } from "~/actions/lang/licence.ts"
import { proofingPackage, servedTags } from "~/actions/proofing/source.ts"
import {
  deriveProofingTag,
  proofingPackageId,
  readSpellerManifest,
} from "~/actions/speller/manifest.ts"
import * as builder from "~/builder.ts"
import { GitHub } from "~/util/github.ts"
import logger from "~/util/log.ts"
import {
  type ArtifactSource,
  downloadArtifacts,
  oneVersion,
  publishRelease,
  repositoryLicense,
} from "~/util/pahkat.ts"
import { makeTempDir } from "~/util/temp.ts"
import { pahkatExclusion, proofingDrbs, readProofingSource } from "./mod.ts"

/**
 * Whom a GiellaLT release names as its authors, which its sources do not
 * say: the two groups every language's description names.
 */
const GIELLALT_AUTHORS = ["Divvun", "Giellatekno"]

/**
 * Which of the proofing build's Pahkat artifacts make up its release, and
 * what each is. The outto ids are the ones the bundle steps build with.
 */
function proofingArtifacts(langTag: string): ArtifactSource[] {
  const outtoId = `no.divvun.proofing.${langTag}`
  return [
    {
      name: "*_noarch-windows*.exe",
      kind: "outto-windows",
      outtoId,
    },
    {
      name: "*_noarch-macos.app.zip",
      kind: "outto-macos",
      outtoId,
    },
    {
      name: "*_noarch.pkt.box",
      kind: "box",
      os: ["linux", "ios", "android"],
    },
  ]
}

/**
 * The proofing release's English name: the language's English name, from
 * the same iso639 data the Pahkat server names languages by, or `fallback`,
 * manifest.toml's name, where the data does not know the language.
 */
export async function proofingName(
  langTag: string,
  fallback: string,
): Promise<string> {
  await initIso639()
  const name = getAutonym(langTag)?.commonName ?? fallback
  return `${name} (proofing)`
}

/**
 * Publish the proofing release a proofing tag or main build made. Its version
 * is the one its artifacts carry.
 */
export async function runProofingPahkatPublish() {
  requireLicence()

  const excluded = pahkatExclusion(builder.env.repoName)
  if (excluded) {
    logger.info(`Not publishing proofing to Pahkat: ${excluded}`)
    return
  }

  const langTag = deriveProofingTag()
  const id = proofingPackageId()
  const manifest = await readSpellerManifest()
  const info = proofingPackage(await readProofingSource(), manifest)

  const { license, licenseUrl } = await repositoryLicense({
    stated: manifest.package.license,
    stateIn: 'manifest.toml, as `license = "<identifier>"` under [package]',
  })
  // Nobody could follow a link into a private repository.
  const isPrivate = await new GitHub(builder.env.repo).isPrivate()

  using dir = await makeTempDir({ prefix: "pahkat-proofing-" })
  const artifacts = await downloadArtifacts(
    id,
    proofingArtifacts(langTag),
    dir.path,
  )

  await publishRelease({
    package: id,
    version: oneVersion(artifacts, id),
    tag: builder.env.tag || `${id}/dev-latest`,
    metadata: {
      names: { en: await proofingName(langTag, info.name) },
      authors: GIELLALT_AUTHORS,
      license,
      licenseUrl: isPrivate ? undefined : licenseUrl,
      languages: servedTags(await proofingDrbs(), manifest),
      tags: ["cat:proofing"],
    },
    artifacts,
  })
}
