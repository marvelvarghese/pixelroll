"use client";

import * as React from "react";
import { ImageOff } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { useSession } from "@/lib/session";
import { asPicture } from "./encryption";

/** A square picture read through the API, which needs the session's token. */
export function BlobImage({ load, alt }: { load: () => Promise<Blob>; alt: string }) {
  const [src, setSrc] = React.useState<string | null>(null);
  const [missing, setMissing] = React.useState(false);
  React.useEffect(() => {
    let url: string | null = null;
    let alive = true;
    setSrc(null);
    setMissing(false);
    load()
      .then((blob) => {
        if (!alive) return;
        url = URL.createObjectURL(asPicture(blob));
        setSrc(url);
      })
      .catch(() => alive && setMissing(true));
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [load]);
  if (src) return <img src={src} alt={alt} className="aspect-square w-full rounded-md bg-muted object-cover" />;
  return (
    <div className="flex aspect-square w-full items-center justify-center overflow-hidden rounded-md bg-muted text-muted-foreground">
      {missing ? <ImageOff className="h-5 w-5" aria-label="Picture not ready" /> : <Skeleton className="h-full w-full" />}
    </div>
  );
}

export function PhotoThumb({ orgId, assetId, alt }: { orgId: string; assetId: string; alt: string }) {
  const { client } = useSession();
  const load = React.useCallback(() => client.photos.file(orgId, assetId, "thumbnail"), [client, orgId, assetId]);
  return <BlobImage load={load} alt={alt} />;
}
