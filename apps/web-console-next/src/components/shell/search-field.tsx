"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { useSession } from "@/lib/session";
import { usePalette } from "./command-palette";
import { useNavSlug } from "./use-nav-slug";

/** Above every page of a wide window: finds photos, and by its key the way to any page. */
export function SearchField() {
  const slug = useNavSlug();
  const router = useRouter();
  const pathname = usePathname();
  const palette = usePalette();
  const { target } = useSession();
  // The page of search has this field itself, with filters.
  if (!slug || pathname === `/orgs/${slug}/search`) return null;
  return (
    <header className="hidden max-w-[100rem] items-center gap-3 pl-3 pr-8 pt-4 md:flex">
      <form
        role="search"
        className="relative w-full max-w-md"
        onSubmit={(e) => {
          e.preventDefault();
          const q = String(new FormData(e.currentTarget).get("q") ?? "").trim();
          router.push(`/orgs/${slug}/search${q ? `?${new URLSearchParams({ q })}` : ""}`);
        }}
      >
        <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input name="q" type="search" aria-label="Search your photos" placeholder="Search" maxLength={200} autoComplete="off" className="rounded-full border-transparent bg-muted pl-10 pr-16" />
        <button type="button" onClick={() => palette.open()} aria-label="Find a page, ⌘K" title="Find a page" className="absolute right-2 top-1/2 min-h-6 -translate-y-1/2 rounded-full px-2 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          ⌘K
        </button>
      </form>
      {/* Which copy of the product this is, where that is not the real one. */}
      {target.name !== "prod" && <p className="ml-auto truncate text-xs text-muted-foreground">{target.name}</p>}
    </header>
  );
}
