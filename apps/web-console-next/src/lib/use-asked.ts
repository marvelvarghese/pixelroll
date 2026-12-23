"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";

/** Whether the address that led here asks for something to be open at once, as `?invite`. It is asked once: not again by Reload. */
export function useAsked(name: string): boolean {
  const params = useSearchParams();
  const [asked] = React.useState(() => params.get(name) !== null);
  React.useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has(name)) return;
    url.searchParams.delete(name);
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  }, [name]);
  return asked;
}
