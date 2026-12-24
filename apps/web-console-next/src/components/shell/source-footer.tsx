"use client";

import { appConfig } from "@/lib/app-config";

/**
 * The source link every page carries (pixelroll-open-source PXO-1). PixelRoll
 * is AGPL-3.0: §13 asks that users of a deployment over a network are offered
 * its source. A fork that changes the code sets CONSOLE_SOURCE_URL.
 */
export function SourceFooter({ className = "", note }: { className?: string; note?: string }) {
  const { sourceUrl } = appConfig();
  const license = sourceUrl.startsWith("https://github.com/") ? `${sourceUrl}/blob/main/LICENSE` : sourceUrl;
  return (
    <footer className={`text-sm text-muted-foreground ${className}`}>
      {note && <p>{note}</p>}
      <a href={license} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
        GNU AGPL v3
      </a>
      <span aria-hidden> · </span>
      <a href={sourceUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
        Source code
      </a>
      <span aria-hidden> · </span>
      <a href="/third-party.txt" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
        Work of others
      </a>
    </footer>
  );
}
