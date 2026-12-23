"use client";

import * as React from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { dayHere } from "./describe";
import { ruleText, type HardLock } from "./policy";
import { usePolicyNames } from "./policy-names";

/** The question before photos are locked in a way nobody can take back. */
export function HardLockDialog({ orgId, locks, onClose, onConfirm }: { orgId: string; /** Null while nothing is asked. */ locks: HardLock[] | null; onClose: () => void; onConfirm: () => void | Promise<void> }) {
  const names = usePolicyNames(orgId);
  return (
    <ConfirmDialog
      open={locks !== null}
      onOpenChange={(on) => !on && onClose()}
      title="Lock photos so that nobody can delete them?"
      description={
        <span className="block space-y-2">
          {(locks ?? []).map((l, x) => (
            <span key={x} className="block">
              {ruleText(l, names)} One that is locked today cannot be deleted before {dayHere(new Date(Date.now() + l.lock.days * 86_400_000).toISOString())}.
            </span>
          ))}
          <span className="block">This is also for photos you have already, and for those that come to fit later: added to an album or a library that follows this, or marked as a favourite. Nobody is asked then. The first rule that fits a photo decides. You and PixelRoll included, nobody can end a lock, and deleting the policy does not end it. The space has to be paid for until then, for photos you delete too.</span>
        </span>
      }
      confirmLabel="Lock them"
      onConfirm={onConfirm}
    />
  );
}
