import { createHash } from "node:crypto";
import { AppError } from "@pantryloop/backend-common";
import sharp from "sharp";
import type { FulfillmentPolicyConfig } from "../policy/policy-config.ts";

const rejected = () =>
  new AppError(400, "EVIDENCE_REJECTED", "The evidence image is invalid.");

export async function validateAndStripEvidence(
  bytes: Buffer,
  contentType: string,
  policy: NonNullable<FulfillmentPolicyConfig["evidence"]>,
): Promise<{ bytes: Buffer; contentType: string; contentHash: string }> {
  if (
    !Number.isSafeInteger(policy.maxSizeBytes) ||
    policy.maxSizeBytes <= 0 ||
    !Array.isArray(policy.allowedContentTypes) ||
    policy.allowedContentTypes.length === 0 ||
    !Number.isSafeInteger(policy.signedUrlTtlSeconds) ||
    policy.signedUrlTtlSeconds <= 0
  ) {
    throw new AppError(
      503,
      "POLICY_NOT_CONFIGURED",
      "A required policy value is not configured.",
    );
  }
  if (bytes.length > policy.maxSizeBytes)
    throw new AppError(
      413,
      "PAYLOAD_TOO_LARGE",
      "The evidence image is too large.",
    );
  const jpeg =
    contentType === "image/jpeg" &&
    bytes.length >= 3 &&
    bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  const png =
    contentType === "image/png" &&
    bytes.length >= 8 &&
    bytes
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const webp =
    contentType === "image/webp" &&
    bytes.length >= 12 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP";
  if (
    !policy.allowedContentTypes.includes(contentType) ||
    !(jpeg || png || webp)
  )
    throw rejected();
  try {
    const image = sharp(bytes, {
      failOn: "error",
      limitInputPixels: 40_000_000,
      animated: false,
    });
    const output = await (
      jpeg ? image.jpeg() : png ? image.png() : image.webp()
    ).toBuffer();
    return {
      bytes: output,
      contentType,
      contentHash: createHash("sha256").update(output).digest("hex"),
    };
  } catch {
    throw rejected();
  }
}
