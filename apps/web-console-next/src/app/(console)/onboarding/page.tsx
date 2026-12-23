"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { CreateOrgFlow } from "@/components/orgs/create-org-flow";
import { pickAccountBillingOrg } from "@/components/billing/account-org";
import { useSession } from "@/lib/session";
import { useRequireAuth } from "@/lib/use-async";
import { useApiQuery, qk } from "@/lib/query";
import { wrap, type ApiErrorBody } from "@/lib/api";
import { defaultOrgDestination, readLastOrgSlug } from "@/lib/last-org";
import { appConfig } from "@/lib/app-config";
import { usePageTitle } from "@/lib/page-title";
import { ArriveFrame } from "@/components/account/arrive-frame";
import { Wordmark } from "@/components/brand";
import { Notice } from "@/components/photos/page-parts";
import { SOLO_MODE } from "@/lib/solo-mode";
import { personalWorkspaceName, personalWorkspaceSlug } from "@/lib/personal-workspace";

/**
 * Mandatory first-run onboarding (Supabase/Vercel-style): a focused, full-screen
 * surface — no app shell — where a freshly signed-up user names their parent
 * organization and picks a billing plan before anything else. The console has
 * no org-less working view, so this page is the only destination for an
 * authenticated user with zero organizations (the app shell's `OnboardingGate`
 * funnels here); once an org exists this page forwards to it instead.
 *
 * Under the Solo profile the user IS the tenant, so there is nothing to ask:
 * the page provisions the one personal workspace itself and forwards. That path
 * only runs when the identity-worker's login-time `ensurePersonalOrg` didn't
 * land (it is best-effort by design), which is precisely the case this page has
 * always been documented to catch.
 */
export default function OnboardingPage() {
  const ready = useRequireAuth();
  const router = useRouter();
  const { client, signOut } = useSession();
  const orgs = useApiQuery(
    qk.orgs(),
    () => wrap(async () => (await client.organizations.list()).organizations),
    { enabled: ready },
  );

  // Already onboarded — forward to the remembered org if it's still accessible,
  // else the account's billing-parent org. Covers deep links to /onboarding and
  // the post-create transition before the router leaves this page.
  React.useEffect(() => {
    if (!orgs.data || orgs.data.length === 0) return;
    const last = readLastOrgSlug();
    const slug = orgs.data.some((o) => o.slug === last)
      ? last
      : pickAccountBillingOrg(orgs.data)!.slug;
    router.replace(defaultOrgDestination(slug));
  }, [orgs.data, router]);

  const selfHeal = useSoloSelfHeal(SOLO_MODE && orgs.data?.length === 0);

  usePageTitle("Setting up");
  const signOutButton = (
    <Button
      variant="ghost"
      size="sm"
      onClick={() => {
        signOut();
        router.replace("/login");
      }}
    >
      <LogOut aria-hidden />
      Sign out
    </Button>
  );

  if (!SOLO_MODE && ready && orgs.data?.length === 0) {
    return (
      <div className="min-h-dvh">
        <header className="mx-auto flex h-16 w-full max-w-5xl items-center justify-between px-4 md:px-8">
          <Wordmark name={appConfig().productName} />
          {signOutButton}
        </header>
        <main className="mx-auto w-full max-w-5xl px-4 pb-16 pt-8 md:px-8">
          <CreateOrgFlow mode="parent" billingParent={null} variant="onboarding" />
        </main>
      </div>
    );
  }
  const failed = orgs.error ?? selfHeal.error;
  return (
    <ArriveFrame aside={signOutButton}>
      <h1 className="text-3xl font-semibold leading-tight tracking-tight">{failed ? "We could not finish setting up" : "Getting your place ready"}</h1>
      {failed ? (
        <div className="mt-6">
          <Notice
            tone="error"
            action={
              <Button variant="outline" size="sm" onClick={() => (orgs.error ? orgs.reload() : selfHeal.again())}>
                Try again
              </Button>
            }
          >
            {failed.message}
          </Notice>
        </div>
      ) : (
        <div role="status" className="mt-4 space-y-5">
          <p className="text-muted-foreground">This takes a moment. Your home page comes next.</p>
          <Skeleton className="h-2 w-full rounded-full" />
        </div>
      )}
    </ArriveFrame>
  );
}

/**
 * Solo profile: create the account's one personal workspace, once, and refresh
 * the org list so the forward effect above takes over. A 409 means a concurrent
 * login (or a retried identity-side provision) already created it — the
 * deterministic slug guarantees it is the SAME workspace, so that is success.
 *
 * Inert (and zero requests) off the profile, or once an org exists.
 */
function useSoloSelfHeal(active: boolean): { error: ApiErrorBody | null; again: () => void } {
  const { client } = useSession();
  const qc = useQueryClient();
  const [error, setError] = React.useState<ApiErrorBody | null>(null);
  const [round, setRound] = React.useState(0);
  // One attempt per mount, and one for each time somebody asks: the org-list refetch below is what ends this state,
  // so a retry loop would only stack duplicate creates behind the same slug.
  const attempted = React.useRef(false);

  React.useEffect(() => {
    if (!active || attempted.current) return;
    attempted.current = true;

    void (async () => {
      const me = await wrap(async () => (await client.auth.getProfile()).user);
      if (!me.ok) {
        setError(me.error);
        return;
      }
      const created = await wrap(() =>
        client.organizations.create({
          name: personalWorkspaceName(me.data),
          slug: personalWorkspaceSlug(me.data.id),
        }),
      );
      if (!created.ok && created.error.code !== "conflict") {
        setError(created.error);
        return;
      }
      void qc.invalidateQueries({ queryKey: qk.orgs() });
    })();
  }, [active, client, qc, round]);

  return {
    error,
    again: () => {
      attempted.current = false;
      setError(null);
      setRound((n) => n + 1);
    },
  };
}
