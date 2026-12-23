"use client";

import * as React from "react";
import type { StoragePool } from "@saas/contracts/placement";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { dayHere } from "./describe";
import type { HardLock } from "./policy";
import { plural } from "./storage";

/** The question before photos are locked in a way nobody can take back. */
export function HardLockDialog({ locks, pools, onClose, onConfirm }: { /** Null while nothing is asked. */ locks: HardLock[] | null; pools: StoragePool[]; onClose: () => void; onConfirm: () => void | Promise<void> }) {
  return (
    <ConfirmDialog
      open={locks !== null}
      onOpenChange={(on) => !on && onClose()}
      title="Lock photos so that nobody can delete them?"
      description={
        <span className="block space-y-2">
          {(locks ?? []).map((l, x) => (
            <span key={x} className="block">
              The copies in {pools.find((p) => p.id === l.pool)?.name ?? "that pool"} are locked for {plural(l.days, "day")}. One that is locked today cannot be deleted before {dayHere(new Date(Date.now() + l.days * 86_400_000).toISOString())}.
            </span>
          ))}
          <span className="block">This is also for photos you have already. Nobody can take this back, you and PixelRoll included, and deleting the policy does not end it. The space has to be paid for until then, for photos you delete too.</span>
        </span>
      }
      confirmLabel="Lock them"
      onConfirm={onConfirm}
    />
  );
}
