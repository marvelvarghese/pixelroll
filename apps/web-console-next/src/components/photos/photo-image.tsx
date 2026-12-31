"use client";

import * as React from "react";
import { ImageOff, Lock } from "lucide-react";
import type { PhotoAsset } from "@saas/contracts/photos";
import { cn } from "@/lib/cn";
import { useSession } from "@/lib/session";
import { asPicture, LockedError, openFile } from "./encryption";
import { pictures } from "./picture-memory";
import { useVault } from "./vault";

let whose: string | null = null;

/** Where pictures come from, when not from the signed-in person's own API: a shared link. */
export const PicturesFrom = React.createContext<{ /** Tells its pictures from others'. */ scope: string; load: (assetId: string, part: "thumbnail" | "preview", signal: AbortSignal) => Promise<Blob> } | null>(null);

/** For `version`: another file in a photo's place has another size, and an edit has a number and a day of its own. */
export const pictureOf = (a: Pick<PhotoAsset, "sizeBytes" | "edit">): string => (a.edit ? `${a.sizeBytes}-${a.edit.revision}-${Date.parse(a.edit.updatedAt)}` : String(a.sizeBytes));

/** A photo's thumbnail or preview, from memory when it was seen before. */
export function PhotoImage({ orgId, assetId, part = "thumbnail", alt, className, version = "", fit = "cover", fileId, onMissing }: { orgId: string; assetId: string; part?: "thumbnail" | "preview"; alt: string; className?: string; /** Changes when there is another picture, as once it has been made. */ version?: string; /** Of a photo that is encrypted: its files say it, and another's are refused. */ fileId?: string | undefined; fit?: "cover" | "contain"; onMissing?: () => void }) {
  const { client, token } = useSession();
  const from = React.useContext(PicturesFrom);
  const vault = useVault();
  const byId = React.useRef(vault.byId);
  byId.current = vault.byId;
  // Encrypted, and its library is not open here.
  const [locked, setLocked] = React.useState<string | null>(null);
  // One person's pictures are never another's, not even from memory.
  if (whose !== token) {
    if (whose !== null) pictures.clear();
    whose = token;
  }
  const key = `${from?.scope ?? orgId}/${assetId}/${part}/${version}`;
  const [shown, setShown] = React.useState<{ key: string; url: string | null } | null>(() => {
    const url = pictures.peek(key);
    return url ? { key, url } : null;
  });
  const missing = React.useRef(onMissing);
  missing.current = onMissing;
  // A library was opened, or locked: what was shown of it is looked at again.
  const again = vault.round;
  React.useEffect(
    () =>
      pictures.want(
        key,
        async (signal) => {
          if (from) return asPicture(await from.load(assetId, part, signal));
          try {
            return asPicture(await openFile(await client.photos.file(orgId, assetId, part, { signal, version }), part, (id) => byId.current(id), fileId));
          } catch (e) {
            if (e instanceof LockedError) setLocked(key);
            throw e;
          }
        },
        (url) => {
          setShown({ key, url });
          if (url) setLocked(null);
          if (url === null) missing.current?.();
        },
      ),
    [key, client, from, orgId, assetId, part, version, fileId, again],
  );
  const now = shown?.key === key ? shown : null;
  // A picture that comes in while a button is being pressed would take the press
  // with it: the browser gives no click when what was pressed is gone.
  const still = alt ? "" : "pointer-events-none";
  if (now?.url) return <img src={now.url} alt={alt} draggable={false} decoding="async" className={cn(fit === "cover" ? "object-cover" : "object-contain", "bg-muted", still, className)} />;
  return (
    <div className={cn("flex items-center justify-center bg-muted text-muted-foreground", still, className)} {...(alt ? { role: "img", "aria-label": now ? `${alt} (no picture yet)` : alt } : {})}>
      {now && (locked === key ? <Lock className="h-5 w-5" aria-hidden /> : <ImageOff className="h-5 w-5" aria-hidden />)}
    </div>
  );
}
