"use client";

import * as React from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { dayHere } from "./describe";
import { Notice } from "./page-parts";
import { locksWhere, ruleText, type HardLock } from "./policy";
import { usePolicyNames } from "./policy-names";
import { plural } from "./storage";
import { usePolicies, usePools } from "./storage-data";

/**
 * What moving copies means where a policy locks them for good: the keeper makes
 * a new one, and the lock starts again on it. For the dialogs that ask first.
 */
export function useMovedLocks(orgId: string) {
  const policies = usePolicies(orgId);
  const pools = usePools(orgId);
  return (at: { connection?: string; pool?: string }): React.ReactNode => {
    if (!policies.data || !pools.data) return <Notice tone="warning">It could not be checked whether a policy locks copies here for good. If one does, a copy that moves is locked again in its new place, for the whole time.</Notice>;
    const days = locksWhere(policies.data, pools.data, at).map((r) => r.lock.days);
    if (!days.length) return null;
    return (
      <Notice tone="warning" title="Some of these copies are locked for good">
        A copy that moves is locked again in its new place, for up to {plural(Math.max(...days), "day")} from then, and nobody can take that back. One whose lock is not over cannot be deleted here either, so both have to be paid for until it is.
      </Notice>
    );
  };
}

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
          <span className="block">This is also for photos you have already, and for those that come to fit later: with time, or by being added to an album, marked as a favourite, or added to a library that follows the policy. Nobody is asked then. The first rule that fits a photo decides. You and PixelRoll included, nobody can end a lock, and deleting the policy does not end it. The space has to be paid for until then, for photos you delete too.</span>
        </span>
      }
      confirmLabel="Lock them"
      onConfirm={onConfirm}
    />
  );
}
