import * as React from "react";

/** The pages of settings: as wide as their forms need. The way back is above each. */
export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return <div className="w-full min-w-0 max-w-3xl">{children}</div>;
}
