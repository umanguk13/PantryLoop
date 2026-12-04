// Calendar-aligned time buckets (task 2.10, FR-030, A-04). Buckets are computed in
// Asia/Kolkata local time (fixed UTC+05:30, no DST) from a UTC-stored timestamp.
// Pure: no I/O, no framework imports.

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

export type TimeGranularity = "day" | "week" | "month";

const pad = (value: number): string => String(value).padStart(2, "0");

/** ISO-8601 week of the given UTC-shifted date, as { year, week }. */
function isoWeek(date: Date): { year: number; week: number } {
  const target = new Date(date.getTime());
  // Shift to the Thursday of this ISO week (ISO weeks belong to the year of
  // their Thursday), using UTC getters on the already-shifted timestamp.
  const dayOfWeek = (target.getUTCDay() + 6) % 7; // Monday = 0
  target.setUTCDate(target.getUTCDate() - dayOfWeek + 3);
  const year = target.getUTCFullYear();
  const firstThursday = new Date(Date.UTC(year, 0, 4));
  const firstDayOfWeek = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayOfWeek + 3);
  const week =
    1 +
    Math.round(
      (target.getTime() - firstThursday.getTime()) / (7 * 24 * 3600 * 1000),
    );
  return { year, week };
}

/**
 * Buckets a UTC instant into an Asia/Kolkata-aligned calendar unit:
 * day "YYYY-MM-DD", week "YYYY-Www" (ISO week), month "YYYY-MM".
 * Throws only on a non-ISO input, which the consumer's Zod boundary prevents.
 */
export function bucketByTime(
  occurredAtUtc: string,
  granularity: TimeGranularity,
  timezone: "Asia/Kolkata",
): string {
  void timezone; // The only supported zone; the parameter documents the contract.
  const utcMs = Date.parse(occurredAtUtc);
  if (Number.isNaN(utcMs)) {
    throw new Error("bucketByTime requires an ISO 8601 UTC timestamp.");
  }
  const local = new Date(utcMs + IST_OFFSET_MS);
  switch (granularity) {
    case "day":
      return `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}`;
    case "month":
      return `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}`;
    case "week": {
      const { year, week } = isoWeek(local);
      return `${year}-W${pad(week)}`;
    }
  }
}
