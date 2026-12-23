"use client";

import * as React from "react";
import { ImageOff } from "lucide-react";
import { cn } from "@/lib/cn";
import { useSession } from "@/lib/session";
import { pictureStore } from "./picture-store";

const pictures = pictureStore();
let whose: string | null = null;

/** Where pictures come from, when not from the signed-in person's own API: a shared link. */
export const PicturesFrom = React.createContext<{ /** Tells its pictures from others'. */ scope: string; load: (assetId: string, part: "thumbnail" | "preview", signal: AbortSignal) => Promise<Blob> } | null>(null);

/** For `version`: another file in a photo's place has another size. */
export const pictureOf = (a: { sizeBytes: number }): string => String(a.sizeBytes);

/** A photo's thumbnail or preview, from memory when it was seen before. */
export function PhotoImage({ orgId, assetId, part = "thumbnail", alt, className, version = "", fit = "cover", onMissing }: { orgId: string; assetId: string; part?: "thumbnail" | "preview"; alt: string; className?: string; /** Changes when there is another picture, as once it has been made. */ version?: string; fit?: "cover" | "contain"; onMissing?: () => void }) {
  const { client, token } = useSession();
  const from = React.useContext(PicturesFrom);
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
  React.useEffect(
    () =>
      pictures.want(
        key,
        (signal) => (from ? from.load(assetId, part, signal) : client.photos.file(orgId, assetId, part, { signal, version })),
        (url) => {
          setShown({ key, url });
          if (url === null) missing.current?.();
        },
      ),
    [key, client, from, orgId, assetId, part, version],
  );
  const now = shown?.key === key ? shown : null;
  // A picture that comes in while a button is being pressed would take the press
  // with it: the browser gives no click when what was pressed is gone.
  const still = alt ? "" : "pointer-events-none";
  if (now?.url) return <img src={now.url} alt={alt} draggable={false} decoding="async" className={cn(fit === "cover" ? "object-cover" : "object-contain", "bg-muted", still, className)} />;
  return (
    <div className={cn("flex items-center justify-center bg-muted text-muted-foreground", still, className)} {...(alt ? { role: "img", "aria-label": now ? `${alt} (no picture yet)` : alt } : {})}>
      {now && <ImageOff className="h-5 w-5" aria-hidden />}
    </div>
  );
}
