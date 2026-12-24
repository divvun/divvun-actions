export const versions = {
  openbao: "2.7.1",
  gh: "2.102.0",
  minisign: "0.12",
  just: "1.60.0",
  deno: "2.9.10",
  // The checksum is bun-linux-x64-baseline.zip's, from the release's
  // SHASUMS256.txt: change the two together.
  bun: {
    version: "1.5.0",
    sha256: "95e57eecbe15d4570b0353bad0e9eee33656c8a4e533aee867781adbe2da701d",
  },
  // The checksum is of the release's lexd-<version>.tar.bz2: change the two
  // together.
  lexd: {
    version: "1.3.5",
    sha256: "4531686c0b7b71c87b3c17d709e99e3ea3eefec35968de69c45b60ccda872cb4",
  },
  b3sum: "1.8.9",
  awsCli: "2.44.8",
  // The Linux image's, from NodeSource. The Windows image's is below.
  nodejs: "24.24.0",
  uv: "0.12.23",
  box: "bfdb748010e313595d03d013b4db057788538d73",
  llvm: 23,
  // Alpine's own LLVM packages, which stop short of the Ubuntu version above.
  // The alpine image's package list (llvm22, llvm22-dev) hardcodes this too.
  alpineLlvm: 22,
  ndk: "30.0.16248370",
  cmake: "3.31.12",
  // The Linux image's, from Kitware's apt repository.
  cmakeApt: "4.5.2",
  ninja: "1.13.2",
  vulkan: "1.4.363.0",
  libtorch: "2.14.1",
  rustupScriptSource: "https://sh.rustup.rs",
  rust: "1.99.1",
  // What builds outto on Windows (pipelines/outto.ts).
  rustNightly: "nightly-2026-12-22",
  cargoBinstall: "1.31.0",
  cargoNdk: "4.1.2",
  cargoXwin: "0.25.0",
  cross: "17db83221de3a263e30ffadd82f8f87ba80fd25b",
  vcpkg: "2026.07.29",
  chocolatey: "2.8.0",
  nodeChocoVersion: "24.21.0",
  // The Windows image's. The Linux and Alpine ones have their base image's.
  buildkiteAgent: "4.23.0",
  openssh: "10.0.0.0",
  alpine: "3.24",
  // Stays on the 6.x line: 7.x installs to a different directory and is not a
  // drop-in for the existing .iss scripts. 6.x is still maintained upstream.
  innosetup: "6.7.3",
  msys2: "2026-09-27",
  powershellCore: "7.6.6",
  gitForWindows: "2.56.0",
  musl: {
    x86_64: "https://musl.cc/x86_64-linux-musl-cross.tgz",
    aarch64: "https://musl.cc/aarch64-linux-musl-cross.tgz",
  },
  pahkatDevtoolsChannel: "nightly",
  rcodesign: "0.29.0",
}
