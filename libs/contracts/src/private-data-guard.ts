// Schema guard: events and error details must not carry private address or contact data
// (security.md: never in events, logs or error messages). Conservative by design:
// a false positive is fixed by renaming a field, a false negative leaks personal data.

/** Normalised (lower-case, letters and digits only) key names that indicate private data. */
const FORBIDDEN_KEY =
  /(address|street|phone|mobile|email|contact|private(lat|lng|lon|location|coord)|exact(lat|lng|lon|location|coord))/;

const EMAIL_VALUE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const PHONE_VALUE = /^\+\d[\d\s-]{8,}\d$/;

export interface PrivateDataFinding {
  readonly path: string;
  readonly reason: "forbidden-key" | "email-value" | "phone-value";
}

const normalise = (key: string): string =>
  key.toLowerCase().replace(/[^a-z0-9]/g, "");

export function findPrivateData(value: unknown): PrivateDataFinding[] {
  const findings: PrivateDataFinding[] = [];
  const walk = (node: unknown, path: string): void => {
    if (typeof node === "string") {
      if (EMAIL_VALUE.test(node))
        findings.push({ path, reason: "email-value" });
      else if (PHONE_VALUE.test(node.trim()))
        findings.push({ path, reason: "phone-value" });
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${path}[${index}]`));
      return;
    }
    if (node !== null && typeof node === "object") {
      for (const [key, child] of Object.entries(node)) {
        const childPath = path === "" ? key : `${path}.${key}`;
        if (FORBIDDEN_KEY.test(normalise(key)))
          findings.push({ path: childPath, reason: "forbidden-key" });
        walk(child, childPath);
      }
    }
  };
  walk(value, "");
  return findings;
}
