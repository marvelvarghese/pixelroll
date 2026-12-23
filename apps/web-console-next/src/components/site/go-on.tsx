"use client";

import * as React from "react";

/**
 * Somebody who is signed in has no use for the landing page. On a full load the
 * script in the page has sent them on before anything was painted; this is for
 * coming here from inside the app.
 */
export function GoOn({ tokenKey, lastOrgKey, home }: { tokenKey: string; lastOrgKey: string; /** With `*` for the workspace. */ home: string }) {
  React.useEffect(() => {
    try {
      if (!window.localStorage.getItem(tokenKey)) return;
      const slug = window.localStorage.getItem(lastOrgKey);
      window.location.replace(slug ? home.replace("*", encodeURIComponent(slug)) : "/onboarding");
    } catch {
      /* no storage, so nobody is signed in */
    }
  }, [tokenKey, lastOrgKey, home]);
  return null;
}
