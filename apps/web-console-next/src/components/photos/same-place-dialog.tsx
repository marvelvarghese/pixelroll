"use client";

import * as React from "react";
import type { StorageConnection } from "@saas/contracts/photos";
import type { CreateConnectionInput } from "@saas/sdk";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useSession } from "@/lib/session";
import type { useStorageAction } from "./storage-data";

/**
 * Adds a connection. Where one like it does not answer, only the person can say
 * whether this is another place: two names for one bucket would count as two
 * copies. So it is asked, and never assumed.
 */
export function useAddConnection(orgId: string, { run }: Pick<ReturnType<typeof useStorageAction>, "run">, done: (c: StorageConnection) => void) {
  const { client } = useSession();
  const [unsure, setUnsure] = React.useState<{ input: CreateConnectionInput; name: string } | null>(null);
  const add = async (input: CreateConnectionInput) => {
    const r = await run(() => client.photos.addConnection(orgId, input), (c) => `${c.label} is connected.`);
    if (r.ok) return done(r.data);
    if (r.error.code === "place_unknown") setUnsure({ input, name: silentOne(r.error.message) });
  };
  return {
    add,
    dialog: <AnotherPlace name={unsure?.name ?? null} onClose={() => setUnsure(null)} onConfirm={() => add({ ...unsure!.input, separate: true })} />,
  };
}

/** The connection that did not answer, out of the API's words. */
export const silentOne = (message: string): string => /^"(.*?)" does not/.exec(message)?.[1] ?? "Another connection";

/** The question itself; open while there is a `name`. */
export function AnotherPlace({ name, onClose, onConfirm }: { name: string | null; onClose: () => void; onConfirm: () => Promise<void> }) {
  return (
    <ConfirmDialog
      open={name !== null}
      onOpenChange={(on) => !on && onClose()}
      title="Is this another place?"
      description={`${name ?? ""} does not answer right now, so PixelRoll cannot tell whether this is the same storage. If it is, a copy here would not be a second one, and you could lose both at once.`}
      cancelLabel="Not sure"
      confirmLabel="It is another place"
      destructive={false}
      onConfirm={onConfirm}
    />
  );
}
