"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Sidebar } from "@/components/shell/sidebar";
import { Topbar } from "@/components/shell/topbar";
import { SearchField } from "@/components/shell/search-field";
import { BottomTabs } from "@/components/shell/bottom-tabs";
import { LastOrgRecorder } from "@/components/shell/last-org-recorder";
import { SourceFooter } from "@/components/shell/source-footer";
import { Skeleton } from "@/components/ui/skeleton";
import { useRequireAuth } from "@/lib/use-async";
import { useSession } from "@/lib/session";
import { useApiQuery, qk } from "@/lib/query";
import { wrap } from "@/lib/api";
import { cn } from "@/lib/cn";
import { SOLO_MODE } from "@/lib/solo-mode";
import { UploadsProvider } from "@/components/photos/uploads";
import { VaultProvider } from "@/components/photos/vault";

/**
 * App shell. The frame (sidebar + topbar rails) paints immediately so there's
 * no full-screen blank flash; the data-dependent shell content and page
 * children mount only once the session token has hydrated (`ready`), which
 * avoids firing requests with no token. `useRequireAuth` still redirects to
 * /login when there is genuinely no token (Task 0130 / PERF1).
 *
 * On a phone the menu is the tab bar at the bottom, so the main column reserves
 * space for it and the home-indicator inset; the settings are behind the person
 * in the top bar.
 */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  const ready = useRequireAuth();
  return (
    <div className="flex min-h-screen bg-background">
      {ready ? (
        <Sidebar />
      ) : (
        <aside
          className="sticky top-0 hidden h-dvh w-20 shrink-0 self-start md:flex"
          aria-hidden
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        {ready ? (
          <Topbar />
        ) : (
          <header
            className={cn("sticky top-0 z-30 h-14 border-b bg-background pt-safe", SOLO_MODE && "md:hidden")}
            aria-hidden
          />
        )}
        {ready ? <SearchField /> : <div className="hidden h-14 md:block" aria-hidden />}
        <main className="w-full max-w-[100rem] flex-1 px-4 pb-10 pt-5 md:pl-3 md:pr-8 md:pt-6">
          {ready ? <VaultProvider><UploadsProvider>{children}</UploadsProvider></VaultProvider> : <ShellSkeleton />}
        </main>
        {/* Reserves the bottom tab bar's space on mobile, as <main> did. */}
        <SourceFooter className="w-full max-w-[100rem] px-4 pb-[calc(env(safe-area-inset-bottom)+5.5rem)] md:pl-3 md:pr-8 md:pb-6" />
        {ready && (
          <React.Suspense>
            <BottomTabs />
          </React.Suspense>
        )}
      </div>
      {ready && <LastOrgRecorder />}
      {ready && <OnboardingGate />}
    </div>
  );
}

/**
 * Invisible guard: the console has no working view without an organization, so
 * an authenticated user with zero orgs is sent to the mandatory `/onboarding`
 * flow (create the parent org + pick a plan) from anywhere in the shell. Backed
 * by the shared `orgs` query the shell already fetches, so this adds no extra
 * request; on fetch errors it stays put rather than guessing.
 */
function OnboardingGate() {
  const router = useRouter();
  const { client } = useSession();
  const orgs = useApiQuery(qk.orgs(), () =>
    wrap(async () => (await client.organizations.list()).organizations),
  );
  React.useEffect(() => {
    if (orgs.data && orgs.data.length === 0) router.replace("/onboarding");
  }, [orgs.data, router]);
  return null;
}

function ShellSkeleton() {
  return (
    <div className="space-y-6" aria-hidden>
      <div className="space-y-2">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      <div className="space-y-3">
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-24 w-full rounded-xl" />
      </div>
    </div>
  );
}
