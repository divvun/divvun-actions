import { defineImage } from "../lib/image.ts"
import {
  androidSdk,
  apertium,
  aptRepo,
  arm64UbuntuCross,
  awsCli,
  b3sum,
  box,
  bun,
  cargoXwin,
  cg3,
  clangSymlinks,
  deno,
  divvunRuntime,
  divvunspell,
  dockerAptRepo,
  foma,
  gh,
  gitLfsInit,
  hfst,
  imageStamp,
  kbdgen,
  knownHosts,
  libtorch,
  minisign,
  mkdir,
  muslCross,
  nodejs,
  openbao,
  pahkatUploader,
  rcodesign,
  rsigncode,
  rust,
  thfstTools,
  ubuntuFinnishMirror,
  uv,
  uvPython,
  vulkanSdk,
} from "../tools/mod.ts"
import { versions } from "../versions.ts"

const LLVM = versions.llvm

const CLANG_PACKAGES = [
  `clang-${LLVM}`,
  `clang-format-${LLVM}`,
  `clang-tidy-${LLVM}`,
  `clang-tools-${LLVM}`,
  `clangd-${LLVM}`,
  `libc++-${LLVM}-dev`,
  `libc++1`,
  `libc++abi-${LLVM}-dev`,
  `libc++abi1`,
  `libclang-${LLVM}-dev`,
  `libunwind-${LLVM}-dev`,
  `lld-${LLVM}`,
  `lldb-${LLVM}`,
  `llvm-${LLVM}`,
  `llvm-${LLVM}-dev`,
  `llvm-${LLVM}-runtime`,
  `python3-clang-${LLVM}`,
]

/** cmake needs its data package at its own version, which apt has to be told. */
const CMAKE_PACKAGES = ["cmake", "cmake-data"].map((name) =>
  `${name}=${versions.cmakeApt}-0kitware1ubuntu24.04.1`
)

/**
 * What giella-core and the languages build and test with, besides the tools
 * that actions/lang/common.ts installs and the ones listed below for more than
 * them: configure stops without most of these.
 */
const GIELLA_PACKAGES = [
  "autoconf",
  "automake",
  // awk's gensub, which mawk lacks
  "gawk",
  // uconv
  "icu-devtools",
  // cg3.pc: a language that finds one makes its release grammar with
  // `vislcg3 --nrules-v`, and otherwise with giella-core's gc-release.awk
  "libcg3-dev",
  // xmllint
  "libxml2-utils",
  "perl",
  "xz-utils",
]

/**
 * What lang-gag and the lang-*-x-ext-apertium repositories build their
 * Apertium language data with, besides Apertium's own tools.
 */
const APERTIUM_PACKAGES = [
  // hfst.pc, which their configure asks pkg-config for
  "libhfst-dev",
  // apertium-gen-modes
  "xsltproc",
]

const TAURI_GTK_PACKAGES = [
  "libwebkit2gtk-4.1-dev",
  "libgtk-3-dev",
  "libayatana-appindicator3-dev",
  "librsvg2-dev",
]

export default defineImage({
  target: "linux",
  imageRef: "ghcr.io/divvun/divvun-actions:ubuntu-latest",
  base: "buildkite/agent:3-ubuntu-24.04",
  platform: "ubuntu",
  shell: "bash-lic",
  env: {
    BUILDKITE_PLUGIN_FS_CACHE_FOLDER: "/var/cache/buildkite",
    ANDROID_HOME: "/root/Android/sdk",
    ANDROID_NDK_HOME: `/root/Android/sdk/ndk/${versions.ndk}`,
    // On microVM builders jobs get no terminal, so that nothing can wait at a
    // prompt. Without one, Python would hold stdout back until it exits, and
    // a long step would look hung; cargo would drop the colour from its
    // errors.
    PYTHONUNBUFFERED: "1",
    CARGO_TERM_COLOR: "always",
  },
  aptPackages: [
    // Build essentials & general dev tools
    "bc",
    "bison",
    "build-essential",
    "ca-certificates",
    ...CMAKE_PACKAGES,
    "containerd.io",
    "curl",
    "docker-buildx-plugin",
    "docker-ce",
    "docker-ce-cli",
    "docker-compose-plugin",
    "flex",
    "flatbuffers-compiler",
    "git-lfs",
    "imagemagick",
    "jq",
    "just",
    "libarchive-tools",
    "libboost-all-dev",
    "libicu-dev",
    "libicu74",
    "libgomp1",
    "libsqlite3-dev",
    "libssl-dev",
    "ninja-build",
    "openjdk-17-jdk",
    "patchelf",
    "pipx",
    "pkg-config",
    "protobuf-compiler",
    "rsync",
    "socat",
    "tree",
    "unzip",
    "zip",
    ...GIELLA_PACKAGES,
    ...APERTIUM_PACKAGES,
    ...CLANG_PACKAGES,
    ...TAURI_GTK_PACKAGES,
  ],
  // Run BEFORE the big apt install so third-party packages (LLVM, Kitware cmake,
  // Docker) are available for resolution.
  preInstall: [
    ubuntuFinnishMirror(),
    aptRepo({
      name: "LLVM",
      keyUrl: "https://apt.llvm.org/llvm-snapshot.gpg.key",
      keyring: "/usr/share/keyrings/llvm-archive-keyring.gpg",
      sourceLine:
        `deb [signed-by=/usr/share/keyrings/llvm-archive-keyring.gpg] http://apt.llvm.org/noble/ llvm-toolchain-noble-${LLVM} main`,
      list: "llvm.list",
    }),
    aptRepo({
      name: "Kitware (cmake)",
      keyUrl: "https://apt.kitware.com/keys/kitware-archive-latest.asc",
      keyring: "/usr/share/keyrings/kitware-archive-keyring.gpg",
      sourceLine:
        `deb [signed-by=/usr/share/keyrings/kitware-archive-keyring.gpg] https://apt.kitware.com/ubuntu/ noble main`,
      list: "kitware.list",
      update: true,
    }),
    dockerAptRepo(),
  ],
  tools: [
    androidSdk(),
    clangSymlinks({ version: LLVM }),
    arm64UbuntuCross(),
    muslCross({ arch: "x86_64" }),
    muslCross({ arch: "aarch64" }),
    uv(),
    uvPython("3.11"),
    gh(),
    rust({
      targets: [
        "aarch64-linux-android",
        "armv7-linux-androideabi",
        "x86_64-linux-android",
        "x86_64-pc-windows-msvc",
        "i686-pc-windows-msvc",
        "aarch64-pc-windows-msvc",
      ],
      gitInstalls: [
        {
          name: "cross",
          url: "https://github.com/cross-rs/cross",
          rev: versions.cross,
        },
      ],
      binstall: [
        { name: "just", version: versions.just },
        { name: "cargo-ndk", version: versions.cargoNdk },
        { name: "cargo-xwin", version: versions.cargoXwin },
      ],
    }),
    cargoXwin({ llvm: LLVM }),
    box(),
    rsigncode(),
    b3sum(),
    nodejs(),
    deno(),
    bun(),
    libtorch(),
    openbao(),
    pahkatUploader(),
    kbdgen(),
    thfstTools(),
    hfst(),
    foma(),
    cg3(),
    awsCli(),
    divvunRuntime(),
    divvunspell(),
    minisign(),
    rcodesign(),
    vulkanSdk(),
    apertium(),
    gitLfsInit(),
    knownHosts(),
    mkdir({
      path: "$BUILDKITE_PLUGIN_FS_CACHE_FOLDER",
      label: "Buildkite fs-cache folder",
    }),
    imageStamp(),
  ],
  copy: [{ src: "entrypoint.sh", dest: "/entrypoint.sh", chmod: true }],
  entrypoint: "/entrypoint.sh",
})
