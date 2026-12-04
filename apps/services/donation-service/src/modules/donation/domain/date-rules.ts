/**
 * Date ordering rules (FR-028, FR-030). Pure: no framework or ORM imports.
 */

export interface DateIssue {
  readonly field:
    | "preparedAt"
    | "useByAt"
    | "collectionWindowStartAt"
    | "collectionDeadlineAt";
  readonly code:
    | "INVALID_DATE"
    | "IN_FUTURE"
    | "BEFORE_PREPARATION"
    | "AFTER_USE_BY"
    | "WINDOW_INVERTED";
}

export interface DateInput {
  readonly preparedAt?: Date | null;
  readonly useByAt?: Date | null;
  readonly collectionWindowStartAt?: Date | null;
  readonly collectionDeadlineAt?: Date | null;
  readonly now: Date;
}

export type DateValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly issues: readonly DateIssue[] };

function present(value: Date | null | undefined): value is Date {
  return value !== null && value !== undefined;
}

/**
 * FR-028: preparation date not later than now; use-by not earlier than preparation;
 * deadline not later than use-by when both present.
 * FR-030: window start not later than the deadline.
 * Absent values are skipped; invalid Date objects are reported.
 */
export function validateDates(input: DateInput): DateValidation {
  const issues: DateIssue[] = [];
  const fields = [
    "preparedAt",
    "useByAt",
    "collectionWindowStartAt",
    "collectionDeadlineAt",
  ] as const;
  const valid = new Set<string>();

  for (const field of fields) {
    const value = input[field];
    if (!present(value)) continue;
    if (Number.isNaN(value.getTime())) {
      issues.push({ field, code: "INVALID_DATE" });
    } else {
      valid.add(field);
    }
  }

  const ok = (field: (typeof fields)[number]): Date | null =>
    valid.has(field) ? (input[field] as Date) : null;

  const prepared = ok("preparedAt");
  const useBy = ok("useByAt");
  const start = ok("collectionWindowStartAt");
  const deadline = ok("collectionDeadlineAt");

  if (prepared !== null && prepared.getTime() > input.now.getTime()) {
    issues.push({ field: "preparedAt", code: "IN_FUTURE" });
  }
  if (
    prepared !== null &&
    useBy !== null &&
    useBy.getTime() < prepared.getTime()
  ) {
    issues.push({ field: "useByAt", code: "BEFORE_PREPARATION" });
  }
  if (
    useBy !== null &&
    deadline !== null &&
    deadline.getTime() > useBy.getTime()
  ) {
    issues.push({ field: "collectionDeadlineAt", code: "AFTER_USE_BY" });
  }
  if (
    start !== null &&
    deadline !== null &&
    start.getTime() > deadline.getTime()
  ) {
    issues.push({ field: "collectionWindowStartAt", code: "WINDOW_INVERTED" });
  }

  return issues.length > 0 ? { ok: false, issues } : { ok: true };
}
