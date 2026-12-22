import { exec } from "~/builder.ts"
import { makeTempFile } from "~/util/temp.ts"

export type FastlanePilotUploadApiKey = {
  key_id: string
  issuer_id: string
  key: string
  duration: number
  in_house: boolean
}

export type FastlanePilotUploadOptions = {
  apiKey: FastlanePilotUploadApiKey
  ipaPath: string
}

/**
 * Upload a build to App Store Connect and nothing more. fastlane stops before
 * it would give the build to external testers or ask for a beta review, so it
 * reaches only TestFlight's internal testers, and the App Store only when
 * someone submits it there by hand.
 */
export async function fastlanePilotUpload(options: FastlanePilotUploadOptions) {
  using apiKeyPath = await makeTempFile({ suffix: "json" })

  await Deno.writeTextFile(apiKeyPath.path, JSON.stringify(options.apiKey))

  await exec("fastlane", [
    "pilot",
    "upload",
    "--api_key_path",
    apiKeyPath.path,
    "--skip_submission",
    "--skip_waiting_for_build_processing",
    "--ipa",
    options.ipaPath,
  ], {
    env: {
      SPACESHIP_SKIP_2FA_UPGRADE: "1",
      LANG: "en_US.UTF-8",
    },
  })
}
