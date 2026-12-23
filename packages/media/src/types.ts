export interface Gps {
  lat: number;
  lon: number;
  alt?: number;
}

/** A JPEG inside the file: a camera's own preview of a RAW, or of a very large photo. */
export interface EmbeddedJpeg {
  offset: number;
  length: number;
  width: number;
  height: number;
  /** The orientation the embedded file itself carries; null when it says nothing. */
  orientation: number | null;
}

/** An uncompressed RGB picture inside a DNG: the only preview many phones and older cameras write. */
export interface EmbeddedBitmap {
  width: number;
  height: number;
  /** In order; eight bits a channel, three channels. */
  strips: { offset: number; length: number }[];
}

export type Container = "jpeg" | "png" | "webp" | "gif" | "tiff" | "heif" | "avif" | "cr3" | "raf" | "mp4" | "quicktime";

/** What a file says about itself. A field the file does not have is left out. */
export interface MediaMetadata {
  container: Container;
  kind: "image" | "raw" | "video";
  /** As shown: the camera's rotation is applied. */
  width?: number;
  height?: number;
  /** EXIF orientation, 1 to 8, of the pixels as stored. */
  orientation?: number;

  make?: string;
  model?: string;
  lensModel?: string;
  software?: string;
  fNumber?: number;
  /** "1/250", or seconds. */
  exposureTime?: string;
  iso?: number;
  focalLength?: number;
  focalLength35?: number;

  /** The camera's wall clock when it was taken: "YYYY-MM-DDTHH:MM:SS". */
  dateTimeOriginal?: string;
  /** Milliseconds past that second, where the camera says. */
  subSecond?: number;
  /** "+05:30": written by the camera, or worked out from its GPS clock. */
  offsetTimeOriginal?: string;
  /** Epoch ms. Without an offset the wall clock is read as UTC. */
  takenAt?: number;
  gps?: Gps;

  title?: string;
  description?: string;
  keywords?: string[];
  /** 1 to 5, or -1 for rejected. */
  rating?: number;
  /** "EQUIRECTANGULAR" for a panorama or 360° photo. */
  projectionType?: string;

  durationMs?: number;
  fps?: number;
  /** The sample entry's four characters: "avc1", "hvc1", "apch" … */
  videoCodec?: string;
  audioCodec?: string;

  /** Apple's id, the same in a Live Photo's still and its video. */
  contentId?: string;
  /** The video at the end of a motion photo. */
  motion?: { offset: number; length: number };
  previews?: EmbeddedJpeg[];
  /** Only where there is no JPEG. */
  bitmap?: EmbeddedBitmap;
}
