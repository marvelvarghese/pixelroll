import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// The look is held in one place (redesign design.md §2): these pairs stay
// readable, and no page brings colours of its own.

const APP = join(process.cwd(), "../../apps/web-console-next/src");
const css = readFileSync(join(APP, "styles/globals.css"), "utf8");
type Hsl = [number, number, number];
const read = (block: string): Record<string, Hsl> => Object.fromEntries([...block.matchAll(/--([a-z-]+):\s*(\d+) (\d+)% (\d+)%;/g)].map((m) => [m[1]!, [Number(m[2]), Number(m[3]), Number(m[4])] as Hsl]));
const light = read(css.slice(css.indexOf(":root {"), css.indexOf(".dark {")));
const dark = { ...light, ...read(css.slice(css.indexOf(".dark {"), css.indexOf("* {"))) };

function rgb([h, s, l]: Hsl): number[] {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  return [0, 8, 4].map((n) => {
    const k = (n + h / 30) % 12;
    return l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  });
}
const over = (top: Hsl, share: number, under: Hsl): number[] => rgb(top).map((v, i) => v * share + rgb(under)[i]! * (1 - share));
const lum = (c: number[]) => c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i]!, 0);
const contrast = (a: number[], b: number[]) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
};

describe.each([["light", light], ["dark", dark]] as const)("the %s theme", (_name, t) => {
  const c = (name: string): Hsl => t[name] ?? (() => { throw new Error(`no --${name}`); })();
  it.each([
    ["foreground", "background"], ["foreground", "card"], ["foreground", "muted"], ["foreground", "accent"],
    ["muted-foreground", "background"], ["muted-foreground", "card"], ["muted-foreground", "muted"], ["muted-foreground", "accent"],
    ["primary", "background"], ["primary", "accent"], ["primary", "muted"], ["primary-foreground", "primary"],
    ["destructive-foreground", "destructive"], ["warning-foreground", "warning"], ["success-text", "muted"],
    ["field-foreground", "field"], ["ink-on-photo", "on-photo"], ["destructive-on-photo", "on-photo"],
  ])("reads %s on %s", (text, ground) => {
    expect(contrast(rgb(c(text)), rgb(c(ground)))).toBeGreaterThanOrEqual(4.5);
  });
  it.each(["destructive", "warning", "success"])("reads the word for %s on the page and on its own tint", (tone) => {
    for (const ground of ["background", "card"]) {
      expect(contrast(rgb(c(`${tone}-text`)), rgb(c(ground)))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(rgb(c(`${tone}-text`)), over(c(tone), 0.15, c(ground)))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(rgb(c("foreground")), over(c(tone), 0.15, c(ground)))).toBeGreaterThanOrEqual(4.5);
    }
  });
  it.each(["input", "ring", "primary"])("shows the edge of a control: %s", (edge) => {
    for (const ground of ["background", "card"]) expect(contrast(rgb(c(edge)), rgb(c(ground)))).toBeGreaterThanOrEqual(3);
  });
  it("keeps the brand's colour away from red, amber and green", () => {
    const [hue] = c("primary");
    expect(hue).toBeGreaterThan(170);
    expect(hue).toBeLessThan(330);
  });
});

it("has no colours of its own in a page", () => {
  const RAW = /\b(?:bg|text|border|from|via|to|ring|fill|stroke|shadow|divide|outline)-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+)\b/g;
  // Behind one photo, and behind a dialog, it is black in both themes; a QR code is read on white.
  const MAY: Record<string, string[]> = { "components/photos/photo-viewer.tsx": ["bg-black"], "components/photos/shared-page.tsx": ["bg-black"], "components/ui/dialog.tsx": ["bg-black"], "components/ui/sheet.tsx": ["bg-black"], "components/photos/immich-connect-card.tsx": ["bg-white"] };
  const found: string[] = [];
  for (const f of readdirSync(APP, { recursive: true }) as string[]) {
    if (!f.endsWith(".tsx")) continue;
    for (const m of readFileSync(join(APP, f), "utf8").matchAll(RAW)) if (!MAY[f]?.includes(m[0])) found.push(`${f}: ${m[0]}`);
  }
  expect(found).toEqual([]);
});
