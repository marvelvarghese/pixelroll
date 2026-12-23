"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Mail, UserPlus } from "lucide-react";
import type { MemberSharing, PublicInvitation, PublicMember, PublicOrganization } from "@saas/contracts/membership";
import { dayOf } from "@/components/photos/describe";
import { ChoiceCards, Field, LoadError, Notice, PageHeader } from "@/components/photos/page-parts";
import { usePeople } from "@/components/photos/people";
import { photosErrorMessage } from "@/components/photos/photos";
import { PhotosPage } from "@/components/photos/photos-page";
import { givable, mayManage, PERSON_ROLE, roleFrom, roleOf, STORED, type PersonRole } from "@/components/photos/roles";
import { plural } from "@/components/photos/storage";
import { useTenant } from "@/components/photos/storage-data";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { CopyButton } from "@/components/ui/copy-button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { wrap } from "@/lib/api";
import { invitationAddress } from "@/lib/invitation-link";
import { clearLastOrgSlug } from "@/lib/last-org";
import { qk, useApiQuery } from "@/lib/query";
import { useSession } from "@/lib/session";

export default function Page() {
  return <PhotosPage bare>{(org, slug) => <PeoplePage org={org} slug={slug} />}</PhotosPage>;
}

function PeoplePage({ org, slug }: { org: PublicOrganization; slug: string }) {
  const mine = roleFrom(org.role);
  const [inviting, setInviting] = React.useState(false);
  const manages = mine !== "member";
  return (
    <div className="space-y-6">
      <PageHeader title="People" description="Everyone in this workspace keeps their own photos. Nobody sees another person's until they share them.">
        {manages && (
          <Button onClick={() => setInviting(true)}>
            <UserPlus aria-hidden /> Invite
          </Button>
        )}
      </PageHeader>
      <Members org={org} mine={mine} />
      {manages && <Invitations orgId={org.id} />}
      {inviting && <InviteDialog org={org} slug={slug} mine={mine} onClose={() => setInviting(false)} />}
    </div>
  );
}

function Members({ org, mine }: { org: PublicOrganization; mine: PersonRole }) {
  const { client } = useSession();
  const { toast } = useToast();
  const router = useRouter();
  const qc = useQueryClient();
  const people = usePeople(org.id);
  const members = useApiQuery(qk.members(org.id), () => wrap(async () => (await client.memberships.listMembers(org.id)).members), { staleTime: 5 * 60_000 });
  const [busy, setBusy] = React.useState(false);
  const [asking, setAsking] = React.useState<PublicMember | null>(null);
  const [crowning, setCrowning] = React.useState<PublicMember | null>(null);
  const [less, setLess] = React.useState<{ m: PublicMember; role: PersonRole } | null>(null);
  const own = useTenant(org.id).data?.libraries.find((l) => l.role === "owner");
  const self = asking?.subjectId === people.me?.id;
  const sharing = useApiQuery(["member-sharing", org.id, asking?.id ?? null], () => wrap(() => client.memberships.memberSharing(org.id, asking!.id)), { enabled: asking !== null, staleTime: 0 });
  const everyone = members.data?.filter((m) => m.subjectType === "user");
  const owners = everyone?.filter((m) => roleOf(m) === "owner").length ?? 0;

  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    const r = await wrap(work);
    setBusy(false);
    if (r.ok) toast({ kind: "success", title: done });
    else toast({ kind: "error", title: "That did not work", description: r.error.code === "precondition_failed" ? "A workspace needs an owner. Make somebody else owner first." : r.error.code === "forbidden" ? "You may not do that." : photosErrorMessage(r.error.code, "Try again in a moment.") });
    members.reload();
    return r.ok;
  };

  const setRole = (m: PublicMember, role: PersonRole) => run(() => client.memberships.updateMemberRole(org.id, m.id, { role: STORED[role] }), "Saved").then(() => (m.subjectId === people.me?.id ? qc.invalidateQueries({ queryKey: qk.orgs() }) : undefined));

  return (
    <Card>
      <CardContent className="pt-2">
        {members.error && <LoadError what="the people here" error={members.error} onRetry={members.reload} stale={members.data !== null} />}
        {!everyone && members.loading && <Skeleton role="status" aria-label="Loading" className="my-4 h-12" />}
        {everyone && (
          <ul aria-label="People in this workspace" className="divide-y">
            {everyone.map((m) => {
              const role = roleOf(m);
              const name = people.name(m.subjectId);
              const me = m.subjectId === people.me?.id;
              // A change of role that broke off half way.
              const noRole = m.roles.length === 0;
              const only = role === "owner" && owners === 1;
              return (
                <li key={m.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 text-sm">
                  <span aria-hidden className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary/10 text-sm font-semibold text-primary">
                    {(me ? (people.me?.name ?? "") : name).slice(0, 1).toUpperCase()}
                  </span>
                  <div className="min-w-0 flex-1 basis-40">
                    <p className="font-medium [overflow-wrap:anywhere]">{me ? `${people.me?.name} (you)` : name}</p>
                    {noRole ? <p className="text-xs font-medium text-warning-text">Has no role, so cannot see anything here. {mine === "member" ? "Ask an owner or admin." : "Choose one."}</p> : <p className="text-xs text-muted-foreground">Since {dayOf(m.joinedAt)}</p>}
                  </div>
                  <div className="flex items-center gap-2">
                    {mayManage(mine, role) && !only ? (
                      <Select value={noRole ? "" : role} disabled={busy} onValueChange={(v) => (v === "owner" ? setCrowning(m) : me ? setLess({ m, role: v as PersonRole }) : void setRole(m, v as PersonRole))}>
                        <SelectTrigger className="w-32" aria-label={`Role of ${me ? "you" : name}`}>
                          <SelectValue placeholder="Choose" />
                        </SelectTrigger>
                        <SelectContent>
                          {givable(mine).map((r) => (
                            <SelectItem key={r} value={r}>
                              {PERSON_ROLE[r].label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <span className="text-muted-foreground">{noRole ? "No role" : PERSON_ROLE[role].label}</span>
                    )}
                    {(me ? !only : mayManage(mine, role)) && (
                      <Button variant="ghost" size="sm" disabled={busy} onClick={() => setAsking(m)}>
                        {me ? "Leave" : "Remove"}
                        {!me && <span className="sr-only"> {name}</span>}
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(on) => !on && setAsking(null)}
        title={self ? `Leave ${org.name}?` : `Remove ${asking ? people.name(asking.subjectId) : ""}?`}
        description={<Leaving self={self} downloads={own ? `/orgs/${org.slug}/libraries/${own.id}#download` : null} sharing={sharing.data} failed={sharing.error !== null} nameOf={people.name} />}
        confirmLabel={self ? "Leave workspace" : "Remove"}
        onConfirm={async () => {
          const ok = await run(() => client.memberships.removeMember(org.id, asking!.id), self ? `You left ${org.name}` : "Removed");
          if (!ok || !self) return;
          clearLastOrgSlug();
          await qc.invalidateQueries({ queryKey: qk.orgs() });
          router.replace("/onboarding");
        }}
      />
      <ConfirmDialog
        open={less !== null}
        onOpenChange={(on) => !on && setLess(null)}
        title={`Become ${less ? PERSON_ROLE[less.role].label.toLowerCase() : ""}?`}
        description="You can do less here from now on, and cannot change it back yourself. Somebody above you has to."
        confirmLabel="Change my role"
        onConfirm={async () => void (await setRole(less!.m, less!.role))}
      />
      <ConfirmDialog
        open={crowning !== null}
        onOpenChange={(on) => !on && setCrowning(null)}
        title={`Make ${crowning ? people.name(crowning.subjectId) : ""} an owner?`}
        description="An owner decides everything here: the storage, the plan, and who is in the workspace. They can also remove you."
        confirmLabel="Make owner"
        onConfirm={async () => {
          await setRole(crowning!, "owner");
        }}
      />
    </Card>
  );
}

/** What a person's going means, and what it ends. */
function Leaving({ self, downloads, sharing, failed, nameOf }: { self: boolean; /** Where somebody downloads their own library. */ downloads: string | null; sharing: MemberSharing | null; failed: boolean; nameOf: (id: string) => string }) {
  const [they, their] = self ? ["You", "your"] : ["They", "their"];
  const ends = sharing && [sharing.links ? plural(sharing.links, "link") : null, sharing.ownAlbums ? plural(sharing.ownAlbums, "shared album") : null, sharing.partners ? plural(sharing.partners, "partner") : null].filter(Boolean);
  return (
    <span className="block space-y-2">
      <span className="block">
        {they} lose access at once, to {their} own photos here too.{self ? (
          downloads && (
            <>
              {" "}
              <Link className="font-medium text-foreground underline underline-offset-4" href={downloads}>
                Download your library first
              </Link>
              : it cannot be done afterwards.
            </>
          )
        ) : (
          " They cannot download anything afterwards, so let them do that first if they want to keep their photos."
        )}
      </span>
      <span className="block">
        No photo is deleted: {self ? "yours" : "theirs"} stay on this workspace&apos;s storage, and nobody else can open them unless they are shared in a library or an album of somebody else&apos;s.
      </span>
      {ends && ends.length > 0 && <span className="block">Sharing ends: {ends.join(", ")}.</span>}
      {sharing?.libraries.map((l) => (
        <span key={l.id} className="block">
          {they} share the library {l.name} with {l.people.map((p) => nameOf(p).replace(/^You$/, "you")).join(", ")}. That stays shared.{self && " To end it, take them out of the library first."}
        </span>
      ))}
      {failed && <span className="block">What {they.toLowerCase()} share could not be looked up; links, partners and shared albums end.</span>}
      <span className="block">{self ? "To come back you need a new invitation." : "You can invite them again. They then start without what was shared before."}</span>
    </span>
  );
}

const useInvitations = (orgId: string) => {
  const { client } = useSession();
  return useApiQuery(qk.invitations(orgId), () => wrap(async () => (await client.memberships.listInvitations(orgId)).invitations));
};

function Invitations({ orgId }: { orgId: string }) {
  const { client } = useSession();
  const { toast } = useToast();
  const people = usePeople(orgId);
  const all = useInvitations(orgId);
  const [asking, setAsking] = React.useState<PublicInvitation | null>(null);
  const open = all.data?.filter((i) => i.status === "pending");
  return (
    <Card>
      <CardHeader>
        <CardTitle>Open invitations</CardTitle>
        <CardDescription>Each lets in one person, once. Until it is used or over it takes up a place.</CardDescription>
      </CardHeader>
      <CardContent className="text-sm">
        {all.error && <LoadError what="invitations" error={all.error} onRetry={all.reload} stale={all.data !== null} />}
        {all.loading && <Skeleton role="status" aria-label="Loading" className="h-12" />}
        {open?.length === 0 && <p className="text-muted-foreground">None.</p>}
        {open && open.length > 0 && (
          <ul className="divide-y">
            {open.map((i) => {
              const who = i.email || "Whoever has the link";
              return (
                <li key={i.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                  <Mail className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="font-medium [overflow-wrap:anywhere]">{who}</p>
                    <p className="text-xs text-muted-foreground">
                      As {PERSON_ROLE[roleFrom(i.role)].label.toLowerCase()}, until {dayOf(i.expiresAt)}. Made by {people.name(i.invitedBy).replace(/^You$/, "you")}.
                    </p>
                  </div>
                  <Button variant="ghost" size="sm" onClick={() => setAsking(i)}>
                    Cancel<span className="sr-only"> the invitation for {who}</span>
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(on) => !on && setAsking(null)}
        title="Cancel this invitation?"
        description="Its link stops working at once. You can make another."
        cancelLabel="Keep it"
        confirmLabel="Cancel invitation"
        onConfirm={async () => {
          const r = await wrap(() => client.memberships.revokeInvitation(orgId, asking!.id));
          if (r.ok) toast({ kind: "success", title: "Invitation cancelled" });
          // Used or over in the meantime: the list shows it.
          else if (r.error.code !== "not_found") toast({ kind: "error", title: "That did not work", description: photosErrorMessage(r.error.code, "Try again in a moment.") });
          all.reload();
        }}
      />
    </Card>
  );
}

function InviteDialog({ org, slug, mine, onClose }: { org: PublicOrganization; slug: string; mine: PersonRole; onClose: () => void }) {
  const { client } = useSession();
  const all = useInvitations(org.id);
  const [role, setRole] = React.useState<PersonRole>("member");
  const [email, setEmail] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [wrong, setWrong] = React.useState<string>();
  const [problem, setProblem] = React.useState<{ full: boolean; text: string } | null>(null);
  const [address, setAddress] = React.useState<string | null>(null);
  const box = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => box.current?.select(), [address]);

  const make = async (e: React.FormEvent) => {
    e.preventDefault();
    const to = email.trim();
    if (to && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return setWrong("Enter an e-mail address, or leave it empty.");
    setWrong(undefined);
    setProblem(null);
    setBusy(true);
    const r = await wrap(() => client.memberships.createInvitation(org.id, { role: STORED[role], ...(to ? { email: to } : {}) }));
    setBusy(false);
    if (!r.ok) return setProblem(r.error.code === "precondition_failed" ? { full: true, text: "Your plan has no room for another person. It counts everyone here and every open invitation." } : { full: false, text: r.error.code === "forbidden" || r.error.code === "not_found" ? "You may not invite people here." : photosErrorMessage(r.error.code, "Could not make the invitation.") });
    const token = r.data.token ?? r.data.delivery?.token;
    if (!token) return setProblem({ full: false, text: "The invitation was made, but this server does not give out its link." });
    setAddress(invitationAddress(window.location.origin, { orgId: org.id, token }));
    all.reload();
  };

  return (
    <Dialog open onOpenChange={(on) => !on && !busy && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{address ? "Send them this link" : `Invite somebody to ${org.name}`}</DialogTitle>
          <DialogDescription>{address ? "It lets in one person and works for 7 days. PixelRoll does not send it for you." : "You get a link to send them yourself."}</DialogDescription>
        </DialogHeader>
        {address ? (
          <div className="space-y-4">
            <Field id="invite-link" label="The link" hint="Copy it now. PixelRoll does not keep it, so it cannot be shown again.">
              {(p) => (
                <div className="flex gap-2">
                  <Input {...p} ref={box} readOnly value={address} onFocus={(e) => e.target.select()} />
                  <CopyButton value={address} label="Copy link" size="default" className="h-11 sm:h-9" />
                </div>
              )}
            </Field>
            <DialogFooter>
              <Button onClick={onClose}>Done</Button>
            </DialogFooter>
          </div>
        ) : (
          <form noValidate className="space-y-4" onSubmit={(e) => void make(e)}>
            <ChoiceCards legend="They join as" name="invite-role" value={role} onChange={setRole} choices={givable(mine).filter((r) => r !== "owner").map((r) => ({ value: r, ...PERSON_ROLE[r] }))} />
            <Field id="invite-email" label="Only for this e-mail address" error={wrong} hint="Optional. Then the link works only for somebody who signs in with it.">
              {(p) => <Input {...p} type="email" value={email} autoComplete="off" onChange={(e) => setEmail(e.target.value)} />}
            </Field>
            {problem && (
              <Notice tone="error">
                {problem.text}{" "}
                {problem.full && (
                  <Link className="underline underline-offset-2" href={`/orgs/${slug}/settings/billing`}>
                    See your plan
                  </Link>
                )}
              </Notice>
            )}
            <DialogFooter>
              <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" loading={busy}>
                Make link
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
