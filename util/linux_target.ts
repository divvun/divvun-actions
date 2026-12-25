/**
 * The environment cargo needs on a Linux agent, which is x86_64, to link for
 * `target`: that of the agent's own system is what it uses otherwise.
 */
export function linuxTargetEnv(target: string): Record<string, string> {
  return target === "aarch64-unknown-linux-gnu"
    ? { CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER: "aarch64-linux-gnu-gcc" }
    : {}
}
