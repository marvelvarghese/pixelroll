"use client";

import { appConfig } from "@/lib/app-config";

/**
 * The source link every page carries (pixelroll-open-source PXO-1). PixelRoll
 * is AGPL-3.0: §13 asks that users of a deployment over a network are offered
 * its source. A fork that changes the code sets CONSOLE_SOURCE_URL.
 */
export function SourceFooter({ className = "" }: { className?: string }) {
  const { productName, sourceUrl } = appConfig();
  const license = sourceUrl.startsWith("https://github.com/") ? `${sourceUrl}/blob/main/LICENSE` : sourceUrl;
  return (
    <footer className={`text-[11px] text-muted-foreground ${className}`}>
      {productName} is free software under the{" "}
      <a href={license} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
        GNU AGPL v3
      </a>
      .{" "}
      <a href={sourceUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
        Source code
      </a>
    </footer>
  );
}
