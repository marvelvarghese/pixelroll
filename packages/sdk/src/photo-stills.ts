import type { PhotoStill } from "./photos.js";

// Thumbnails made in the browser, for encrypted photos (PXP-13). The sizes are
// those the server makes for the others.

/** What of a browser this needs. Written out, because the SDK is also built where there is none. */
interface Browser {
  createImageBitmap(file: Blob, opts: { imageOrientation: "from-image" }): Promise<{ width: number; height: number; close(): void }>;
  OffscreenCanvas: new (width: number, height: number) => {
    getContext(kind: "2d"): { imageSmoothingQuality: string; drawImage(picture: unknown, x: number, y: number, w: number, h: number): void } | null;
    convertToBlob(opts: { type: string; quality: number }): Promise<Blob>;
  };
}

const STILLS = [
  { part: "preview", size: 1440, quality: 0.82 },
  { part: "thumbnail", size: 250, quality: 0.75 },
] as const;

/**
 * A preview and a thumbnail of a picture the browser can open, the right way up,
 * and its size. Null when it cannot open it (a RAW file; HEIC outside Safari): then
 * the photo is uploaded without, and shows as an icon.
 */
export async function browserStills(file: Blob): Promise<{ width: number; height: number; stills: PhotoStill[] } | null> {
  const browser = globalThis as unknown as Browser;
  const picture = await browser.createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => null);
  if (!picture) return null;
  try {
    const { width, height } = picture;
    const stills: PhotoStill[] = [];
    for (const s of STILLS) {
      const scale = Math.min(1, s.size / Math.max(width, height));
      const [w, h] = [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
      const canvas = new browser.OffscreenCanvas(w, h);
      const draw = canvas.getContext("2d");
      if (!draw) return null;
      draw.imageSmoothingQuality = "high";
      draw.drawImage(picture, 0, 0, w, h);
      stills.push({ part: s.part, image: await canvas.convertToBlob({ type: "image/webp", quality: s.quality }), width: w, height: h });
    }
    return { width, height, stills };
  } finally {
    picture.close();
  }
}
