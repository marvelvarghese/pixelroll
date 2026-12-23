"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Link2Off, Users } from "lucide-react";
import type { PreviewInvitationResponse } from "@saas/contracts/membership";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { wrap } from "@/lib/api";
import { keepInvitation, keptInvitation, readInvitation, type Invitation } from "@/lib/invitation-link";
import { writeLastOrgSlug } from "@/lib/last-org";
import { qk, useApiQuery } from "@/lib/query";
import { useSession } from "@/lib/session";
import { orgHomePath } from "@/lib/solo-mode";
import { Field, LoadError, Notice } from "./page-parts";
import { photosErrorMessage } from "./photos";
import { PERSON_ROLE, roleFrom } from "./roles";

/** Where an invitation's link leads. Whoever has no account makes one first, and comes back here. */
export function JoinPage() {
  const { token } = useSession();
  const [invitation, setInvitation] = React.useState<Invitation | null | undefined>(undefined);
  React.useEffect(() => {
    const read = () => {
      const given = readInvitation(window.location.hash);
      if (given) keepInvitation(given);
      // Out of the address, so that it is not in the history or in a picture of the screen.
      if (window.location.hash) window.history.replaceState(null, "", window.location.pathname);
      setInvitation(given ?? keptInvitation());
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-4 py-10">
      {invitation === undefined ? <Skeleton className="h-64" /> : invitation === null ? <NoInvitation /> : token ? <Invited invitation={invitation} /> : <SignInFirst />}
    </main>
  );
}

/** Out of here, without the invitation: signing in later does not lead back to it. It stays good until it is used or over. */
function useDrop() {
  const router = useRouter();
  return () => {
    keepInvitation(null);
    router.push("/");
  };
}
function NotNow({ disabled = false }: { disabled?: boolean }) {
  return (
    <Button type="button" variant="ghost" className="h-11 w-full" disabled={disabled} onClick={useDrop()}>
      Not now
    </Button>
  );
}

function NoInvitation() {
  const drop = useDrop();
  return (
    <>
      <h1 className="sr-only">Invitation</h1>
      <EmptyState icon={Link2Off} title="This invitation does not work" description="It may have been used, cancelled, or be more than 7 days old, or it was made for another e-mail address. Ask whoever sent it for a new one." primaryAction={{ label: "Go to PixelRoll", onClick: drop }} />
    </>
  );
}

function SignInFirst() {
  const router = useRouter();
  return (
    <Card>
      <CardContent className="space-y-4 pt-6 text-center">
        <Users className="mx-auto h-8 w-8 text-primary" aria-hidden />
        <h1 className="text-2xl font-semibold leading-tight tracking-tight sm:text-3xl">You have been invited</h1>
        <p className="text-sm text-muted-foreground">Sign in to see who is waiting for you. If you are new here, that makes your account.</p>
        <Button className="h-11 w-full" onClick={() => router.push("/login")}>
          Sign in or sign up
        </Button>
        <NotNow />
      </CardContent>
    </Card>
  );
}

function Invited({ invitation }: { invitation: Invitation }) {
  const { client, signOut } = useSession();
  const router = useRouter();
  const qc = useQueryClient();
  const me = useApiQuery(qk.profile(), () => wrap(async () => (await client.auth.getProfile()).user));
  const [found, setFound] = React.useState<PreviewInvitationResponse | "none" | { code: string; message: string } | null>(null);
  const [name, setName] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);

  const look = React.useCallback(async () => {
    setFound(null);
    const r = await wrap(() => client.memberships.previewInvitation(invitation.orgId, { token: invitation.token }));
    if (r.ok) return setFound(r.data);
    if (r.error.code !== "not_found") return setFound(r.error);
    setFound("none");
  }, [client, invitation]);
  React.useEffect(() => void look(), [look]);

  const other = () => {
    // The invitation waits; somebody else signs in.
    signOut();
    qc.clear();
    router.push("/login");
  };
  const enter = async (slug: string) => {
    keepInvitation(null);
    writeLastOrgSlug(slug);
    await qc.invalidateQueries({ queryKey: qk.orgs() });
    router.replace(orgHomePath(slug));
  };

  if (found === null || me.loading) return <Skeleton className="h-64" />;
  if (found === "none") {
    return (
      <div className="space-y-4">
        <NoInvitation />
        {me.data && (
          <p className="text-center text-sm text-muted-foreground">
            You are signed in as {me.data.email}.{" "}
            <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={other}>
              Use another account
            </button>
          </p>
        )}
      </div>
    );
  }
  if (!("organization" in found)) {
    return (
      <>
        <h1 className="sr-only">Invitation</h1>
        <LoadError what="the invitation" error={found} onRetry={() => void look()} />
      </>
    );
  }
  const { organization, role, alreadyMember } = found;
  const nameless = me.data !== null && !me.data.displayName?.trim();
  return (
    <Card>
      <CardContent className="space-y-5 pt-6">
        <div className="space-y-2 text-center">
          <Users className="mx-auto h-8 w-8 text-primary" aria-hidden />
          <h1 className="text-xl font-semibold tracking-tight [overflow-wrap:anywhere]">{alreadyMember ? `You are in ${organization.name} already` : `Join ${organization.name}`}</h1>
          {!alreadyMember && (
            <p className="text-sm text-muted-foreground">
              As {PERSON_ROLE[roleFrom(role)].label.toLowerCase()}. {PERSON_ROLE[roleFrom(role)].help}
            </p>
          )}
        </div>
        {alreadyMember ? (
          <Button className="h-11 w-full" onClick={() => void enter(organization.slug)}>
            Go to {organization.name}
          </Button>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void (async () => {
                setBusy(true);
                setProblem(null);
                if (nameless && name.trim()) await wrap(() => client.auth.updateProfile({ displayName: name.trim() }));
                const r = await wrap(() => client.memberships.acceptInvitation(invitation.orgId, { token: invitation.token }));
                if (r.ok || r.error.code === "conflict") {
                  void qc.invalidateQueries({ queryKey: qk.profile() });
                  return enter(organization.slug);
                }
                setBusy(false);
                if (r.error.code === "not_found") return setFound("none");
                setProblem(photosErrorMessage(r.error.code === "internal_error" ? "" : r.error.code, "That did not work. Try again in a moment."));
              })();
            }}
          >
            <ul className="space-y-2 rounded-md bg-muted/50 px-4 py-3 text-sm">
              <li>You get a place for your own photos there, on that workspace&apos;s storage.</li>
              <li>Joining shows nobody your photos, and shows you nobody else&apos;s. That takes sharing.</li>
              <li>Your own workspace stays as it is.</li>
            </ul>
            {nameless && (
              <Field id="join-name" label="Your name" hint="So that the others know who you are. They do not see your e-mail address.">
                {(p) => <Input {...p} value={name} maxLength={100} autoComplete="name" onChange={(e) => setName(e.target.value)} />}
              </Field>
            )}
            {problem && <Notice tone="error">{problem}</Notice>}
            <Button type="submit" className="h-11 w-full" loading={busy} disabled={nameless && !name.trim()}>
              Join
            </Button>
            <NotNow disabled={busy} />
          </form>
        )}
        <p className="text-center text-xs text-muted-foreground">
          Signed in as {me.data?.email ?? "…"}.{" "}
          <button type="button" className="min-h-6 underline underline-offset-2 hover:text-foreground" onClick={other}>
            Use another account
          </button>
        </p>
      </CardContent>
    </Card>
  );
}
