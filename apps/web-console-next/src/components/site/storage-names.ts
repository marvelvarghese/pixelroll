/**
 * The storage services the landing page names, in plain text. The owner says
 * which: only ones that were tried on real accounts and work on this deployment
 * (specs/epics/pixelroll-redesign, risk PXD-B). A kind without names is still
 * described; adding a name here is all it takes.
 */
export const STORAGE_KINDS: { id: string; title: string; text: string; names: string[] }[] = [
  { id: "drive", title: "A cloud drive", text: "You sign in there. PixelRoll never sees your password.", names: [] },
  { id: "cloud", title: "Cloud storage you rent", text: "A bucket, connected with a key.", names: [] },
  { id: "own", title: "Your own server", text: "One that can be reached from the internet over https.", names: [] },
];
