/**
 * Image sanitizer port and its sharp adapter (FR-071, PRV-004, OD-20).
 *
 * The sanitizer decodes an uploaded image and writes a fresh file in the same format. sharp does not
 * copy input metadata to the output unless asked, so EXIF (including GPS), XMP, IPTC and comments
 * are dropped. Only the ICC colour profile is kept, because it carries no location or personal data
 * and dropping it shifts colours. EXIF orientation is applied to the pixels before the tag is lost.
 * No original file is kept: callers store only the returned bytes.
 *
 * Only JPEG, PNG and WebP are handled. Other types (PDF) pass through the workflow unchanged.
 */
import sharp from "sharp";

export const SANITIZABLE_IMAGE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;
export type SanitizableImageType = (typeof SANITIZABLE_IMAGE_TYPES)[number];

export function isSanitizableImageType(
  contentType: string,
): contentType is SanitizableImageType {
  return (SANITIZABLE_IMAGE_TYPES as readonly string[]).includes(contentType);
}

export interface ImageSanitizerPort {
  /** Returns a metadata-free copy in the same format. Rejects with `ImageSanitizationError`. */
  sanitize(bytes: Buffer, contentType: SanitizableImageType): Promise<Buffer>;
}

/** The bytes carry the right signature but cannot be decoded as an image of that type. */
export class ImageSanitizationError extends Error {
  public constructor() {
    super("The image could not be sanitized.");
    this.name = "ImageSanitizationError";
  }
}

/** Decoding limit that keeps a small file from expanding into an unbounded bitmap. */
const MAX_INPUT_PIXELS = 100_000_000;
const OUTPUT_QUALITY = 90;

export class SharpImageSanitizer implements ImageSanitizerPort {
  public async sanitize(
    bytes: Buffer,
    contentType: SanitizableImageType,
  ): Promise<Buffer> {
    try {
      const pipeline = sharp(bytes, {
        limitInputPixels: MAX_INPUT_PIXELS,
        failOn: "error",
      })
        .rotate()
        .keepIccProfile();
      switch (contentType) {
        case "image/jpeg":
          return await pipeline.jpeg({ quality: OUTPUT_QUALITY }).toBuffer();
        case "image/png":
          return await pipeline.png().toBuffer();
        case "image/webp":
          return await pipeline.webp({ quality: OUTPUT_QUALITY }).toBuffer();
      }
    } catch {
      // The decoder message can name internals of the file. Nothing of it is propagated.
      throw new ImageSanitizationError();
    }
  }
}
