"use client";

import * as React from "react";
import type { CompliancePolicy, StoragePolicy } from "@saas/contracts/placement";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { dayHere } from "./describe";
import { Notice } from "./page-parts";
import { photosErrorMessage } from "./photos";
import { hardLocks, locksWhere, ruleText, type HardLock } from "./policy";
import { usePolicyNames } from "./policy-names";
import { usePolicies, usePools } from "./storage-data";
import { wrap, type ApiResult } from "@/lib/api";
import { useSession } from "@/lib/session";

/**
 * What moving copies means where a policy locks them for good: the keeper makes
 * a new one, which is locked until the same day as the old one. For the dialogs that ask first.
 */
export function useMovedLocks(orgId: string) {
  const policies = usePolicies(orgId);
  const pools = usePools(orgId);
  return (at: { connection?: string; pool?: string }): React.ReactNode => {
    if (!policies.data || !pools.data) return <Notice tone="warning">It could not be checked whether a policy locks copies here for good. If one does, both a copy that moves and the one it leaves behind have to be paid for until the lock ends.</Notice>;
    if (!locksWhere(policies.data, pools.data, at).length) return null;
    return (
      <Notice tone="warning" title="Some of these copies are locked for good">
        A copy that moves is locked in its new place too, until the day its lock ends now. The old one cannot be deleted before that day either, so both have to be paid for until then.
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
          <span className="block">This is also for photos you have already, and for those that come to fit later: with time, or by being added to an album, marked as a favourite, or added to a library that follows the policy. Nobody is asked then. A photo that is locked already keeps the day it has. The first rule that fits a photo decides. You and PixelRoll included, nobody can end a lock, and deleting the policy does not end it. The space has to be paid for until then, for photos you delete too.</span>
        </span>
      }
      confirmLabel="Lock them"
      onConfirm={onConfirm}
    />
  );
}

type Yes = { acceptCompliance: true; acceptedPolicies: Pick<CompliancePolicy, "id" | "version">[] };

/**
 * Sends a change that may bring photos under a lock nobody can take off. The
 * server says when it does; the person is then shown those policies as they are
 * now, and their yes goes along with what they saw. If that changed meanwhile,
 * they are asked again.
 */
export function useAskedSend(orgId: string, setProblem: (p: { code: string; text: string } | null) => void) {
  const { client } = useSession();
  const [asking, setAsking] = React.useState<{ locks: HardLock[]; answer: (yes: boolean) => void } | null>(null);
  /** Null when the person said no, or the policies could not be read. `about`: which of a policy's locks this change is about. */
  const send = async <T,>(work: (yes: Yes | Record<string, never>) => Promise<ApiResult<T>>, about: (l: HardLock) => boolean = () => true): Promise<ApiResult<T> | null> => {
    let r = await work({});
    for (let n = 0; n < 5 && !r.ok && (r.error.code === "confirmation_required" || r.error.code === "conflict"); n++) {
      const said = r.error.details?.policies as CompliancePolicy[] | undefined;
      if (!Array.isArray(said)) return r;
      const now = await wrap(() => client.storagePlacement.policies(orgId));
      if (!now.ok) {
        setProblem({ code: now.error.code, text: photosErrorMessage(now.error.code, "The policies could not be read. Try again in a moment.") });
        return null;
      }
      const shown: StoragePolicy[] = now.data.filter((p) => said.some((x) => x.id === p.id));
      const locks = shown.flatMap((p) => hardLocks(p.rules)).filter(about);
      setProblem(null);
      // Gone meanwhile: there is nothing to say yes to.
      if (locks.length === 0) r = await work({});
      else if (await new Promise<boolean>((answer) => setAsking({ locks, answer }))) r = await work({ acceptCompliance: true, acceptedPolicies: shown.map(({ id, version }) => ({ id, version })) });
      else return null;
    }
    return r;
  };
  const dialog = (
    <HardLockDialog
      orgId={orgId}
      locks={asking?.locks ?? null}
      onClose={() => {
        asking?.answer(false);
        setAsking(null);
      }}
      onConfirm={() => asking?.answer(true)}
    />
  );
  return { send, dialog };
}
