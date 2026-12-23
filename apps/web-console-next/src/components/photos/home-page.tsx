"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { HardDrive, ImagePlus, KeyRound, Smartphone, UserPlus } from "lucide-react";
import type { PublicOrganization } from "@saas/contracts/membership";
import type { StorageConnection, StorageHealth } from "@saas/contracts/photos";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { wrap } from "@/lib/api";
import { cn } from "@/lib/cn";
import { usePageTitle } from "@/lib/page-title";
import { qk, useApiQuery } from "@/lib/query";
import { useSession } from "@/lib/session";
import { dayHere } from "./describe";
import { FirstSteps, useSkipped } from "./first-steps";
import { firstSteps, leadOf, needsOf, type Lead, type Need } from "./home";
import { MemoriesStrip, useMemories } from "./memories-strip";
import { LoadError, Meter } from "./page-parts";
import { PhotoWall, WALL } from "./photo-wall";
import { connectionStatus, PROVIDER_NAMES, ROLE_LABEL, spaceOf } from "./photos";
import { canManage } from "./problems";
import { useConnections, usePhotosQuery, useStorageHealth, useTenant } from "./storage-data";
import { UnlockNotice } from "./unlock";
import { useUpload } from "./uploads";

/** Read, not yet, or not to be had: the last two are told apart everywhere on this page. */
const known = <T,>(q: { data: T | null; error: unknown }): T | null | undefined => q.data ?? (q.error ? null : undefined);

/** The page after signing in (PXD-7): whether the photos are safe, what needs somebody, and the photos. */
export function HomePage({ org, slug }: { org: PublicOrganization; slug: string }) {
  const { client } = useSession();
  const router = useRouter();
  const manage = canManage(org.role);
  const tenant = useTenant(org.id);
  const health = useStorageHealth(org.id);
  const connections = useConnections(org.id);
  const months = usePhotosQuery(org.id, ["library", "home", "count"], () => client.photos.timeline(org.id, { collapseStacks: true }));
  const recent = usePhotosQuery(org.id, ["library", "home", "recent"], async () => (await client.photoLibrary.search(org.id, { limit: WALL, collapseStacks: true })).data, { poll: (all) => (all?.some((a) => a.thumbnail === "pending") ? 4000 : false) });
  const memories = useMemories(org.id, true);
  const servers = usePhotosQuery(org.id, ["immich", "home"], () => client.immichServers.list(org.id), { enabled: manage, staleTime: 5 * 60_000 });
  const invitations = useApiQuery(qk.invitations(org.id), () => wrap(async () => (await client.memberships.listInvitations(org.id)).invitations), { enabled: manage, staleTime: 5 * 60_000 });
  const { skipped, toggle, all } = useSkipped(org.id);
  usePageTitle("Home");

  const photos = known({ data: months.data ? months.data.reduce((n, m) => n + m.count, 0) : null, error: months.error });
  const facts = { health: known(health), connections: known(connections), photos };
  const lead = leadOf(facts);
  // What the lead asks for already is not asked for again.
  const stopped = lead && ["lost", "last_copy", "missing"].includes(lead.kind) ? stoppedOf(connections.data) : undefined;
  const needs = needsOf(connections.data, invitations.data).filter((n) => !(manage && n.kind === "reconnect" && n.connection.id === stopped?.id));
  const steps = firstSteps({ connections: facts.connections, photos, servers: manage ? known({ data: servers.data?.length ?? null, error: servers.error }) : undefined });
  // What could not be found out is not asked for.
  const open = steps.filter((s) => s.done === false && !skipped.has(s.id));
  const fresh = lead?.kind === "no_storage" || lead?.kind === "no_photos";

  const mine = tenant.data?.libraries.filter((l) => l.role === "owner") ?? [];
  const arrived = () => {
    months.reload();
    recent.reload();
    health.reload();
  };
  const upload = useUpload({ orgId: org.id, to: mine, onArrive: arrived });
  const noStorage = connections.data !== null && !connections.data.some((c) => c.state !== "removed");
  const partly = [connections.error && "storage", manage && invitations.error && "invitations"].filter(Boolean).join(" and ");

  return (
    <div className="space-y-6 sm:space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="min-w-0 break-words text-2xl font-semibold leading-tight tracking-tight sm:text-3xl">{org.name}</h1>
        <div className={cn(noStorage && "hidden")}>{upload.button}</div>
      </div>

      {!lead ? <Skeleton role="status" aria-label="Loading" className="h-24 w-full rounded-xl" /> : !fresh && <LeadBanner lead={lead} health={health.data} connections={connections.data} slug={slug} manage={manage} busy={health.loading} onAgain={() => { health.reload(); connections.reload(); }} />}

      {fresh ? (
        <section aria-labelledby="start" className="max-w-2xl">
          <h2 id="start" className="text-xl font-semibold tracking-tight sm:text-2xl">
            {lead.kind === "no_photos" ? "Your photos will be here" : "Your photos will be here. Start with storage"}
          </h2>
          <p className="mt-2 text-muted-foreground">{lead.kind === "no_photos" ? "Storage is connected. Add photos from this browser, or let your phone send them." : "PixelRoll keeps your photos on storage that is yours, so it needs some before you can add photos."}</p>
          <div className="mt-3 border-y">
            <FirstSteps slug={slug} steps={steps} skipped={skipped} onSkip={toggle} manage={manage} onAdd={mine.length ? upload.open : undefined} level="h3" />
          </div>
        </section>
      ) : (
        <>
          {(needs.length > 0 || partly || (lead && open.length > 0)) && (
            <section aria-labelledby="needs" className="!mt-3 sm:!mt-4">
              <h2 id="needs" className="sr-only">Also needs you</h2>
              <ul className="grid gap-x-12 md:grid-cols-2 [&>li]:border-b">
                {needs.map((n) => (
                  <NeedItem key={"connection" in n ? `${n.kind}${n.connection.id}` : n.invitation.id} need={n} slug={slug} manage={manage} />
                ))}
                {open.map((s) => (
                  <Item key={s.id} {...LEFT[s.id]} href={`/orgs/${slug}/${LEFT[s.id].path}`}>
                    <button type="button" onClick={() => toggle(s.id)} className="min-h-6 rounded font-medium underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      Not now<span className="sr-only">: {LEFT[s.id].title.toLowerCase()}</span>
                    </button>
                  </Item>
                ))}
              </ul>
              {partly && <p className="pt-3 text-sm text-muted-foreground" role="status">There may be more: {partly} could not be read just now.</p>}
            </section>
          )}

          {mine.map((l) => <UnlockNotice key={l.id} orgId={org.id} libraryId={l.id} />)}

          <section aria-labelledby="recent" className="space-y-3">
            <Head id="recent" title="Recent photos" href={`/orgs/${slug}/photos`} more="All photos" />
            {recent.data && recent.data.length > 0 ? (
              <PhotoWall orgId={org.id} photos={recent.data} label="Recent photos" hrefOf={(a) => `/orgs/${slug}/photos?photo=${encodeURIComponent(a.id)}`} />
            ) : recent.error ? (
              <LoadError what="your photos" error={recent.error} onRetry={recent.reload} />
            ) : recent.data ? (
              <p className="text-muted-foreground">No photos of yours yet. Those of other people show here once they share them with you.</p>
            ) : (
              <Skeleton role="status" aria-label="Loading" className="aspect-square w-full rounded-none sm:aspect-[8/3]" />
            )}
          </section>

          {memories.error ? <LoadError what="this day in other years" error={memories.error} onRetry={memories.reload} /> : memories.data && memories.data.length > 0 && <MemoriesStrip orgId={org.id} memories={memories.data} onOpen={(m) => router.push(`/orgs/${slug}/photos/memories/${m.day}`)} />}

          <section aria-labelledby="storage" className="space-y-3">
            <Head id="storage" title="Storage" href={`/orgs/${slug}/storage`} more="All storage" />
            {connections.data ? <Stores connections={connections.data.filter((c) => c.state !== "removed")} /> : connections.error ? <LoadError what="your storage" error={connections.error} onRetry={connections.reload} /> : <Skeleton role="status" aria-label="Loading" className="h-32 w-full" />}
          </section>
        </>
      )}
      {fresh && open.length > 0 && (
        <button type="button" onClick={all} className="min-h-9 rounded text-sm font-medium underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          Skip all of these
        </button>
      )}
    </div>
  );
}

const LEFT = {
  storage: { icon: HardDrive, title: "No storage is connected", text: "PixelRoll keeps your photos on storage that is yours.", action: "Choose storage", path: "storage/new" },
  photos: { icon: ImagePlus, title: "You have not added photos yet", text: "Add them from this browser, or let your phone send them.", action: "Add photos", path: "photos" },
  phone: { icon: Smartphone, title: "No phone is connected", text: "The Immich app can back up your camera roll to PixelRoll.", action: "Show me how", path: "immich" },
} as const;

function Head({ id, title, href, more }: { id: string; title: string; href: string; more: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <h2 id={id} className="text-xl font-semibold tracking-tight">{title}</h2>
      <Link href={href} className="flex min-h-9 items-center rounded text-sm font-medium underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{more}</Link>
    </div>
  );
}

function Item({ icon: Icon, tone, title, text, action, href, children }: { icon: typeof HardDrive; tone?: string; title: string; text: string; action?: string; href: string; children?: React.ReactNode }) {
  return (
    <li className="flex gap-3.5 py-3.5 text-sm">
      <Icon className={cn("mt-0.5 h-5 w-5 shrink-0", tone)} aria-hidden />
      <div className="min-w-0">
        <p className="break-words font-semibold">{title}</p>
        <p className="break-words text-muted-foreground">{text}</p>
        {(action || children) && (
          <div className="mt-1 flex flex-wrap items-baseline gap-x-4 gap-y-1">
            {action && <Link href={href} className="min-h-6 rounded font-medium underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{action}</Link>}
            {children}
          </div>
        )}
      </div>
    </li>
  );
}

function NeedItem({ need, slug, manage }: { need: Need; slug: string; manage: boolean }) {
  if (need.kind === "invitation") return <Item icon={UserPlus} title="An invitation is about to end" text={`Nobody has used it yet. It works until ${dayHere(need.invitation.expiresAt)}; after that, make a new link.`} action="See people" href={`/orgs/${slug}/people`} />;
  const { id, label } = need.connection;
  if (need.kind === "reconnect") return <Item icon={KeyRound} tone="text-destructive-text" title={`${label} needs reconnecting`} text={manage ? "It no longer accepts what PixelRoll signs in with. Nothing new is copied there until then." : "Nothing new is copied there until an owner or admin does that."} {...(manage ? { action: "Reconnect" } : {})} href={`/orgs/${slug}/storage/${id}`} />;
  return <Item icon={HardDrive} tone="text-warning-text" title={`${label} is nearly full`} text="New photos go to your other storage while that has room." action="See storage" href={`/orgs/${slug}/storage/${id}`} />;
}

const scrubbed = (h: StorageHealth | null): string => (h?.lastScrub ? ` The last check began on ${dayHere(h.lastScrub.startedAt)}.` : "");

/** What the lead says. Every one of these names only what was counted. */
function words(lead: Lead, h: StorageHealth | null, stopped: StorageConnection | undefined): { title: string; text: string; tone: "bad" | "warn" | "plain" | "good" } {
  const n = lead.count ?? 0;
  const why = stopped ? ` ${stopped.label} needs reconnecting.` : "";
  switch (lead.kind) {
    case "lost":
      return { title: `${n === 1 ? "photo has" : "photos have"} no good copy`, text: `PixelRoll cannot reach a good copy of ${n === 1 ? "it" : "them"}.${why || " See which, and what can be done."}`, tone: "bad" };
    case "last_copy":
      return { title: `${n === 1 ? "photo is down to its last copy" : "photos are down to their last copy"}`, text: `${n === 1 ? "It has" : "They have"} one good copy left, and should have more.${why || " PixelRoll copies them first."}`, tone: "bad" };
    case "missing":
      return { title: `${n === 1 ? "photo should have another copy" : "photos should have another copy"}`, text: `${n === 1 ? "It has" : "Each has"} two or more.${why}`, tone: "warn" };
    case "one_copy":
      return { title: "Every photo has one copy, on one storage", text: "If that storage fails, there is no other. Add a second one as a backup.", tone: "warn" };
    case "ok":
      return { title: "Every photo has the copies it should have", text: `No photo is down to its last copy.${scrubbed(h)}`, tone: "good" };
    default:
      return { title: "We could not check your copies just now", text: `That does not mean that something is wrong, or that all is well. PixelRoll tries again by itself.${scrubbed(h)}`, tone: "plain" };
  }
}

const stoppedOf = (all: StorageConnection[] | null): StorageConnection | undefined => all?.find((c) => c.breaker !== "closed" && c.breakerReason === "auth" && c.state !== "removed");

function LeadBanner({ lead, health, connections, slug, manage, busy, onAgain }: { lead: Lead; health: StorageHealth | null; connections: StorageConnection[] | null; slug: string; manage: boolean; busy: boolean; onAgain: () => void }) {
  const stopped = stoppedOf(connections);
  const { title, text, tone } = words(lead, health, stopped);
  const at = `/orgs/${slug}/storage`;
  const act = lead.kind === "unknown" ? null : lead.kind === "one_copy" ? (manage ? { label: "Add a backup", href: `${at}/new` } : null) : lead.kind === "ok" ? { label: "See the details", href: `${at}/health` } : stopped && manage ? { label: `Reconnect ${stopped.label}`, href: `${at}/${stopped.id}` } : { label: "See the details", href: `${at}/health` };
  const urgent = tone === "bad" || lead.kind === "one_copy";
  return (
    <section aria-labelledby="lead" data-testid="lead" data-kind={lead.kind} className={cn("-mx-4 flex flex-wrap items-start gap-x-5 gap-y-3 px-4 py-4 sm:mx-0 sm:items-center sm:rounded-xl sm:px-6", { bad: "bg-destructive/10", warn: "bg-warning/15", plain: "bg-muted", good: "bg-muted" }[tone])}>
      {lead.count !== null && lead.count > 0 ? (
        <p className={cn("type-wide text-5xl font-bold leading-none tabular-nums tracking-tight", tone === "bad" ? "text-destructive-text" : "text-foreground")} data-testid="lead-count">
          {lead.count.toLocaleString("en-US")}
        </p>
      ) : (
        lead.kind === "unknown" && <p className="type-wide text-5xl font-bold leading-none" aria-label="Not known">?</p>
      )}
      <div className="min-w-0 flex-1 basis-56">
        <h2 id="lead" className="text-lg font-semibold leading-tight tracking-tight">
          {lead.count !== null && lead.count > 0 && <span className="sr-only">{lead.count.toLocaleString("en-US")} </span>}
          {title}
        </h2>
        <p className="mt-1 break-words text-sm">{text}</p>
      </div>
      {lead.kind === "unknown" ? (
        <Button variant="outline" loading={busy} onClick={onAgain} className="max-sm:w-full">Check again</Button>
      ) : (
        act && (
          <Button asChild variant={urgent ? "default" : "outline"} className="max-sm:w-full">
            <Link href={act.href}><span className="truncate">{act.label}</span></Link>
          </Button>
        )
      )}
    </section>
  );
}

function Stores({ connections }: { connections: StorageConnection[] }) {
  if (connections.length === 0) return <p className="text-muted-foreground">No storage is connected.</p>;
  return (
    <ul className="grid gap-x-12 md:grid-cols-2 xl:grid-cols-3">
      {connections.map((c) => {
        const space = spaceOf(c);
        const status = connectionStatus(c);
        return (
          <li key={c.id} className="space-y-2 border-t py-3.5 text-sm">
            <div className="flex items-baseline justify-between gap-3">
              <p className="min-w-0 truncate font-semibold">{c.label}</p>
              <p className="shrink-0 text-muted-foreground">{ROLE_LABEL[c.role]}</p>
            </div>
            {space.share !== null && <Meter share={space.share} label={`${c.label}: space used`} />}
            <div className="flex items-baseline justify-between gap-3">
              <p className="text-muted-foreground">
                {space.text}
                <span className="sr-only">, {PROVIDER_NAMES[c.provider] ?? c.provider}</span>
              </p>
              <p className={cn("shrink-0", { secondary: "text-muted-foreground", success: "text-muted-foreground", warning: "font-semibold text-warning-text", destructive: "font-semibold text-destructive-text" }[status.tone])}>{c.nearlyFull && status.tone === "success" ? "Nearly full" : status.label}</p>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
