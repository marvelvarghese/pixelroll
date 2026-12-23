"use client";

import * as React from "react";
import type { StorageConnection } from "@saas/contracts/photos";
import { ChoiceCards } from "./page-parts";
import { ROLE_HELP, ROLE_LABEL } from "./photos";

/** "Use it as a backup?" The first connection is primary, and is not asked. */
export function RoleChoice({ first, value, onChange }: { first: boolean; value: StorageConnection["role"]; onChange: (r: StorageConnection["role"]) => void }) {
  if (first) return <p className="rounded-md bg-muted/50 px-3 py-2 text-sm">This is your first storage, so it holds the main copy of your photos.</p>;
  return <ChoiceCards legend="Use it as a backup?" name="role" value={value} onChange={onChange} choices={(["backup", "primary", "spare"] as const).map((r) => ({ value: r, label: r === "backup" ? "Yes, as a backup" : `No, as a ${ROLE_LABEL[r].toLowerCase()}`, help: ROLE_HELP[r] }))} />;
}
