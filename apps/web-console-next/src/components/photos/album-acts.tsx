"use client";

import * as React from "react";
import type { PhotoAsset } from "@saas/contracts/photos";
import type { PhotoAct } from "./photo-rules";

/** Adding photos to albums, and sharing them. */
export function useAlbumActs(_orgId: string, _slug: string): { act: (what: PhotoAct, photos: PhotoAsset[], done: () => void) => boolean; dialogs: React.ReactNode } {
  return { act: () => false, dialogs: null };
}
