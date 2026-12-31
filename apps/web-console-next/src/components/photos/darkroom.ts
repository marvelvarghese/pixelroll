// Draws a photo with its edit on the graphics chip: on the page as fast as a
// hand moves, and once more, whole, for the picture that is kept. All of it on
// the person's own computer. No React.

import { croppedSize, PHOTO_LOOKS, sourceOf, type PhotoAdjustment, type PhotoCrop, type PhotoEdit, type PhotoSize } from "@saas/contracts/photo-edits";
import { aboutPicture, lightsOf, stepOf, wayOf, type AboutFile, type Way } from "./editing";

/** The sliders that are about one colour, in the order the program below has them. */
const COLOURS: PhotoAdjustment[] = ["brightness", "contrast", "highlights", "shadows", "blackPoint", "saturation", "vibrance", "warmth", "tint"];
/** As the phones have it: how much of the difference to what is around it is added. */
const SHARP = 1.6;
/** The longest side of what is drawn while somebody looks on. */
const PREVIEW = 2560;
const TILE = 1536;

const VERTEX = `#version 300 es
void main() { gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0); }`;
/** What editedColour and vignetteAt say (packages/contracts/src/photo-edits.ts), point by point. */
const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D photo;
uniform vec2 size;
uniform float high;
uniform vec3 toX;
uniform vec3 toY;
uniform float a[9];
uniform float l[9];
uniform float much;
uniform float sharp;
uniform float noise;
uniform float away;
uniform vec4 dark;
out vec4 to;
const vec3 LIGHT = vec3(0.2126, 0.7152, 0.0722);
float line(float v) { return v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4); }
float code(float v) { return v <= 0.0031308 ? v * 12.92 : 1.055 * pow(v, 1.0 / 2.4) - 0.055; }
vec3 slide(vec3 c, float s[9]) {
  if (s[0] != 0.0) { float gain = pow(2.0, s[0] * 1.4); c = vec3(code(line(c.r) * gain), code(line(c.g) * gain), code(line(c.b) * gain)); }
  if (s[2] != 0.0 || s[3] != 0.0) { float y = clamp(dot(c, LIGHT), 0.0, 1.0); c *= 1.0 + 0.9 * s[3] * (1.0 - y) * (1.0 - y) * (1.0 - y) + 0.9 * s[2] * (1.0 - y) * y * y; }
  if (s[4] != 0.0) { float p = 0.12 * s[4]; c = (c - p) / (1.0 - p); }
  if (s[1] != 0.0) { vec3 x = clamp(c, 0.0, 1.0); c += 0.8 * s[1] * x * (1.0 - x) * (2.0 * x - 1.0); }
  if (s[7] != 0.0 || s[8] != 0.0) { vec3 w = vec3((1.0 + 0.16 * s[7]) * (1.0 + 0.06 * s[8]), 1.0 - 0.1 * s[8], (1.0 - 0.2 * s[7]) * (1.0 + 0.06 * s[8])); c *= w / dot(w, LIGHT); }
  if (s[5] != 0.0 || s[6] != 0.0) { float y = dot(c, LIGHT); float m = clamp(max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b)), 0.0, 1.0); c = y + (c - y) * (1.0 + s[5]) * (1.0 + 0.9 * s[6] * (1.0 - m)); }
  return c;
}
vec4 at(vec2 p) { return texture(photo, clamp(p, vec2(0.5), size - 0.5) / size); }
void main() {
  vec3 px = vec3(gl_FragCoord.x, high - gl_FragCoord.y, 1.0);
  vec2 p = vec2(dot(toX, px), dot(toY, px));
  if (p.x < -0.5 || p.y < -0.5 || p.x > size.x + 0.5 || p.y > size.y + 0.5) { to = vec4(0.0); return; }
  vec4 all = at(p);
  vec3 c = all.rgb;
  if (sharp > 0.0 || noise > 0.0) {
    float light = dot(c, LIGHT);
    vec3 sum = vec3(0.0);
    vec3 like = vec3(0.0);
    float n = 0.0;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec3 q = at(p + vec2(float(x), float(y)) * away).rgb;
      sum += q;
      float k = max(0.0, 1.0 - 8.0 * abs(dot(q, LIGHT) - light));
      like += q * k;
      n += k;
    }
    c += (like / n - c) * noise + (c - sum / 9.0) * sharp;
  }
  c = slide(clamp(c, 0.0, 1.0), a);
  if (much > 0.0) { vec3 x = clamp(c, 0.0, 1.0); c += (slide(x, l) - x) * much; }
  c = clamp(c, 0.0, 1.0);
  if (dark.w > 0.0) { float t = clamp((length(px.xy - dark.xy) / dark.z - 0.35) / 0.65, 0.0, 1.0); c *= 1.0 - 0.7 * dark.w * t * t * (3.0 - 2.0 * t); }
  to = vec4(c * all.a, all.a);
}`;

/** `cannotRead`: not a picture this browser opens. `cannotDraw`: it has no graphics to draw with. */
export class DarkroomError extends Error {
  constructor(readonly code: "cannotRead" | "cannotDraw") {
    super(code);
  }
}

type Space = "srgb" | "display-p3";
function sheet(width: number, height: number, space: Space): CanvasRenderingContext2D {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  const ctx = c.getContext("2d", { colorSpace: space });
  if (!ctx) throw new DarkroomError("cannotDraw");
  return ctx;
}

/** Where the vignette lies, in points of what is drawn: its middle, and from there to a corner. */
export interface Middle {
  x: number;
  y: number;
  reach: number;
}

/** One canvas, one photo on it. */
export class Painter {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly places = new Map<string, WebGLUniformLocation | null>();
  private size: PhotoSize = { width: 1, height: 1 };
  readonly mostSide: number;

  constructor(readonly canvas: HTMLCanvasElement, space: Space) {
    const gl = canvas.getContext("webgl2", { antialias: false, depth: false, alpha: true });
    if (!gl) throw new DarkroomError("cannotDraw");
    this.gl = gl;
    if ("drawingBufferColorSpace" in gl) gl.drawingBufferColorSpace = space;
    if ("unpackColorSpace" in gl) gl.unpackColorSpace = space;
    this.mostSide = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const part = (type: number, text: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, text);
      gl.compileShader(s);
      return s;
    };
    const program = (this.program = gl.createProgram());
    gl.attachShader(program, part(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, part(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new DarkroomError("cannotDraw");
    gl.useProgram(program);
    gl.bindVertexArray(gl.createVertexArray());
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
  }
  private at(name: string) {
    if (!this.places.has(name)) this.places.set(name, this.gl.getUniformLocation(this.program, name));
    return this.places.get(name)!;
  }

  /** `smaller`: it may be drawn smaller than it is. */
  load(from: HTMLCanvasElement, smaller: boolean): void {
    const { gl } = this;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, from);
    if (smaller) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, smaller ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    this.size = { width: from.width, height: from.height };
  }

  /** `way`: from a point of the canvas to one of the photo that was loaded, both in points. An edit that is null shows the photo as it was. */
  draw(e: PhotoEdit | null, way: Way, step: number, middle: Middle | null): void {
    const { gl } = this;
    const look = e?.look ? (PHOTO_LOOKS as Record<string, Partial<Record<PhotoAdjustment, number>>>)[e.look.name] : undefined;
    const s = (name: PhotoAdjustment) => (e?.adjust[name] ?? 0) / 100;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.uniform2f(this.at("size"), this.size.width, this.size.height);
    gl.uniform1f(this.at("high"), this.canvas.height);
    gl.uniform3f(this.at("toX"), way[0], way[1], way[2]);
    gl.uniform3f(this.at("toY"), way[3], way[4], way[5]);
    gl.uniform1fv(this.at("a"), COLOURS.map(s));
    gl.uniform1fv(this.at("l"), COLOURS.map((c) => (look?.[c] ?? 0) / 100));
    gl.uniform1f(this.at("much"), look ? e!.look!.strength / 100 : 0);
    gl.uniform1f(this.at("sharp"), s("sharpness") * SHARP);
    gl.uniform1f(this.at("noise"), s("noise"));
    gl.uniform1f(this.at("away"), step);
    gl.uniform4f(this.at("dark"), middle?.x ?? 0, middle?.y ?? 0, middle?.reach ?? 1, middle ? s("vignette") : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  /** Browsers keep only a few of these at a time. */
  close(): void {
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

/** The largest canvas of this shape that the browser gives, up to this size: some give fewer points than a photo has, and then without a word. */
function largest(size: PhotoSize, space: Space): CanvasRenderingContext2D {
  for (let k = 1; k > 0.1; k *= 0.84) {
    const [w, h] = [Math.max(1, Math.round(size.width * k)), Math.max(1, Math.round(size.height * k))];
    try {
      const ctx = sheet(w, h, space);
      ctx.fillRect(w - 1, h - 1, 1, 1);
      if (ctx.getImageData(w - 1, h - 1, 1, 1).data[3] === 255) return ctx.clearRect(w - 1, h - 1, 1, 1), ctx;
      ctx.canvas.width = 0;
    } catch {
      /* a smaller one */
    }
  }
  throw new DarkroomError("cannotDraw");
}

const turn = () => new Promise<void>((done) => setTimeout(done, 0));

export interface Made {
  picture: Blob;
  size: PhotoSize;
  /** The browser could not hold all of its points. */
  smaller: boolean;
}

/** A photo that was opened to be edited. */
export class Darkroom {
  private constructor(private readonly img: HTMLImageElement, private readonly url: string, private readonly mime: string, readonly size: PhotoSize, readonly about: AboutFile) {}

  static async open(file: Blob): Promise<Darkroom> {
    const about = aboutPicture(new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer()));
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.src = url;
    try {
      await img.decode();
      if (!img.naturalWidth) throw new DarkroomError("cannotRead");
    } catch {
      URL.revokeObjectURL(url);
      throw new DarkroomError("cannotRead");
    }
    return new Darkroom(img, url, file.type, { width: img.naturalWidth, height: img.naturalHeight }, about);
  }
  get space(): Space {
    return this.about.wide ? "display-p3" : "srgb";
  }
  close(): void {
    URL.revokeObjectURL(this.url);
  }

  /** The photo no larger than this, without its edit. */
  small(most = PREVIEW): HTMLCanvasElement {
    const k = Math.min(1, most / Math.max(this.size.width, this.size.height));
    const ctx = sheet(Math.max(1, Math.round(this.size.width * k)), Math.max(1, Math.round(this.size.height * k)), this.space);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(this.img, 0, 0, ctx.canvas.width, ctx.canvas.height);
    return ctx.canvas;
  }
  lights(): number[] {
    const c = this.small(256);
    return lightsOf(c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data);
  }

  /** The picture that is kept: every point of the photo, piece by piece, because a chip takes only so much at once. */
  async make(e: PhotoEdit, signal?: AbortSignal): Promise<Made> {
    const { size } = this;
    const full = croppedSize(size, e.crop);
    const out = largest(full, this.space);
    const { width: w, height: h } = out.canvas;
    const step = stepOf(size);
    const from = (x: number, y: number) => {
      const p = sourceOf(size, e.crop, x / w, y / h);
      return { x: p.x * size.width, y: p.y * size.height };
    };
    const painter = new Painter(document.createElement("canvas"), this.space);
    try {
      for (let y = 0; y < h; y += TILE)
        for (let x = 0; x < w; x += TILE) {
          signal?.throwIfAborted();
          const [tw, th] = [Math.min(TILE, w - x), Math.min(TILE, h - y)];
          // The part of the photo that lies under this piece, and what is around it.
          const corners = [from(x, y), from(x + tw, y), from(x, y + th), from(x + tw, y + th)];
          const [least, most] = [(k: "x" | "y") => Math.max(0, Math.floor(Math.min(...corners.map((c) => c[k]))) - step - 2), (k: "x" | "y", end: number) => Math.min(end, Math.ceil(Math.max(...corners.map((c) => c[k]))) + step + 2)];
          const [sx, sy] = [least("x"), least("y")];
          const [sw, sh] = [Math.max(1, most("x", size.width) - sx), Math.max(1, most("y", size.height) - sy)];
          const k = Math.min(1, painter.mostSide / Math.max(sw, sh));
          const piece = sheet(Math.max(1, Math.round(sw * k)), Math.max(1, Math.round(sh * k)), this.space);
          piece.drawImage(this.img, sx, sy, sw, sh, 0, 0, piece.canvas.width, piece.canvas.height);
          painter.load(piece.canvas, out.canvas.width < full.width);
          painter.canvas.width = tw;
          painter.canvas.height = th;
          painter.draw(e, wayOf((px, py) => { const p = from(x + px, y + py); return { x: ((p.x - sx) * piece.canvas.width) / sw, y: ((p.y - sy) * piece.canvas.height) / sh }; }), step, { x: w / 2 - x, y: h / 2 - y, reach: Math.hypot(w, h) / 2 });
          out.drawImage(painter.canvas, x, y);
          piece.canvas.width = 0;
          await turn();
        }
    } finally {
      painter.close();
    }
    const png = this.mime === "image/png";
    const picture = await new Promise<Blob | null>((done) => out.canvas.toBlob(done, png ? "image/png" : "image/jpeg", 0.94));
    out.canvas.width = 0;
    if (!picture) throw new DarkroomError("cannotDraw");
    return { picture, size: { width: w, height: h }, smaller: w < full.width };
  }
}

/** From a point of the canvas to one of the small photo on it, where `box` is the turned photo's place on the canvas. */
export const wayTo = (size: PhotoSize, c: PhotoCrop | null, box: { left: number; top: number; width: number; height: number }, small: { width: number; height: number }): Way =>
  wayOf((x, y) => {
    const p = sourceOf(size, c && { ...c, x: 0, y: 0, width: 1, height: 1 }, (x - box.left) / box.width, (y - box.top) / box.height);
    return { x: p.x * small.width, y: p.y * small.height };
  });
