export type OtpPurpose = "PICKUP" | "DROPOFF";

export interface OtpPolicy {
  readonly format: string;
  readonly ttlSeconds: number;
  readonly maxAttempts: number;
}

export interface OtpRecord {
  readonly purpose: OtpPurpose;
  readonly codeHash: string;
  readonly issuedAt: Date;
  readonly expiresAt: Date;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly consumedAt: Date | null;
  readonly invalidatedAt: Date | null;
}

export function verifyOtp(
  record: OtpRecord,
  submittedCode: string,
  now: Date,
  hmacCompare: (code: string, hash: string) => boolean,
): "VERIFIED" | "OTP_INVALID" | "OTP_EXPIRED" | "OTP_ATTEMPTS_EXCEEDED" {
  if (record.consumedAt !== null || record.invalidatedAt !== null)
    return "OTP_INVALID";
  if (
    !Number.isSafeInteger(record.attempts) ||
    record.attempts < 0 ||
    !Number.isSafeInteger(record.maxAttempts) ||
    record.maxAttempts <= 0
  )
    return "OTP_INVALID";
  if (record.attempts >= record.maxAttempts) return "OTP_ATTEMPTS_EXCEEDED";
  if (
    !Number.isFinite(now.getTime()) ||
    !Number.isFinite(record.issuedAt.getTime()) ||
    !Number.isFinite(record.expiresAt.getTime()) ||
    now < record.issuedAt ||
    record.expiresAt <= record.issuedAt
  )
    return "OTP_INVALID";
  if (now >= record.expiresAt) return "OTP_EXPIRED";
  return hmacCompare(submittedCode, record.codeHash)
    ? "VERIFIED"
    : "OTP_INVALID";
}
