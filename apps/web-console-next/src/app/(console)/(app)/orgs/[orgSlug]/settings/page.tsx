"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { Bell, Blocks, Building2, ChevronRight, HardDrive, Images, Import, Info, KeyRound, Library, LogOut, Mail, Plug, Receipt, ScrollText, Settings, ShieldCheck, SlidersHorizontal, Sparkles, Split, SunMoon, User2, Users, Webhook, type LucideIcon } from "lucide-react";
import { PageHeader } from "@/components/photos/page-parts";
import { useStand } from "@/components/photos/storage-stand";
import { settingsGroups, type NavLink } from "@/components/shell/nav-items";
import { OrgScope } from "@/components/shell/org-scope";
import { wrap } from "@/lib/api";
import { cn } from "@/lib/cn";
import { qk, useApiQuery } from "@/lib/query";
import { useSession } from "@/lib/session";

const ICONS: Record<string, LucideIcon> = { HardDrive, Users, Import, Library, Sparkles, Blocks, Building2, Mail, Bell, Receipt, KeyRound, Webhook, Plug, SlidersHorizontal, ScrollText, Images, SunMoon, Split, User2, ShieldCheck, Info };

/** Everything that is not photos: in the words and the order of the apps. */
export default function SettingsPage() {
  const slug = useParams<{ orgSlug: string }>()?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} slug={slug} />}</OrgScope>;
}

function Inner({ orgId, slug }: { orgId: string; slug: string }) {
  const [first, ...rest] = settingsGroups(slug);
  const { client, signOut } = useSession();
  const router = useRouter();
  const user = useApiQuery(qk.profile(), () => wrap(async () => (await client.auth.getProfile()).user)).data;
  return (
    <div className="space-y-9">
      <PageHeader title="Settings" />
      <ul className="grid gap-3 sm:grid-cols-3">
        {first!.links.map((l) => (
          <First key={l.href} link={l}>
            {l.label === "Storage" && <StorageStand orgId={orgId} />}
          </First>
        ))}
      </ul>
      {rest.map((g) => (
        <Group key={g.id} id={g.id} title={g.label} text={g.id === "account" && user ? [user.displayName, user.email].filter(Boolean).join(", ") : ""}>
          {g.links.map((l) => (
            <Row key={l.href} icon={ICONS[l.icon] ?? Settings} href={l.href} label={l.label} />
          ))}
          {g.id === "account" && (
            <Row
              icon={LogOut}
              label="Sign out"
              onClick={() => {
                signOut();
                router.push("/login");
              }}
            />
          )}
        </Group>
      ))}
    </div>
  );
}

function StorageStand({ orgId }: { orgId: string }) {
  const stand = useStand(orgId);
  return <span className={cn("block text-sm", { quiet: "text-muted-foreground", warn: "text-warning-text", bad: "text-destructive-text" }[stand?.tone ?? "quiet"])}>{stand?.text ?? " "}</span>;
}

const RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function First({ link, children }: { link: NavLink; children?: React.ReactNode }) {
  const Icon = ICONS[link.icon] ?? Settings;
  return (
    <li>
      <Link href={link.href} className={cn("flex h-full min-h-16 items-center gap-4 rounded-xl bg-muted px-5 py-4 transition-colors hover:bg-accent", RING)}>
        <Icon className="h-6 w-6 shrink-0 text-primary" aria-hidden />
        <span className="min-w-0">
          <span className="block text-lg font-semibold leading-tight tracking-tight">{link.label}</span>
          {children}
        </span>
      </Link>
    </li>
  );
}

function Group({ id, title, text, children }: { id: string; title: string; text?: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="text-xl font-semibold tracking-tight">{title}</h2>
      {text && <p className="mt-0.5 break-words text-sm text-muted-foreground">{text}</p>}
      <ul className="mt-2 grid gap-x-10 sm:grid-cols-2 [&>li]:border-b">{children}</ul>
    </section>
  );
}

function Row({ icon: Icon, label, href, onClick }: { icon: LucideIcon; label: string; href?: string; onClick?: () => void }) {
  const look = cn("flex min-h-12 w-full items-center gap-3 rounded text-left transition-colors hover:text-primary", RING);
  const inside = (
    <>
      <Icon className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {href && <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />}
    </>
  );
  return <li>{href ? <Link href={href} className={look}>{inside}</Link> : <button type="button" className={look} onClick={onClick}>{inside}</button>}</li>;
}
