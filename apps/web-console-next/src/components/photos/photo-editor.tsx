"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Blend, Crop, Eye, FlipHorizontal2, Loader2, RotateCw, SlidersHorizontal, WandSparkles } from "lucide-react";
import type { EditedPhoto, PhotoAsset, SavedPhotoEdit } from "@saas/contracts/photos";
import { autoAdjust, isNewerPhotoEdit, isNoPhotoEdit, NO_PHOTO_EDIT, PHOTO_ADJUSTMENTS, PHOTO_LOOKS, readPhotoEdit, turnedSize, writePhotoEdit, type PhotoCrop, type PhotoEdit } from "@saas/contracts/photo-edits";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { wrap } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useSession } from "@/lib/session";
import { Darkroom, DarkroomError, Painter, wayTo } from "./darkroom";
import { photoName } from "./describe";
import { drawn, flipped, holdAt, LOOKS, right, shaped, SHAPES, SLIDERS, stepOf, straightened, WHOLE, withCrop, withSlider, type Hold } from "./editing";
import { photosErrorMessage } from "./photos";
import { isStill, PAGES, spring } from "./spring";
import { useReadFile } from "./use-read-file";

type Mode = "adjust" | "looks" | "crop";
const MODES: [Mode, string, React.ComponentType<{ className?: string }>][] = [["adjust", "Adjust", SlidersHorizontal], ["looks", "Looks", Blend], ["crop", "Crop", Crop]];
const EVERY_DAY = 6;
/** Of the turned photo, in shares of it: the part that fills the page. `rest`: how much of what does not stay is seen. */
type View = { x: number; y: number; width: number; height: number; rest: number };
const same = (a: PhotoEdit, b: PhotoEdit) => JSON.stringify(writePhotoEdit(a)) === JSON.stringify(writePhotoEdit(b));
const signed = (v: number) => `${v > 0 ? "+" : ""}${Math.round(v * 10) / 10}`;

interface Opened {
  room: Darkroom;
  small: HTMLCanvasElement;
  was: PhotoEdit;
  revision: number;
}

/**
 * Light, colour, looks and the part that stays. The original is read and
 * drawn on this computer; what is kept is a picture beside it, and the
 * settings, so that the next one goes on from them (PXE-8).
 */
export function PhotoEditor({ orgId, photo, onClose, onDone }: { orgId: string; photo: PhotoAsset; onClose: () => void; onDone: (r: EditedPhoto, smaller: boolean) => void }) {
  const { client } = useSession();
  const read = useReadFile(orgId);
  const [opened, setOpened] = React.useState<Opened | "reading" | { failed: string; again: boolean }>("reading");
  const [round, setRound] = React.useState(0);
  React.useEffect(() => {
    const abort = new AbortController();
    let room: Darkroom | null = null;
    setOpened("reading");
    void (async () => {
      try {
        const [file, saved] = await Promise.all([read(photo, "original", { signal: abort.signal, type: photo.mime }), client.photoLibrary.savedEdit(orgId, photo.id, { signal: abort.signal }) as Promise<SavedPhotoEdit | null>]);
        room = await Darkroom.open(file);
        if (abort.signal.aborted) return room.close();
        setOpened({ room, small: room.small(), was: (saved && readPhotoEdit(saved.edit, room.size)) ?? NO_PHOTO_EDIT, revision: saved?.revision ?? 0 });
      } catch (e) {
        if (abort.signal.aborted) return;
        const code = e instanceof DarkroomError ? e.code : null;
        setOpened(
          code === "cannotRead" ? { failed: "This browser cannot open this kind of photo. The PixelRoll app on your phone can edit it.", again: false }
          : code ? { failed: "This browser cannot draw the photo.", again: false }
          : { failed: "The photo could not be read. Try again in a moment.", again: true },
        );
      }
    })();
    return () => {
      abort.abort();
      room?.close();
    };
  }, [client, orgId, photo.id, read, round]);

  const leave = React.useRef(onClose);
  leave.current = typeof opened === "object" && "room" in opened ? leave.current : onClose;
  return (
    <DialogPrimitive.Root open onOpenChange={(open) => !open && leave.current()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content aria-describedby={undefined} onInteractOutside={(e) => e.preventDefault()} className="dark fixed inset-0 z-50 flex flex-col bg-background text-foreground outline-none [color-scheme:dark]">
          <DialogPrimitive.Title className="sr-only">Edit {photoName(photo)}</DialogPrimitive.Title>
          {typeof opened === "object" && "room" in opened ? (
            <Tools key={round} orgId={orgId} photo={photo} opened={opened} leave={leave} onClose={onClose} onDone={onDone} onAgain={() => setRound(round + 1)} />
          ) : (
            <>
              <div className="flex h-14 shrink-0 items-center px-2 pt-safe sm:px-3">
                <Button variant="ghost" className="h-11 sm:h-9" onClick={onClose}>
                  Cancel
                </Button>
              </div>
              <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center text-sm text-muted-foreground" role="status">
                {opened === "reading" ? <Loader2 className="h-6 w-6 motion-safe:animate-spin" aria-label="Opening the photo" /> : <p className="max-w-sm">{opened.failed}</p>}
                {opened !== "reading" && opened.again && (
                  <Button variant="outline" onClick={() => setRound(round + 1)}>
                    Try again
                  </Button>
                )}
              </div>
            </>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function Tools({ orgId, photo, opened, leave, onClose, onDone, onAgain }: { orgId: string; photo: PhotoAsset; opened: Opened; leave: React.MutableRefObject<() => void>; onClose: () => void; onDone: (r: EditedPhoto, smaller: boolean) => void; onAgain: () => void }) {
  const { client } = useSession();
  const { room, small, was, revision } = opened;
  const { size } = room;
  const [e, setE] = React.useState(was);
  const [mode, setMode] = React.useState<Mode>("adjust");
  const [dial, setDial] = React.useState(0);
  const [all, setAll] = React.useState(() => SLIDERS.slice(EVERY_DAY).some(([k]) => was.adjust[k]));
  const [plain, setPlain] = React.useState(false);
  // The part that was chosen, before the horizon made it smaller, and its shape.
  const [base, setBase] = React.useState<PhotoCrop>(was.crop ?? WHOLE);
  const [shape, setShape] = React.useState<number | null>(base.width < 1 || base.height < 1 ? null : 0);
  const [busy, setBusy] = React.useState(false);
  const [asks, setAsks] = React.useState(false);
  const [problem, setProblem] = React.useState<{ text: string; again: boolean } | null>(null);
  const changed = !same(e, was);
  const choose = (c: PhotoCrop) => {
    setBase(c);
    setE((now) => withCrop(now, straightened(size, c)));
  };
  leave.current = () => (busy ? undefined : changed ? setAsks(true) : onClose());

  const save = async (now: PhotoEdit) => {
    setBusy(true);
    setProblem(null);
    let smaller = false;
    const r = await wrap(async () => {
      if (isNoPhotoEdit(now)) return client.photoLibrary.undoEdit(orgId, photo.id, revision);
      const made = await room.make(now);
      smaller = made.smaller;
      return client.photoLibrary.saveEdit(orgId, photo.id, writePhotoEdit(now), made.picture, revision);
    });
    setBusy(false);
    if (r.ok) return onDone(r.data, smaller);
    if (r.error.code === "conflict") return setProblem({ text: "This photo was edited somewhere else meanwhile. Nothing of yours was saved.", again: true });
    setProblem({ text: photosErrorMessage(r.error.code, "It could not be saved. Your edit is still here: try again in a moment."), again: false });
  };

  const notes = [
    isNewerPhotoEdit(was) && "This was edited with a newer PixelRoll. Some of it is not shown here, and it stays.",
    changed && photo.motion && "Once it is edited, this live photo is shown as a still. Undo all brings the movement back.",
    changed && room.about.hdr && "The edited picture is without the extra brightness that HDR screens show.",
  ].filter(Boolean);

  return (
    <>
      <div className="relative z-10 flex h-14 shrink-0 items-center gap-1 px-2 pt-safe sm:px-3">
        <Button variant="ghost" className="h-11 sm:h-9" disabled={busy} onClick={() => leave.current()}>
          Cancel
        </Button>
        <span className="flex-1" />
        <Button variant="ghost" size="icon" className="h-11 w-11 sm:h-9 sm:w-9" aria-label="Show the original" title="Show the original" aria-pressed={plain} onClick={() => setPlain(!plain)}>
          <Eye className={cn(plain && "text-primary")} />
        </Button>
        {!isNoPhotoEdit(was) && (
          <Button variant="ghost" className="h-11 sm:h-9" disabled={busy} onClick={() => void save(NO_PHOTO_EDIT)}>
            Undo all
          </Button>
        )}
        <Button className="h-11 min-w-20 sm:h-9" disabled={!changed || busy} aria-busy={busy} onClick={() => void save(e)}>
          {busy ? <Loader2 className="motion-safe:animate-spin" aria-label="Saving" /> : "Done"}
        </Button>
      </div>
      {(notes.length > 0 || problem) && (
        <div className="shrink-0 space-y-1 px-4 pb-2 text-center text-xs text-muted-foreground">
          {problem && (
            <p role="alert" className="text-sm text-destructive-text">
              {problem.text}{" "}
              {problem.again && (
                <button type="button" className="underline underline-offset-2" onClick={onAgain}>
                  Look at that edit
                </button>
              )}
            </p>
          )}
          {notes.map((n) => (
            <p key={String(n)}>{n}</p>
          ))}
        </div>
      )}
      <div className={cn("flex min-h-0 flex-1 flex-col lg:flex-row", busy && "pointer-events-none")} inert={busy}>
        <Stage photo={photo} small={small} room={room} e={e} plain={plain} cropping={mode === "crop"} ratio={shape} onPlain={setPlain} onCrop={choose} />
        <div className="flex shrink-0 flex-col gap-3 px-3 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] pt-3 lg:w-80 lg:overflow-y-auto lg:border-l lg:bg-card lg:p-5">
          <div className="flex min-h-[8.5rem] flex-col justify-end lg:order-2 lg:justify-start">
            {mode === "adjust" && (
              <Adjust
                e={e}
                dial={dial}
                all={all}
                onDial={setDial}
                onAll={() => setAll(true)}
                onAuto={() => {
                  const set = autoAdjust(room.lights());
                  setE((now) => ({ ...now, adjust: { ...now.adjust, ...set } as Record<string, number> }));
                  setAll(true);
                }}
                onChange={(k, v) => setE((now) => withSlider(now, k, v))}
              />
            )}
            {mode === "looks" && <Looks room={room} e={e} onChange={(look) => setE((now) => ({ ...now, look }))} />}
            {mode === "crop" && (
              <div className="space-y-3">
                <div className="-mx-3 flex gap-2 overflow-x-auto px-3 pb-1 lg:mx-0 lg:flex-wrap lg:px-0">
                  <Button variant="secondary" size="icon" className="h-11 w-11 shrink-0 rounded-full" aria-label="Rotate" title="Rotate" onClick={() => (setE((now) => withCrop(now, right(now.crop ?? WHOLE))), setBase(right(base)))}>
                    <RotateCw />
                  </Button>
                  <Button variant="secondary" size="icon" className="h-11 w-11 shrink-0 rounded-full" aria-label="Flip" title="Flip" onClick={() => (setE((now) => withCrop(now, flipped(now.crop ?? WHOLE))), setBase(flipped(base)))}>
                    <FlipHorizontal2 />
                  </Button>
                  {SHAPES.map(([ratio, name]) => (
                    <Button
                      key={name}
                      variant={shape === ratio ? "default" : "secondary"}
                      aria-pressed={shape === ratio}
                      className="h-11 shrink-0 rounded-full"
                      onClick={() => {
                        setShape(ratio);
                        if (ratio !== null) choose(shaped(size, ratio, e.crop ?? WHOLE));
                      }}
                    >
                      {name}
                    </Button>
                  ))}
                </div>
                <Dial name="Straighten" value={e.crop?.degrees ?? 0} least={-45} most={45} step={0.5} unit="°" onChange={(degrees) => choose({ ...base, degrees })} />
              </div>
            )}
          </div>
          <div className="flex justify-center gap-1 lg:order-1 lg:justify-stretch">
            {MODES.map(([m, name, Icon]) => (
              <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} className={cn("flex h-14 w-24 flex-col items-center justify-center gap-1 rounded-lg text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:flex-1", mode === m ? "text-primary" : "text-muted-foreground hover:text-foreground")}>
                <Icon className="h-5 w-5" />
                {name}
              </button>
            ))}
          </div>
        </div>
      </div>
      <ConfirmDialog open={asks} onOpenChange={setAsks} title="Leave without saving?" description="What you changed since you opened this photo is lost." confirmLabel="Leave" cancelLabel="Stay" onConfirm={onClose} />
    </>
  );
}

/** A slider with its name, and its number, which sets it back when pressed. */
function Dial({ name, value, least, most, step = 1, unit = "", onChange, className }: { name: string; value: number; least: number; most: number; step?: number; unit?: string; onChange: (v: number) => void; className?: string }) {
  // Where there is no less than nothing, more needs no sign.
  const said = `${least < 0 ? signed(value) : Math.round(value)}${unit}`;
  const place = (v: number) => (100 * (v - least)) / (most - least);
  const [zero, now] = [place(0), place(value)];
  return (
    <div className={cn("space-y-1", className)}>
      <div className="flex items-center justify-between text-sm">
        <span aria-hidden>{name}</span>
        <button type="button" disabled={value === 0} aria-label={`${said}, set ${name} back`} onClick={() => onChange(0)} className="min-h-6 min-w-10 rounded px-1 text-right tabular-nums text-muted-foreground enabled:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {said}
        </button>
      </div>
      <input type="range" aria-label={name} aria-valuetext={said} min={least} max={most} step={step} value={value} onChange={(ev) => onChange(Number(ev.target.value))} className="photo-dial block h-8 w-full cursor-pointer touch-pan-y appearance-none rounded bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" style={{ "--from": `${Math.min(zero, now)}%`, "--to": `${Math.max(zero, now)}%` } as React.CSSProperties} />
    </div>
  );
}

function Adjust({ e, dial, all, onDial, onAll, onAuto, onChange }: { e: PhotoEdit; dial: number; all: boolean; onDial: (i: number) => void; onAll: () => void; onAuto: () => void; onChange: (name: string, v: number) => void }) {
  const some = all ? SLIDERS : SLIDERS.slice(0, EVERY_DAY);
  const one = (i: number, className?: string) => {
    const [k, name] = SLIDERS[i]!;
    const [least, most] = PHOTO_ADJUSTMENTS[k];
    return <Dial key={k} name={name} value={e.adjust[k] ?? 0} least={least} most={most} onChange={(v) => onChange(k, v)} {...(className ? { className } : {})} />;
  };
  const auto = (
    <Button variant="secondary" className="h-11 shrink-0 rounded-full lg:h-9" onClick={onAuto}>
      <WandSparkles aria-hidden /> Auto
    </Button>
  );
  const more = !all && (
    <Button variant="ghost" className="h-11 shrink-0 rounded-full lg:h-9" onClick={onAll}>
      More
    </Button>
  );
  return (
    <>
      <div className="space-y-3 lg:hidden">
        <div className="-mx-3 flex gap-2 overflow-x-auto px-3 pb-1">
          {auto}
          {some.map(([k, name], i) => (
            <Button key={k} variant={i === dial ? "default" : "secondary"} aria-pressed={i === dial} className="relative h-11 shrink-0 rounded-full" onClick={() => onDial(i)}>
              {name}
              {e.adjust[k] ? <span className="absolute bottom-1.5 left-1/2 h-0.5 w-4 -translate-x-1/2 rounded-full bg-current" aria-label="changed" role="img" /> : null}
            </Button>
          ))}
          {more}
        </div>
        {one(dial)}
      </div>
      <div className="hidden space-y-4 lg:block">
        {auto}
        {some.map((_, i) => one(i))}
        {more}
      </div>
    </>
  );
}

function Looks({ room, e, onChange }: { room: Darkroom; e: PhotoEdit; onChange: (look: PhotoEdit["look"]) => void }) {
  const list = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const small = room.small(220);
    const painter = new Painter(document.createElement("canvas"), room.space);
    painter.load(small, true);
    painter.canvas.width = painter.canvas.height = 152;
    const k = 152 / Math.min(small.width, small.height);
    const [left, top] = [(152 - small.width * k) / 2, (152 - small.height * k) / 2];
    list.current!.querySelectorAll("canvas").forEach((c, i) => {
      const look = LOOKS[i]![0];
      painter.draw({ ...NO_PHOTO_EDIT, look: look && { name: look, strength: 100 } }, [1 / k, 0, -left / k, 0, 1 / k, -top / k], 1, null);
      c.getContext("2d", { colorSpace: room.space })?.drawImage(painter.canvas, 0, 0);
    });
    painter.close();
  }, [room]);
  const known = e.look && e.look.name in PHOTO_LOOKS ? e.look : null;
  return (
    <div className="space-y-3">
      <div ref={list} className="-mx-3 flex gap-3 overflow-x-auto px-3 pb-1 pt-1 lg:mx-0 lg:grid lg:grid-cols-3 lg:items-start lg:px-0">
        {LOOKS.map(([look, name]) => {
          const on = (e.look?.name ?? null) === look;
          return (
            <button key={name} type="button" aria-pressed={on} onClick={() => onChange(look && { name: look, strength: 100 })} className={cn("w-[4.75rem] shrink-0 space-y-1 rounded-lg text-center text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:w-auto", on ? "text-primary" : "text-muted-foreground hover:text-foreground")}>
              <canvas width={152} height={152} aria-hidden className={cn("aspect-square w-full rounded-lg border-2", on ? "border-primary" : "border-transparent")} />
              <span className="block">{name}</span>
            </button>
          );
        })}
      </div>
      {known && <Dial name="Strength" value={known.strength} least={0} most={100} onChange={(strength) => onChange(strength === 0 ? null : { name: known.name, strength })} />}
    </div>
  );
}

const HOLDS: [Hold, string, string][] = [
  [{ x: -1, y: -1 }, "Upper left corner", "-left-1 -top-1 cursor-nwse-resize border-l-4 border-t-4"],
  [{ x: 1, y: -1 }, "Upper right corner", "-right-1 -top-1 cursor-nesw-resize border-r-4 border-t-4"],
  [{ x: -1, y: 1 }, "Lower left corner", "-bottom-1 -left-1 cursor-nesw-resize border-b-4 border-l-4"],
  [{ x: 1, y: 1 }, "Lower right corner", "-bottom-1 -right-1 cursor-nwse-resize border-b-4 border-r-4"],
];
const KEYS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** The photo as it will be; or, while the part that stays is chosen, all of it. */
function Stage({ photo, small, room, e, plain, cropping, ratio, onPlain, onCrop }: { photo: PhotoAsset; small: HTMLCanvasElement; room: Darkroom; e: PhotoEdit; plain: boolean; cropping: boolean; ratio: number | null; onPlain: (on: boolean) => void; onCrop: (c: PhotoCrop) => void }) {
  const { size } = room;
  const at = React.useRef<HTMLDivElement>(null);
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const painter = React.useRef<Painter | null>(null);
  const [page, setPage] = React.useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = React.useState(false);
  const c = e.crop ?? WHOLE;
  const target: View = cropping ? { x: 0, y: 0, width: 1, height: 1, rest: 1 } : { x: c.x, y: c.y, width: c.width, height: c.height, rest: 0 };
  const [view, setView] = React.useState(target);
  const seen = React.useRef(view);
  seen.current = view;

  // From one to the other in one movement. While it is still, it goes with what is chosen.
  const first = React.useRef(true);
  const goal = React.useRef(target);
  goal.current = target;
  React.useEffect(() => {
    if (first.current) return void (first.current = false);
    if (isStill()) return setView(goal.current);
    const from = seen.current;
    return spring({ from: 0, to: 1, by: PAGES, near: 0.002, draw: (k) => setView(Object.fromEntries((Object.keys(from) as (keyof View)[]).map((n) => [n, from[n] + (goal.current[n] - from[n]) * k])) as View) });
  }, [cropping]);
  const { quarters, mirror, degrees } = c;
  React.useEffect(() => setView(goal.current), [quarters, mirror, degrees]);

  React.useEffect(() => {
    const look = new ResizeObserver(([r]) => setPage({ w: r!.contentRect.width, h: r!.contentRect.height }));
    look.observe(at.current!);
    return () => look.disconnect();
  }, []);
  React.useEffect(() => {
    let p: Painter;
    try {
      p = new Painter(canvas.current!, room.space);
    } catch {
      return setFailed(true);
    }
    p.load(small, true);
    painter.current = p;
    const lost = () => setFailed(true);
    const el = canvas.current!;
    el.addEventListener("webglcontextlost", lost);
    return () => {
      el.removeEventListener("webglcontextlost", lost);
      painter.current = null;
    };
  }, [room, small]);

  const t = turnedSize(size, c);
  const inset = 20;
  const box = page && (() => {
    const k = Math.min(Math.max(1, page.w - inset * 2) / (view.width * t.width), Math.max(1, page.h - inset * 2) / (view.height * t.height));
    const [w, h] = [t.width * k, t.height * k];
    return { left: page.w / 2 - (view.x + view.width / 2) * w, top: page.h / 2 - (view.y + view.height / 2) * h, width: w, height: h };
  })();
  const stays = box && { left: box.left + c.x * box.width, top: box.top + c.y * box.height, width: c.width * box.width, height: c.height * box.height };
  const ratioNow = ratio === null ? null : (c.width * t.width) / (c.height * t.height);

  React.useLayoutEffect(() => {
    const [p, el] = [painter.current, canvas.current];
    if (!p || !el || !page || !box || !stays) return;
    const dots = Math.min(2, window.devicePixelRatio || 1);
    const [w, h] = [Math.max(1, Math.round(page.w * dots)), Math.max(1, Math.round(page.h * dots))];
    if (el.width !== w) el.width = w;
    if (el.height !== h) el.height = h;
    const [kx, ky] = [w / page.w, h / page.h];
    p.draw(plain ? null : e, wayTo(size, e.crop, { left: box.left * kx, top: box.top * ky, width: box.width * kx, height: box.height * ky }, small), stepOf(small), {
      x: (stays.left + stays.width / 2) * kx, y: (stays.top + stays.height / 2) * ky, reach: Math.hypot(stays.width * kx, stays.height * ky) / 2,
    });
  });

  const pull = (ev: React.PointerEvent) => {
    if (ev.button !== 0 || !box || !stays) return;
    const r = at.current!.getBoundingClientRect();
    const hold = holdAt(stays, ev.clientX - r.left, ev.clientY - r.top);
    if (!hold) return;
    ev.preventDefault();
    const el = ev.currentTarget as HTMLElement;
    el.setPointerCapture(ev.pointerId);
    const [x, y, from] = [ev.clientX, ev.clientY, c];
    const move = (m: PointerEvent) => m.pointerId === ev.pointerId && onCrop(drawn(size, from, hold, (m.clientX - x) / box.width, (m.clientY - y) / box.height, ratioNow));
    const end = (m: PointerEvent) => {
      if (m.pointerId !== ev.pointerId) return;
      if (m.type === "pointercancel") onCrop(from);
      el.removeEventListener("pointermove", move);
      for (const n of ["pointerup", "pointercancel"] as const) el.removeEventListener(n, end);
    };
    el.addEventListener("pointermove", move);
    for (const n of ["pointerup", "pointercancel"] as const) el.addEventListener(n, end);
  };
  const keys = (hold: Hold) => (ev: React.KeyboardEvent) => {
    const by = KEYS[ev.key];
    if (!by) return;
    ev.preventDefault();
    const much = ev.shiftKey ? 0.05 : 0.01;
    onCrop(drawn(size, c, hold, by[0] * much, by[1] * much, ratioNow));
  };

  return (
    <div ref={at} data-editor-stage className="relative min-h-0 min-w-0 flex-1 touch-none select-none overflow-hidden" {...(cropping ? { onPointerDown: pull } : { onPointerDown: (ev) => ev.button === 0 && (ev.currentTarget.setPointerCapture(ev.pointerId), onPlain(true)), onPointerUp: () => onPlain(false), onPointerCancel: () => onPlain(false) })}>
      <canvas ref={canvas} role="img" aria-label={plain ? `${photoName(photo)}, the original` : photoName(photo)} className="absolute inset-0 h-full w-full" />
      {stays && view.rest === 0 && (
        // What does not stay is not seen.
        <div aria-hidden className="pointer-events-none absolute" style={{ ...stays, boxShadow: "0 0 0 9999px hsl(var(--background))" }} />
      )}
      {stays && view.rest > 0 && (
        <div className="absolute" data-part style={{ ...stays, boxShadow: `0 0 0 9999px hsl(var(--background) / ${1 - 0.36 * view.rest})` }}>
          <div className="absolute inset-0 border border-foreground/90" style={{ opacity: view.rest }}>
            {["left-1/3 inset-y-0 border-l", "left-2/3 inset-y-0 border-l", "top-1/3 inset-x-0 border-t", "top-2/3 inset-x-0 border-t"].map((l) => (
              <div key={l} aria-hidden className={cn("absolute border-foreground/45", l)} />
            ))}
            <button type="button" aria-label="Move the part that stays" onKeyDown={keys({ x: 0, y: 0 })} className="absolute inset-6 cursor-move focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
            {HOLDS.map(([hold, name, look]) => (
              <button key={name} type="button" aria-label={name} onKeyDown={keys(hold)} className={cn("absolute h-6 w-6 border-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", look)} />
            ))}
          </div>
        </div>
      )}
      {failed && <p role="alert" className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-muted-foreground">This browser cannot draw the photo.</p>}
    </div>
  );
}
