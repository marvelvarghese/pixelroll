"use client";

import * as React from "react";
import type { PhotosLibrary } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PassphraseDialog, UnlockDialog, UnlockNotice } from "./unlock";
import { useGate, useVault } from "./vault";

/** An encrypted library on its own page: open or locked, its passphrase, and what PixelRoll knows of it all the same. */
export function EncryptionCard({ orgId, library }: { orgId: string; library: PhotosLibrary }) {
  const gate = useGate(library);
  const vault = useVault();
  const [asking, setAsking] = React.useState<"open" | "passphrase" | null>(null);
  if (gate.at === "plain") return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Encryption</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {gate.at === "withdrawn" || gate.at === "changed" ? (
          <UnlockNotice orgId={orgId} libraryId={library.id} />
        ) : (
          <>
            <p className="font-medium">{gate.at === "open" ? "Open in this tab" : "Locked in this tab"}</p>
            <div className="flex flex-wrap gap-2">
              {gate.at === "open" ? (
                <>
                  <Button variant="outline" onClick={() => vault.lock(library.id)}>
                    Lock it
                  </Button>
                  {library.role === "owner" && (
                    <Button variant="outline" onClick={() => setAsking("passphrase")}>
                      Change the passphrase
                    </Button>
                  )}
                </>
              ) : (
                <Button onClick={() => setAsking("open")}>Open it</Button>
              )}
            </div>
          </>
        )}
        <WhatIsKnown intro="Photos are encrypted in your browser before they leave it. PixelRoll and the services they are stored on cannot see them." />
      </CardContent>
      {asking === "open" && <UnlockDialog orgId={orgId} library={library} onClose={() => setAsking(null)} />}
      {asking === "passphrase" && gate.at === "open" && <PassphraseDialog orgId={orgId} library={library} libraryKey={gate.key} onClose={() => setAsking(null)} />}
    </Card>
  );
}

export function WhatIsKnown({ intro }: { intro?: string }) {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium">What PixelRoll still knows, and what does not work</summary>
      <div className="mt-2 space-y-2 text-muted-foreground">
        {intro && <p>{intro}</p>}
        <p>PixelRoll knows the library’s name, who is in it, and that there is a photo: who added it, when it was taken, whether it is a video and how long, its size in bytes and in pixels, and whether the same file was added twice. It also knows what you do with it here: albums, tags, favourites, and any title, description, date or place you type in yourself.</p>
        <p>It does not know the picture, its name, its camera or its place. So search by those, the map, memories of a place and AI do not work for these photos. Nor do shared links and the Immich app, as whoever opens those has no key.</p>
        <p>Files can be up to 95 MB. For videos, RAW files and HEIC photos most browsers cannot make a small picture, so these show as an icon.</p>
        <p>Whoever you let into the library needs the passphrase from you. Taking them out again does not take back what they know.</p>
      </div>
    </details>
  );
}
