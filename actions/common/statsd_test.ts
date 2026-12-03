import { deepStrictEqual, rejects, strictEqual } from "node:assert/strict"
import * as path from "@std/path"
import { makeTempDir } from "~/util/temp.ts"
import {
  accuracyItem,
  componentVersions,
  configureVersion,
  countItem,
  describeReceipt,
  fileItems,
  keyboardLayers,
  keyboardMaturity,
  keyboardResults,
  type Manifest,
  postBuild,
  type Receipt,
  targetVersion,
} from "./statsd.ts"

const CONFIGURE_AC = `AC_PREREQ([2.69])
AC_INIT([Giella sme], [0.2.0], [feedback@giellalt.org], [giella-sme], [https://github.com/giellalt/lang-sme])
AC_SUBST([SPELLERVERSION], [4.5.2])
AC_SUBST([GRAMCHECKVERSION], [0.9.1])
`

Deno.test("configureVersion reads AC_INIT and AC_SUBST as giella-core does", () => {
  strictEqual(configureVersion(CONFIGURE_AC, "PKG"), "0.2.0")
  strictEqual(configureVersion(CONFIGURE_AC, "SPELLER"), "4.5.2")
  strictEqual(configureVersion(CONFIGURE_AC, "GRAMCHECK"), "0.9.1")
  strictEqual(configureVersion(CONFIGURE_AC, "HYPH"), null)
})

Deno.test("componentVersions expects the package and lists what is declared", () => {
  deepStrictEqual(componentVersions(CONFIGURE_AC), {
    items: {
      package: { value: "0.2.0" },
      speller: { value: "4.5.2" },
      grammar_checker: { value: "0.9.1" },
    },
  })
  deepStrictEqual(componentVersions("AC_PREREQ([2.69])\n"), {
    items: { package: {} },
  })
  deepStrictEqual(componentVersions(null), {
    error: "configure.ac not found",
  })
})

Deno.test("countItem keeps a count exactly and says why there is none", () => {
  deepStrictEqual(countItem("count-all-lemmas.sh", "123456\n"), {
    value: 123456,
  })
  deepStrictEqual(countItem("count-all-lemmas.sh", "0\n"), { value: 0 })
  deepStrictEqual(countItem("count-all-lemmas.sh", null), {
    error: "count-all-lemmas.sh failed",
  })
  deepStrictEqual(countItem("count-all-lemmas.sh", "12.5 K\n"), {
    error: 'count-all-lemmas.sh printed "12.5 K", not a count',
  })
})

Deno.test("fileItems names each speller variant's report as a part", () => {
  const { items, parts } = fileItems(
    [
      "docs/typosreport/report-se_FI.json",
      "docs/typosreport/report.json",
      "docs/typosreport/summary.json",
    ],
    "typosreport",
    accuracyItem,
  )
  deepStrictEqual(items, {
    default: { file: "typosreport/report.json" },
    se_FI: { file: "typosreport/report-se_FI.json" },
  })
  deepStrictEqual(
    [...parts],
    [
      ["typosreport/report-se_FI.json", "docs/typosreport/report-se_FI.json"],
      ["typosreport/report.json", "docs/typosreport/report.json"],
    ],
  )
})

const MANIFEST: Manifest = {
  generated_at: "2026-12-03T12:00:00.000Z",
  build_url: "https://builds.giellalt.org/pipelines/lang-sme/builds/1234",
  results: {
    statistics: { items: { lemmas: { value: 123456 } } },
    variants: { items: { package: { file: "pkg-variants.json" } } },
  },
}

const RECEIPT: Receipt = {
  build_id: 7,
  current: true,
  results: [
    { kind: "statistics", item: "lemmas", status: "available", error: null },
    { kind: "statistics", item: null, status: "available", error: null },
    { kind: "variants", item: null, status: "available", error: null },
  ],
  unknown_fields: [],
  ignored_files: [],
}

/** A server that answers `status` and `answer`, and keeps what it was sent. */
function server(status: number, answer: string) {
  const received: Array<{
    path: string
    headers: Headers
    parts: Map<string, string>
  }> = []
  const http = Deno.serve({ port: 0, onListen: () => {} }, async (request) => {
    const body = request.body!.pipeThrough(new DecompressionStream("gzip"))
    const form = await new Request(request.url, {
      method: "POST",
      headers: { "content-type": request.headers.get("content-type")! },
      body,
    }).formData()
    const parts = new Map<string, string>()
    for (const [name, value] of form) {
      parts.set(name, typeof value === "string" ? value : await value.text())
    }
    received.push({
      path: new URL(request.url).pathname,
      headers: request.headers,
      parts,
    })
    return new Response(answer, {
      status,
      headers: { "content-type": "application/json" },
    })
  })
  return { http, received, url: `http://localhost:${http.addr.port}` }
}

Deno.test("postBuild sends the manifest and files as gzipped parts", async () => {
  using scratch = await makeTempDir({ prefix: "statsd-test-" })
  const variants = path.join(scratch.path, "pkg-variants.json")
  await Deno.writeTextFile(variants, '{"dialects":[]}')
  const { http, received, url } = server(201, JSON.stringify(RECEIPT))
  try {
    const receipt = await postBuild(
      url,
      "giellalt/lang-sme",
      "the-token",
      MANIFEST,
      new Map([["pkg-variants.json", variants]]),
    )
    deepStrictEqual(receipt, RECEIPT)
  } finally {
    await http.shutdown()
  }

  strictEqual(received.length, 1)
  const [request] = received
  strictEqual(request.path, "/v1/repositories/giellalt/lang-sme/builds")
  strictEqual(request.headers.get("authorization"), "Bearer the-token")
  strictEqual(request.headers.get("content-encoding"), "gzip")
  deepStrictEqual(JSON.parse(request.parts.get("manifest")!), MANIFEST)
  strictEqual(request.parts.get("pkg-variants.json"), '{"dialects":[]}')
})

Deno.test("postBuild keeps a path in the service's URL", async () => {
  const { http, received, url } = server(200, JSON.stringify(RECEIPT))
  try {
    await postBuild(
      `${url}/statsd`,
      "giellalt/lang-sme",
      "t",
      MANIFEST,
      new Map(),
    )
  } finally {
    await http.shutdown()
  }
  strictEqual(
    received[0].path,
    "/statsd/v1/repositories/giellalt/lang-sme/builds",
  )
})

Deno.test("postBuild fails with what the service answered", async () => {
  const { http, url } = server(403, "lang-smj does not publish for lang-sme")
  try {
    await rejects(
      postBuild(url, "giellalt/lang-sme", "t", MANIFEST, new Map()),
      {
        message:
          "divvun-statsd answered HTTP 403: lang-smj does not publish for lang-sme",
      },
    )
  } finally {
    await http.shutdown()
  }
})

Deno.test("describeReceipt warns of every result that is not there", () => {
  const { info, warnings } = describeReceipt({
    build_id: 9,
    current: false,
    results: [
      { kind: "test_suites", item: null, status: "missing" },
      { kind: "statistics", item: "lemmas", status: "failed", error: "boom" },
      { kind: "statistics", item: null, status: "available" },
      { kind: "maturity", item: null, status: "not_applicable" },
    ],
    unknown_fields: [{ file: "typosreport/report.json", field: "summary.new" }],
    ignored_files: ["stray.json"],
  })
  deepStrictEqual(info, ["Stored as build 9"])
  deepStrictEqual(warnings, [
    "test_suites: missing",
    "statistics lemmas: failed: boom",
    "typosreport/report.json: a field the service does not know: summary.new",
    "stray.json: not in the manifest, ignored",
  ])
})

/** A layout with `layers` for each of `platforms`' primary mode. */
function layout(platforms: Record<string, string[]>): string {
  const lines: string[] = ["displayNames:", "  sma: Åarjelsaemien gïele"]
  for (const [platform, layers] of Object.entries(platforms)) {
    lines.push(`${platform}:`, "  primary:", "    layers:")
    for (const layer of layers) {
      lines.push(`      ${layer}: |`, "        q w e r t y")
    }
  }
  return lines.join("\n") + "\n"
}

const MOBILE = `android:
  config:
    spellerPath: sma.bhfst
  primary:
    layers:
      default: |
        q w e r t y
      shift: |
        Q W E R T Y
iOS:
  primary:
    layers:
      default: |
        q w e r t y
  iPad-9in:
    layers:
      shift: |
        Q W E R T Y
      alt: ""
`

Deno.test("keyboardLayers joins each platform's layers across layouts", () => {
  const layers = keyboardLayers([
    MOBILE,
    layout({ macOS: ["default", "shift"], windows: ["default"] }),
    layout({ windows: ["shift", "caps"] }),
  ])
  deepStrictEqual(
    Object.fromEntries([...layers].map(([p, l]) => [p, [...l].sort()])),
    {
      android: ["default", "shift"],
      iOS: ["default", "shift"],
      macOS: ["default", "shift"],
      windows: ["caps", "default", "shift"],
    },
  )
})

Deno.test("keyboardMaturity applies giellalt.github.io#56's criteria", () => {
  const four = keyboardLayers([
    MOBILE,
    layout({ macOS: ["default", "shift"], windows: ["default", "shift"] }),
  ])
  const noShift = keyboardLayers([
    MOBILE,
    layout({ macOS: ["default", "shift"], windows: ["default"] }),
  ])
  const three = keyboardLayers([MOBILE, layout({ chromeOS: ["default"] })])
  const two = keyboardLayers([MOBILE])

  deepStrictEqual(keyboardMaturity("1.0.0", two), { value: "production" })
  deepStrictEqual(keyboardMaturity("0.9.2", four), { value: "beta" })
  deepStrictEqual(keyboardMaturity("0.1.0", noShift), { value: "alpha" })
  deepStrictEqual(keyboardMaturity("0.1.0", three), { value: "alpha" })
  deepStrictEqual(keyboardMaturity("0.1.0", two), { value: "experimental" })
  deepStrictEqual(keyboardMaturity("20130628", four), {
    error: "package version 20130628 is not a semantic version",
  })
  deepStrictEqual(keyboardMaturity(null, four), {
    error: "configure.ac declares no package version",
  })
})

Deno.test("targetVersion keeps the version as written", () => {
  strictEqual(targetVersion("version: 0.1.1\nbuild: 2\n"), "0.1.1")
  strictEqual(targetVersion("build: 1\nversion: '1.0' # store\n"), "1.0")
  strictEqual(targetVersion("build: 1\n"), null)
})

Deno.test("keyboardResults has each target's version and the maturity", () => {
  const configureAc =
    "AC_INIT([giellaltkeyboards-sma], [0.1.0], [feedback@divvun.no],\n"
  deepStrictEqual(
    keyboardResults(
      configureAc,
      new Map([
        ["android", "version: 0.1.1\nbuild: 1\n"],
        ["macos", "build: 2\n"],
      ]),
      [MOBILE],
    ),
    {
      component_versions: {
        items: {
          package: { value: "0.1.0" },
          android: { value: "0.1.1" },
          macos: {},
        },
      },
      maturity: { items: { package: { value: "experimental" } } },
    },
  )
})
