"use client";

import Link from "next/link";
import { cn } from "@/lib/cn";

const TABS = [
  { key: "profile", label: "Profile", href: "/account" },
  { key: "security", label: "Security activity", href: "/account/security" },
] as const;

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
