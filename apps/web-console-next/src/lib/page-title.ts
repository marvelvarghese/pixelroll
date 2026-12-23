"use client";

import * as React from "react";
import { appConfig } from "./app-config";

/** What the browser's tab and a screen reader call the page. */
export function usePageTitle(title: string | null): void {
  React.useEffect(() => {
    const name = appConfig().productName;
    document.title = title ? `${title} - ${name}` : name;
  }, [title]);
}
