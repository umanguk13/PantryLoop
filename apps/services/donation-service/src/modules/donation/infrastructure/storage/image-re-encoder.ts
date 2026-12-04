import sharp from "sharp";

/**
 * Port that re-encodes an uploaded image so no EXIF, GPS or other metadata survives (FR-053, PRV-004).
 * The caller has already checked the declared type, the size and the magic bytes.
 */
export interface ImageReEncoderPort {
  reEncode(bytes: Buffer, contentType: string): Promise<ReEncodedImage>;
}

export interface ReEncodedImage {
  readonly bytes: Buffer;
  readonly contentType: string;
}

/** Raised when the bytes cannot be decoded as the declared image type. The application maps it to IMAGE_REJECTED. */
export class ImageDecodeError extends Error {
  constructor() {
    super("The image could not be decoded.");
    this.name = "ImageDecodeError";
  }
}

/** Content types this service can detect by magic bytes and re-encode. */
export const SUPPORTED_IMAGE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export type SupportedImageType = (typeof SUPPORTED_IMAGE_TYPES)[number];

/**
 * Detect the real type from the leading bytes (FR-050). Returns undefined for anything that is not
 * a JPEG, PNG or WebP signature. The declared content type is never trusted.
 */
export function detectImageType(bytes: Buffer): SupportedImageType | undefined {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
  ) {
    return "image/png";
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
    bytes.subarray(8, 12).toString("latin1") === "WEBP"
  ) {
    return "image/webp";
  }
  return undefined;
}

/**
 * Decompression-bomb guard: a small file can decode to a very large raster. This is an engineering safety
 * limit, not a Product Owner policy value.
 */
const MAX_INPUT_PIXELS = 50_000_000;

/**
 * Real implementation on sharp (libvips). Output carries pixel data only: sharp drops EXIF, XMP, IPTC, ICC
 * and GPS unless `withMetadata` is requested, and this class never requests it. `rotate()` bakes the EXIF
 * orientation into the pixels first so the picture keeps its upright look after the tag is gone.
 */
export class SharpImageReEncoder implements ImageReEncoderPort {
  async reEncode(bytes: Buffer, contentType: string): Promise<ReEncodedImage> {
    try {
      const pipeline = sharp(bytes, {
        failOn: "error",
        limitInputPixels: MAX_INPUT_PIXELS,
      }).rotate();
      switch (contentType) {
        case "image/jpeg":
          return {
            bytes: await pipeline.jpeg().toBuffer(),
            contentType,
          };
        case "image/png":
          return { bytes: await pipeline.png().toBuffer(), contentType };
        case "image/webp":
          return { bytes: await pipeline.webp().toBuffer(), contentType };
        default:
          throw new ImageDecodeError();
      }
    } catch {
      // The cause can name internals of the file. It is dropped on purpose.
      throw new ImageDecodeError();
    }
  }
}

/**
 * Test double. Returns the bytes unchanged unless told to fail, so tests can observe what reaches storage
 * without running libvips. It strips nothing: use `SharpImageReEncoder` to test stripping.
 */
export class FakeImageReEncoder implements ImageReEncoderPort {
  private failing = false;
  calls = 0;

  setFailing(failing: boolean): void {
    this.failing = failing;
  }

  reEncode(bytes: Buffer, contentType: string): Promise<ReEncodedImage> {
    this.calls += 1;
    if (this.failing) return Promise.reject(new ImageDecodeError());
    return Promise.resolve({ bytes: Buffer.from(bytes), contentType });
  }
}
