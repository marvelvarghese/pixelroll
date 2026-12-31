"use client";

import * as React from "react";
import type { PhotoAsset } from "@saas/contracts/photos";
import { useSession } from "@/lib/session";
import { openFile, safeType } from "./encryption";
import { useVault } from "./vault";

/** Reads a photo's file, and decrypts it where it is encrypted and its library is open. */
export function useReadFile(orgId: string) {
  const { client } = useSession();
  const vault = useVault();
  return React.useCallback(
    async (asset: Pick<PhotoAsset, "id" | "encrypted">, part: "full" | "original" | "playback" | "motion", o: { signal?: AbortSignal; type?: string; version?: string } = {}): Promise<Blob> => {
      const file = await client.photos.file(orgId, asset.id, part, { ...(o.signal ? { signal: o.signal } : {}), ...(o.version ? { version: o.version } : {}) });
      return asset.encrypted ? openFile(file, "original", vault.byId, asset.encrypted.fileId, o.type) : new Blob([file], { type: safeType(file.type) });
    },
    [client, orgId, vault],
  );
}
