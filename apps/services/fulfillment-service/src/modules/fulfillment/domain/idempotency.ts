import { createHash } from "node:crypto";

export function canonicalize(value: unknown): string {
  const normalize = (node: unknown): unknown => {
    if (typeof node === "string") return node.normalize("NFC");
    if (Array.isArray(node))
      return node.map((item) => (item === undefined ? null : normalize(item)));
    if (node instanceof Date) return node.toISOString();
    if (node !== null && typeof node === "object") {
      return Object.fromEntries(
        Object.keys(node)
          .sort()
          .flatMap((key) => {
            const child = (node as Record<string, unknown>)[key];
            return child === undefined
              ? []
              : [[key.normalize("NFC"), normalize(child)]];
          }),
      );
    }
    return node;
  };
  return JSON.stringify(normalize(value)) ?? "null";
}

export function hashPayload(payload: unknown): string {
  return createHash("sha256")
    .update(canonicalize(payload), "utf8")
    .digest("hex");
}
