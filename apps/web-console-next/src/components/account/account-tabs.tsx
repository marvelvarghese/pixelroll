"use client";

import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { useNavSlug } from "@/components/shell/use-nav-slug";
import { cn } from "@/lib/cn";

const TABS = [
  { key: "profile", label: "Profile", href: "/account" },
  { key: "security", label: "Security activity", href: "/account/security" },
] as const;

/** The way back, as on every other page behind the settings. */
export function AccountCrumbs() {
  const slug = useNavSlug();
  if (!slug) return null;
  return (
    <nav aria-label="Breadcrumb">
      <ol className="flex items-center gap-1 text-sm">
        <li><Link href={`/orgs/${slug}/settings`} className="text-muted-foreground transition-colors hover:text-foreground">Settings</Link></li>
        <li className="flex items-center gap-1 font-medium"><ChevronRight className="h-3.5 w-3.5 text-muted-foreground" aria-hidden /><span aria-current="page">Account</span></li>
      </ol>
    </nav>
  );
}

/** Sub-navigation shared by the account pages. */
export function AccountTabs({ active }: { active: "profile" | "security" }) {
  return (
    <nav aria-label="Account" className="flex items-center gap-1 border-b">
      {TABS.map((t) => (
        <Link
          key={t.key}
          href={t.href}
          aria-current={t.key === active ? "page" : undefined}
          className={cn(
            "-mb-px flex min-h-11 items-center border-b-2 px-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:min-h-10",
            t.key === active
              ? "border-primary font-medium text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
