import { createHmac, timingSafeEqual } from "node:crypto";

export function createOtpHasher(secret: string): {
  hash(code: string): string;
  compare(code: string, digest: string): boolean;
} {
  if (secret.length < 32)
    throw new Error("OTP_HASH_SECRET must contain at least 32 characters.");
  const hash = (code: string): string =>
    createHmac("sha256", secret).update(code, "utf8").digest("hex");
  return {
    hash,
    compare(code, digest) {
      if (!/^[a-f0-9]{64}$/.test(digest)) return false;
      return timingSafeEqual(
        Buffer.from(hash(code), "hex"),
        Buffer.from(digest, "hex"),
      );
    },
  };
}
