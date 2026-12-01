import sharp from "sharp";
import type {
  ImageSanitizerPort,
  SanitizableImageType,
} from "../../src/modules/organization/infrastructure/storage/image-sanitizer.ts";

/**
 * Test double for the sanitizer port. Records every call and returns a fixed marker payload, or
 * throws when `failWith` is set. Used where a test is about the workflow, not about the pixels.
 */
export class FakeImageSanitizer implements ImageSanitizerPort {
  public readonly calls: Array<{ size: number; contentType: string }> = [];
  public failWith: Error | undefined;
  public readonly output = Buffer.from("SANITIZED-BY-TEST-DOUBLE");

  public sanitize(
    bytes: Buffer,
    contentType: SanitizableImageType,
  ): Promise<Buffer> {
    this.calls.push({ size: bytes.length, contentType });
    if (this.failWith !== undefined) return Promise.reject(this.failWith);
    return Promise.resolve(this.output);
  }
}

export const GPS_MARKER = "secret-copyright-marker";

/** A small real JPEG whose EXIF block carries GPS coordinates and a text marker. */
export async function jpegWithGps(): Promise<Buffer> {
  return sharp({
    create: { width: 8, height: 8, channels: 3, background: "#cc3300" },
  })
    .jpeg()
    .withExif({
      IFD0: { Copyright: GPS_MARKER },
      IFD3: {
        GPSLatitudeRef: "N",
        GPSLatitude: "12/1 58/1 12/1",
        GPSLongitudeRef: "E",
        GPSLongitude: "77/1 35/1 24/1",
      },
    })
    .toBuffer();
}

export async function plainPng(): Promise<Buffer> {
  return sharp({
    create: { width: 4, height: 4, channels: 3, background: "#003366" },
  })
    .png()
    .toBuffer();
}

export function pdfBytes(): Buffer {
  return Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
}
