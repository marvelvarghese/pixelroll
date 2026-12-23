"use client";

import * as React from "react";
import type { LibraryKey, SealedMetadata } from "@saas/sdk";
import { openMetadata } from "@saas/sdk";
import type { PhotoAsset, PhotosLibrary } from "@saas/contracts/photos";
import { useSession } from "@/lib/session";
import { gateOf, isBare, knownKey, readMarks, rememberKey, type Gate } from "./encryption";
import { forgetPictures } from "./picture-memory";

export interface Vault {
  /** The key of a library that is open here. */
  of: (libraryId: string) => LibraryKey | null;
  /** The same, by what an encrypted file says of itself. */
  byId: (keyId: string) => LibraryKey | null;
  open: (libraryId: string, key: LibraryKey) => void;
  /** Forgets a library's key, and the pictures that were opened with it. */
  lock: (libraryId: string) => void;
  /** Its owner takes the server's word that it is not encrypted any more. */
  acceptPlain: (libraryId: string) => void;
  /** Changes with each of these. */
  round: number;
}
const none: Vault = { of: () => null, byId: () => null, open: () => undefined, lock: () => undefined, acceptPlain: () => undefined, round: 0 };
const Ctx = React.createContext<Vault>(none);

/** The keys of the libraries that are open, for as long as this person is signed in and the page is not closed. */
export function VaultProvider({ children }: { children: React.ReactNode }) {
  const { token } = useSession();
  const keys = React.useRef(new Map<string, LibraryKey>());
  const whose = React.useRef(token);
  // Before anything is drawn for somebody else.
  if (whose.current !== token) {
    whose.current = token;
    keys.current = new Map();
  }
  const [round, setRound] = React.useState(0);
  const value = React.useMemo<Vault>(() => {
    const next = () => setRound((n) => n + 1);
    return {
      round,
      of: (id) => keys.current.get(id) ?? null,
      byId: (keyId) => [...keys.current.values()].find((k) => k.keyId === keyId) ?? null,
      open: (id, key) => {
        keys.current.set(id, key);
        rememberKey(id, key.keyId);
        next();
      },
      lock: (id) => {
        keys.current.delete(id);
        forgetPictures();
        next();
      },
      acceptPlain: (id) => {
        keys.current.delete(id);
        rememberKey(id, null);
        next();
      },
    };
  }, [round]);
  React.useEffect(readMarks, []);
  // Signed out, or gone from these pages: neither the keys nor what was opened with them stay.
  React.useEffect(
    () => () => {
      keys.current = new Map();
      forgetPictures();
    },
    [token],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
export const useVault = (): Vault => React.useContext(Ctx);

/** Whether photos can go into a library and be seen in it, here and now. Seeing it encrypted once is remembered. */
export function useGate(library: PhotosLibrary | undefined): Gate {
  const vault = useVault();
  const [known, setKnown] = React.useState<string | null>(null);
  const [id, keyId] = [library?.id, library?.encryption?.keyId];
  React.useEffect(() => {
    if (!id) return;
    if (keyId && !knownKey(id)) rememberKey(id, keyId);
    setKnown(knownKey(id));
  }, [id, keyId, vault.round]);
  return library ? gateOf(library, known, vault.of(library.id)) : { at: "plain" };
}

/** The same for any library, at the moment a person does something with it. */
export function useGateNow(): (library: PhotosLibrary) => Gate {
  const vault = useVault();
  return (library) => {
    if (library.encryption && !knownKey(library.id)) rememberKey(library.id, library.encryption.keyId);
    return gateOf(library, knownKey(library.id), vault.of(library.id));
  };
}

/** The one library whose photos are being looked at, if it is one. */
export const LookingAt = React.createContext<string | null>(null);
/** Not encrypted, where the library is. */
export function useBare(asset: PhotoAsset | undefined): boolean {
  const at = React.useContext(LookingAt);
  return asset !== undefined && isBare(asset, at);
}

/** What an encrypted photo's name, type and camera are. Null: it is not encrypted, or not open. */
export function useSealed(asset: PhotoAsset | undefined): SealedMetadata | null {
  const vault = useVault();
  const [said, setSaid] = React.useState<{ id: string; data: SealedMetadata } | null>(null);
  const e = asset?.encrypted;
  const key = e ? vault.byId(e.keyId) : null;
  React.useEffect(() => {
    if (!asset || !e?.metadata || !key) return setSaid(null);
    let on = true;
    openMetadata(key, e.fileId, e.metadata).then(
      (data) => on && setSaid({ id: asset.id, data }),
      () => on && setSaid(null),
    );
    return () => void (on = false);
  }, [asset?.id, e?.metadata, e?.fileId, key]);
  return said && said.id === asset?.id ? said.data : null;
}
