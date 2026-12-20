import { mergeCopy, sameCopy, type Copy } from "./merge.js";

export function planItem(
  base: Copy | undefined,
  nimbase: Copy,
  remote: Copy | undefined,
  access: "read" | "write",
  labels = { nimbase: "team", remote: "local" },
) {
  if (!remote)
    return {
      kind: access === "write" ? "send" : "nothing",
      files: nimbase,
    } as const;
  if (sameCopy(remote, nimbase))
    return {
      kind: base && sameCopy(base, nimbase) ? "nothing" : "advance",
      files: remote,
    } as const;
  if (base && sameCopy(remote, base))
    return {
      kind: access === "write" ? "send" : "nothing",
      files: nimbase,
    } as const;
  if (base && sameCopy(nimbase, base))
    return { kind: "take", files: remote } as const;
  const result = mergeCopy(base ?? [], nimbase, remote, labels);
  return result.conflict
    ? ({ kind: "conflict", ...result } as const)
    : ({ kind: "merge", ...result } as const);
}
