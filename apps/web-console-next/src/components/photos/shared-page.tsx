"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { ArrowLeft, ChevronLeft, ChevronRight, Download, Images, Play, Upload } from "lucide-react";
import type { PhotoAsset, SharedAsset, SharedPart, SharedView } from "@saas/contracts/photos";
import { PixelRoll } from "@saas/sdk";
import { ArriveFrame, ArriveTitle } from "@/components/account/arrive-frame";
import { SourceFooter } from "@/components/shell/source-footer";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { takenText } from "./describe";
import { step } from "./grid-layout";
import { Field, Notice } from "./page-parts";
import { PhotoGrid, useSource } from "./photo-grid";
import { PhotoImage, PicturesFrom, pictureOf } from "./photo-image";
import { ListSource } from "./photo-source";
import { formatBytes, MOST_WHOLE, UPLOAD_TYPES } from "./photos";
import { keyFrom } from "./sharing";
import { plural } from "./storage";

/** A visitor is nobody: even somebody who is signed in sees only what the link shows. */
function useVisitor() {
  const { target } = useSession();
  return React.useMemo(() => ({ api: new PixelRoll({ baseUrl: target.url }), base: target.url.replace(/\/+$/, "") }), [target.url]);
}

/** The address of a file, good for a while; null when there is none to be had. */
type FileOf = (assetId: string, part: SharedPart) => Promise<string | null>;

type Step = { at: "loading" } | { at: "password"; wrong: string | null } | { at: "open"; view: SharedView; pass: string | undefined } | { at: "gone" } | { at: "expired" } | { at: "failed" };

export function SharedPage() {
  const [key, setKey] = React.useState<string | null | undefined>(undefined);
  React.useEffect(() => {
    const read = () => setKey(keyFrom(window.location.hash));
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  return key === undefined ? <Waiting /> : key === null ? <Gone /> : <Shared key={key} linkKey={key} />;
}

const Page = ({ children }: { children: React.ReactNode }) => (
  <div className="mx-auto flex min-h-dvh w-full max-w-7xl flex-col px-4 py-6 md:px-8">
    <main className="flex-1">{children}</main>
    <SourceFooter className="mt-12" note="Shared with PixelRoll" />
  </div>
);

const Waiting = () => (
  <Page>
    <div role="status" aria-label="Loading" className="space-y-4">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-72 w-full" />
    </div>
  </Page>
);
const Gone = () => (
  <ArriveFrame>
    <ArriveTitle title="This link does not work">It may have been deleted, or part of it is missing. Ask whoever sent it for a new one.</ArriveTitle>
  </ArriveFrame>
);

function Shared({ linkKey }: { linkKey: string }) {
  const { api } = useVisitor();
  const [s, setS] = React.useState<Step>({ at: "loading" });
  const open = React.useCallback(
    async (pass?: string) => {
      const r = await wrap(() => api.sharedLinks.open(linkKey, pass));
      if (r.ok) setS({ at: "open", view: r.data, pass });
      else setS(r.error.code === "share_password_required" ? { at: "password", wrong: null } : r.error.code === "share_expired" ? { at: "expired" } : r.error.code === "not_found" ? { at: "gone" } : { at: "failed" });
    },
    [api, linkKey],
  );
  React.useEffect(() => void open(), [open]);
  if (s.at === "loading") return <Waiting />;
  if (s.at === "gone") return <Gone />;
  if (s.at === "expired") {
    return (
      <ArriveFrame>
        <ArriveTitle title="This link has expired">Ask whoever sent it for a new one.</ArriveTitle>
      </ArriveFrame>
    );
  }
  if (s.at === "failed") {
    return (
      <ArriveFrame>
        <h1 className="sr-only">Shared photos</h1>
        <Notice tone="error" title="Could not open the link" action={<Button variant="outline" size="sm" onClick={() => void open()}>Try again</Button>}>
          Check your connection and try again.
        </Notice>
      </ArriveFrame>
    );
  }
  if (s.at === "password") {
    return (
      <ArriveFrame>
        <Password
        wrong={s.wrong}
        onTry={async (password) => {
          const r = await wrap(() => api.sharedLinks.unlock(linkKey, password));
          if (r.ok) return open(r.data.pass);
          setS({ at: "password", wrong: r.error.code === "share_password_wrong" ? "That is not the password." : r.error.code === "rate_limited" ? "Too many tries. Wait a while and try again." : "That did not work. Try again." });
        }}
        />
      </ArriveFrame>
    );
  }
  return <Page><Opened linkKey={linkKey} view={s.view} pass={s.pass} onAgain={() => void open(s.pass)} onLocked={() => setS({ at: "password", wrong: null })} /></Page>;
}

function Password({ wrong, onTry }: { wrong: string | null; onTry: (password: string) => Promise<void> }) {
  const [text, setText] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!text) return;
        setBusy(true);
        void onTry(text).finally(() => setBusy(false));
      }}
    >
      <ArriveTitle title="These photos have a password">Whoever sent you the link knows it.</ArriveTitle>
      <Field id="share-password" label="Password" error={wrong ?? undefined}>
        {(p) => <Input {...p} type="password" autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />}
      </Field>
      {wrong && (
        <p role="alert" className="sr-only">
          {wrong}
        </p>
      )}
      <Button type="submit" className="h-11 w-full" loading={busy} disabled={!text}>
        Open
      </Button>
    </form>
  );
}

/** A shared photo in the shape the grid takes; what a link does not say is left out of what is shown. */
const asPhoto = (a: SharedAsset, i: number): PhotoAsset & { shared: SharedAsset; n: number } => ({
  id: a.id, libraryId: "", ownerId: "", kind: a.kind, mime: a.mime ?? "", sizeBytes: a.sizeBytes ?? 0, checksum: "", originalName: a.name ?? null, takenAt: a.takenAt ?? "1970-01-01T00:00:00.000Z",
  width: a.width, height: a.height, durationMs: a.durationMs, favourite: false, archived: false, visibility: "timeline", trashedAt: null, replicaState: "ok" as PhotoAsset["replicaState"],
  copies: { verified: 1, wanted: 1 }, createdAt: "", thumbnail: a.thumbnail, playback: a.playback, motion: a.motion, stack: null, shared: a, n: i,
});
const wordsOf = (a: PhotoAsset): string => {
  const s = (a as ReturnType<typeof asPhoto>).shared;
  const what = s.kind === "video" ? "Video" : "Photo";
  return [`${what} ${(a as ReturnType<typeof asPhoto>).n}`, s.takenAt ? takenText(a) : null, s.name].filter(Boolean).join(", ");
};

function Opened({ linkKey, view, pass, onAgain, onLocked }: { linkKey: string; view: SharedView; pass: string | undefined; onAgain: () => void; onLocked: () => void }) {
  const { api, base } = useVisitor();
  const links = api.sharedLinks;
  const [openId, setOpenId] = React.useState<string | null>(null);
  const locked = React.useRef(onLocked);
  locked.current = onLocked;
  const source = React.useMemo(() => {
    let n = 0;
    return new ListSource({
      page: async (cursor) => {
        if (cursor === undefined) n = 0;
        try {
          const page = await links.openAssets(linkKey, { ...(cursor ? { cursor } : {}), ...(pass ? { pass } : {}) });
          return { data: page.data.map((a) => asPhoto(a, ++n)), meta: page.meta };
        } catch (e) {
          if ((e as { code?: string }).code === "share_password_required") locked.current();
          throw e;
        }
      },
    });
  }, [links, linkKey, pass]);
  useSource(source);
  const grid = React.useRef<React.ComponentRef<typeof PhotoGrid>>(null);
  const load = React.useCallback(
    async (assetId: string, part: "thumbnail" | "preview", signal: AbortSignal) => {
      // The pass goes in a header, and never into an address: a video and a download have a ticket there.
      const r = await fetch(base + links.filePath(linkKey, assetId, part), { signal, referrerPolicy: "no-referrer", ...(pass ? { headers: { "x-share-pass": pass } } : {}) });
      if (!r.ok) throw Object.assign(new Error("no picture"), r.status === 429 ? { code: "rate_limited", retryAfterSeconds: Number(r.headers.get("retry-after")) || 5 } : {});
      return r.blob();
    },
    [base, links, linkKey, pass],
  );
  const from = React.useMemo(() => ({ scope: `share/${linkKey}`, load }), [linkKey, load]);
  const total = source.sections()[0]?.count ?? 0;
  const fileOf = React.useCallback(
    async (assetId: string, part: SharedPart) => {
      const r = await ticketFor(() => links.tickets(linkKey, { files: [{ assetId, part }] }, pass).then((t) => t.files[0]), pass, () => locked.current());
      return r && base + links.filePath(linkKey, assetId, part, r.ticket);
    },
    [base, links, linkKey, pass],
  );

  return (
    <PicturesFrom.Provider value={from}>
      <header className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 basis-72">
          <h1 className="text-2xl font-semibold leading-tight tracking-tight sm:text-3xl [overflow-wrap:anywhere]">{view.title ?? "Shared photos"}</h1>
          {view.description && <p className="mt-1 max-w-2xl whitespace-pre-line text-sm [overflow-wrap:anywhere]">{view.description}</p>}
          <p className="mt-1 text-sm text-muted-foreground">{plural(view.assetCount, "photo")}</p>
        </div>
        {view.allowDownload && total > 0 && <Archives linkKey={linkKey} pass={pass} onLocked={onLocked} />}
      </header>
      {view.allowUpload && (
        <Contribute
          linkKey={linkKey}
          pass={pass}
          onAdded={() => {
            void source.reload();
            onAgain();
          }}
        />
      )}
      {source.status() === "loading" ? (
        <Waiting />
      ) : source.status() === "error" ? (
        <Notice tone="error" title="Could not load the photos" action={<Button variant="outline" size="sm" onClick={() => source.retry()}>Try again</Button>} />
      ) : total === 0 ? (
        <EmptyState icon={Images} title="No photos yet" />
      ) : (
        <PhotoGrid ref={grid} orgId="" source={source} label="Shared photos" nameOf={wordsOf} onOpen={(a) => setOpenId(a.id)} />
      )}
      {source.more() && source.broken(0) && (
        <div className="py-6 text-center">
          <Button variant="outline" onClick={() => source.retry()}>
            Could not load more. Try again
          </Button>
        </div>
      )}
      {openId && (
        <Large
          source={source}
          assetId={openId}
          fileOf={fileOf}
          plainOf={(id) => base + links.filePath(linkKey, id, "original")}
          hasPass={pass !== undefined}
          download={view.allowDownload}
          onGo={setOpenId}
          onClose={() => {
            const place = source.find(openId);
            setOpenId(null);
            if (place) requestAnimationFrame(() => grid.current?.show(place));
          }}
        />
      )}
    </PicturesFrom.Provider>
  );
}

/**
 * What stands in a file's address where the link has a password. It lasts some
 * minutes, so it is asked for when the file is wanted. Null: there is none to
 * be had; if the password was changed, it is asked for again.
 */
async function ticketFor(ask: () => Promise<{ ticket: string | null } | undefined>, pass: string | undefined, onLocked: () => void): Promise<{ ticket: string | null } | null> {
  if (!pass) return { ticket: null };
  const r = await wrap(ask);
  if (r.ok) return r.data ?? null;
  if (r.error.code === "share_password_required") onLocked();
  return null;
}

function Archives({ linkKey, pass, onLocked }: { linkKey: string; pass: string | undefined; onLocked: () => void }) {
  const { api, base } = useVisitor();
  const [all, setAll] = React.useState<{ count: number; sizeBytes: number }[] | "failed" | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [stuck, setStuck] = React.useState(false);
  const get = async (n: number) => {
    setBusy(true);
    setStuck(false);
    const t = await ticketFor(() => api.sharedLinks.tickets(linkKey, { archives: [n] }, pass).then((x) => x.archives[0]), pass, onLocked);
    setBusy(false);
    if (t) window.location.assign(base + api.sharedLinks.archivePath(linkKey, n, t.ticket));
    else setStuck(true);
  };
  const plan = async () => {
    setBusy(true);
    const r = await wrap(() => api.sharedLinks.archives(linkKey, pass));
    setBusy(false);
    if (!r.ok && r.error.code === "share_password_required") return onLocked();
    setAll(r.ok ? r.data : "failed");
    if (r.ok && r.data.length === 1) await get(1);
  };
  if (Array.isArray(all) && all.length > 1) {
    return (
      <div className="space-y-1 text-sm">
        <ul aria-label="Downloads" className="space-y-1">
          {all.map((a, i) => (
            <li key={i}>
              <button type="button" disabled={busy} className="flex min-h-9 items-center gap-2 underline underline-offset-2 disabled:opacity-60" onClick={() => void get(i + 1)}>
                <Download className="h-4 w-4" aria-hidden /> File {i + 1} of {all.length}: {plural(a.count, "photo")}, {formatBytes(a.sizeBytes)}
              </button>
            </li>
          ))}
        </ul>
        {stuck && <DidNotWork />}
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <Button variant="outline" loading={busy} onClick={() => void plan()}>
        {!busy && <Download aria-hidden />} Download all
      </Button>
      {(all === "failed" || stuck) && <DidNotWork />}
    </div>
  );
}

const DidNotWork = () => (
  <p role="alert" className="text-xs text-destructive-text">
    That did not work. Try again.
  </p>
);

/**
 * Plays a shared video. Its address holds a ticket that is over some time after
 * the video could have been watched; one left paused for longer gets another,
 * once, and goes on where it was.
 */
function Film({ assetId, part, fileOf, name, onEnded, onBroken }: { assetId: string; part: "playback" | "motion"; fileOf: FileOf; name: string; onEnded: () => void; onBroken: () => void }) {
  const [src, setSrc] = React.useState<string | null>(null);
  const video = React.useRef<HTMLVideoElement>(null);
  const again = React.useRef<{ at: number; playing: boolean } | null>(null);
  const wasPlaying = React.useRef(false);
  const live = React.useRef(true);
  const broken = React.useRef(onBroken);
  broken.current = onBroken;
  const get = React.useCallback(async () => {
    const href = await fileOf(assetId, part);
    if (!live.current) return;
    if (href) setSrc(href);
    else broken.current();
  }, [assetId, fileOf, part]);
  React.useEffect(() => {
    live.current = true;
    void get();
    return () => void (live.current = false);
  }, [get]);
  if (!src) return <Skeleton role="status" aria-label="Loading the video" className="absolute inset-0 m-auto h-24 w-24 rounded-full" />;
  return (
    <video
      ref={video}
      src={src}
      controls
      playsInline
      autoPlay={part === "motion"}
      muted={part === "motion"}
      aria-label={name}
      className="absolute inset-0 h-full w-full object-contain"
      onEnded={onEnded}
      onPlay={() => (wasPlaying.current = true)}
      onPause={() => (wasPlaying.current = false)}
      onLoadedMetadata={(e) => {
        const to = again.current;
        if (!to || to.at === 0) return;
        e.currentTarget.currentTime = to.at;
        if (to.playing) void e.currentTarget.play().catch(() => undefined);
      }}
      onError={(e) => {
        // Without a password nothing in the address can be over.
        if (again.current || !src.includes("?ticket=")) return onBroken();
        again.current = { at: e.currentTarget.currentTime, playing: wasPlaying.current };
        void get();
      }}
    />
  );
}

/** Opens the file itself in a tab of its own. */
function Original({ assetId, fileOf, hasPass, plain, name }: { assetId: string; fileOf: FileOf; hasPass: boolean; plain: string; name: string }) {
  const [busy, setBusy] = React.useState(false);
  const look = "h-11 w-11 sm:h-9 sm:w-9";
  if (!hasPass) {
    return (
      <Button asChild variant="ghost" size="icon" className={look}>
        <a href={plain} download={name} referrerPolicy="no-referrer" target="_blank" rel="noreferrer" aria-label="Download">
          <Download />
        </a>
      </Button>
    );
  }
  const get = async () => {
    // Opened at the click, as a browser allows no tab later than that.
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    setBusy(true);
    const href = await fileOf(assetId, "original");
    setBusy(false);
    if (!href) tab?.close();
    else if (tab) tab.location.replace(href);
    else window.location.assign(href);
  };
  return (
    <Button variant="ghost" size="icon" className={look} aria-label="Download" disabled={busy} onClick={() => void get()}>
      <Download />
    </Button>
  );
}

const WHY: Record<string, string> = {
  payload_too_large: "Over 95 MB, the most a link takes. Give it to whoever sent you this link.",
  unsupported_media_type: "This kind of file is not taken.",
  quota_exceeded: "This link has taken all the photos it can.",
  rate_limited: "Too many at once. Wait a moment.",
  share_forbidden: "This link no longer takes photos.",
};

function Contribute({ linkKey, pass, onAdded }: { linkKey: string; pass: string | undefined; onAdded: () => void }) {
  const { api } = useVisitor();
  const input = React.useRef<HTMLInputElement>(null);
  const [at, setAt] = React.useState<string | null>(null);
  const [out, setOut] = React.useState<{ added: number; failed: { name: string; why: string }[] } | null>(null);
  const send = async (files: File[]) => {
    if (files.length === 0) return;
    const now = { added: 0, failed: [] as { name: string; why: string }[] };
    setOut(null);
    for (const [i, f] of files.entries()) {
      setAt(`Adding ${i + 1} of ${files.length}`);
      // Not sent at all: it would be refused only once it had arrived.
      if (f.size > MOST_WHOLE) {
        now.failed.push({ name: f.name, why: WHY.payload_too_large! });
        continue;
      }
      const r = await wrap(() => api.sharedLinks.contribute(linkKey, f, { filename: f.name, takenAt: new Date(f.lastModified).toISOString(), ...(pass ? { pass } : {}) }));
      if (r.ok) now.added++;
      else {
        now.failed.push({ name: f.name, why: WHY[r.error.code] ?? "It could not be added." });
        if (r.error.code === "share_forbidden" || r.error.code === "quota_exceeded") break;
      }
    }
    setAt(null);
    setOut(now);
    if (input.current) input.current.value = "";
    if (now.added) onAdded();
  };
  return (
    <div className="mb-5 space-y-3">
      <div className="flex flex-wrap items-center gap-3 rounded-md border bg-card px-4 py-3 text-sm">
        <p className="flex-1 basis-60">You can add your own photos. Everyone with this link sees them.</p>
        <input ref={input} type="file" multiple accept={UPLOAD_TYPES} className="hidden" aria-hidden tabIndex={-1} data-testid="contribute-input" onChange={(e) => void send(Array.from(e.target.files ?? []))} />
        <Button loading={at !== null} onClick={() => input.current?.click()}>
          {at === null && <Upload aria-hidden />} Add photos
        </Button>
      </div>
      {at && <Notice live>{at}</Notice>}
      {out && out.added > 0 && <Notice tone="success">{plural(out.added, "photo")} added. Thank you.</Notice>}
      {out && out.failed.length > 0 && (
        <Notice tone="error" title={`${plural(out.failed.length, "file")} could not be added`}>
          <ul>
            {out.failed.slice(0, 20).map((f, i) => (
              <li key={i} className="[overflow-wrap:anywhere]">
                {f.name}: {f.why}
              </li>
            ))}
          </ul>
        </Notice>
      )}
    </div>
  );
}

function Large({ source, assetId, fileOf, plainOf, hasPass, download, onGo, onClose }: { source: ListSource; assetId: string; fileOf: FileOf; /** The address where the link has no password. */ plainOf: (assetId: string) => string; hasPass: boolean; download: boolean; onGo: (id: string) => void; onClose: () => void }) {
  const place = source.find(assetId);
  const a = place ? source.at(place) : undefined;
  const stage = React.useRef<HTMLDivElement>(null);
  const swipe = React.useRef<{ x: number; y: number } | null>(null);
  const [broken, setBroken] = React.useState(false);
  const [moving, setMoving] = React.useState(false);
  React.useEffect(() => {
    setBroken(false);
    setMoving(false);
  }, [assetId]);
  const sections = source.sections();
  const [before, after] = place ? [step(sections, place, -1), step(sections, place, 1)] : [null, null];
  React.useEffect(() => {
    if (place) void source.ensure(0, place.index + 30).catch(() => undefined);
  }, [place?.index, source]);
  if (!a) return null;
  const go = (p: typeof before) => {
    const next = p && source.at(p);
    if (next) onGo(next.id);
  };
  const s = (a as ReturnType<typeof asPhoto>).shared;
  const arrow = "absolute top-1/2 flex h-12 w-12 -translate-y-1/2 items-center justify-center rounded-full bg-scrim text-scrim-foreground hover:bg-scrim-solid focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
  const film = a.playback !== null ? "playback" : moving ? "motion" : null;
  return (
    <DialogPrimitive.Root open onOpenChange={(on) => !on && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="dark fixed inset-0 z-50 flex flex-col bg-background text-foreground outline-none [color-scheme:dark]"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            stage.current?.focus();
          }}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            if ((e.target as HTMLElement).closest("video")) return;
            if (e.key === "ArrowLeft") go(before);
            if (e.key === "ArrowRight") go(after);
          }}
        >
          <header className="flex h-14 shrink-0 items-center gap-1 px-2 pt-safe sm:px-3">
            <Button variant="ghost" size="icon" className="h-11 w-11 sm:h-9 sm:w-9" aria-label="Back to the photos" onClick={onClose}>
              <ArrowLeft />
            </Button>
            <DialogPrimitive.Title aria-live="polite" className="min-w-0 flex-1 truncate px-1 text-sm font-medium">
              {wordsOf(a)}
            </DialogPrimitive.Title>
            {a.motion && a.playback === null && (
              <Button variant="ghost" size="icon" className="h-11 w-11 sm:h-9 sm:w-9" aria-label={moving ? "Stop" : "Play the live photo"} aria-pressed={moving} onClick={() => setMoving(!moving)}>
                <Play />
              </Button>
            )}
            {download && <Original key={a.id} assetId={a.id} fileOf={fileOf} hasPass={hasPass} plain={plainOf(a.id)} name={s.name ?? ""} />}
          </header>
          <div
            ref={stage}
            tabIndex={-1}
            className="relative min-h-0 flex-1 touch-pan-y overflow-hidden outline-none"
            onPointerDown={(e) => e.pointerType === "touch" && e.isPrimary && (swipe.current = { x: e.clientX, y: e.clientY })}
            onPointerUp={(e) => {
              const from = swipe.current;
              swipe.current = null;
              if (from && Math.abs(e.clientX - from.x) > 56 && Math.abs(e.clientY - from.y) < 60) go(e.clientX > from.x ? before : after);
            }}
          >
            {film && !broken ? (
              <Film key={`${a.id}-${film}`} assetId={a.id} part={film} fileOf={fileOf} name={wordsOf(a)} onEnded={() => setMoving(false)} onBroken={() => setBroken(true)} />
            ) : a.thumbnail === "ready" ? (
              <>
                <PhotoImage orgId="" assetId={a.id} version={pictureOf(a)} alt="" fit="contain" className="absolute inset-0 h-full w-full bg-transparent" />
                <PhotoImage orgId="" assetId={a.id} version={pictureOf(a)} part="preview" alt={wordsOf(a)} fit="contain" className="absolute inset-0 h-full w-full bg-transparent" />
              </>
            ) : (
              <p className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">{a.thumbnail === "pending" ? "The picture is getting ready." : "There is no picture of this file to show."}</p>
            )}
            {(broken || (s.kind === "video" && a.playback === null)) && <p className="absolute inset-x-0 bottom-6 mx-auto w-fit rounded bg-scrim px-3 py-2 text-sm text-scrim-foreground">This video cannot be played here.</p>}
            {before && (
              <button type="button" aria-label="Photo before" className={`${arrow} left-2`} onClick={() => go(before)}>
                <ChevronLeft className="h-6 w-6" aria-hidden />
              </button>
            )}
            {after && (
              <button type="button" aria-label="Next photo" className={`${arrow} right-2`} onClick={() => go(after)}>
                <ChevronRight className="h-6 w-6" aria-hidden />
              </button>
            )}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
