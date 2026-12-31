"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Building2, Search, User2, X } from "lucide-react";
import { flushSync } from "react-dom";
import { readSearch, writeSearch } from "@/components/photos/search-query";
import { cn } from "@/lib/cn";
import { SOLO_MODE } from "@/lib/solo-mode";
import { buildNavSections, isLinkActive } from "./nav-items";
import { NAV_ICONS } from "./sidebar";
import { useNavSlug } from "./use-nav-slug";

const glass = "border bg-popover/85 text-popover-foreground shadow-lg backdrop-blur-xl";
/** One movement, there and back; it can be turned round halfway. */
const moves = "duration-300 ease-[cubic-bezier(.3,.9,.25,1)]";

/**
 * The menu on a phone: a bar that floats over the page, in reach of a thumb,
 * and beside it the search button, which grows into the field. The photos'
 * places are in the bar; home is behind the name in the top bar, and the rest
 * behind the person there.
 */
export function BottomTabs() {
  const pathname = usePathname();
  const orgSlug = useNavSlug();
  const kept = useAboveKeyboard();
  // Home is the name in the top bar, where there is one.
  const tabs = orgSlug
    ? buildNavSections({ orgSlug })[0]!.links.filter((l) => !SOLO_MODE || !l.href.endsWith("/home")).map((l) => ({ ...l, icon: NAV_ICONS[l.icon]! }))
    : [
        { href: "/orgs", label: "Organizations", icon: Building2 },
        { href: "/account", label: "Account", icon: User2 },
      ];
  const lit = tabs.findIndex((t) => isLinkActive(t.href, pathname));
  const searching = orgSlug !== null && pathname === `/orgs/${orgSlug}/search`;
  // Before the page of search is there the field grows already.
  const [opening, setOpening] = React.useState(false);
  React.useEffect(() => setOpening(false), [pathname]);
  const open = searching || opening;

  return (
    <div ref={kept} className="fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+0.625rem)] z-30 flex h-14 md:hidden">
      <nav
        aria-label="Primary"
        // Out of the way of the keyboard and of screen readers while the field is open.
        inert={open}
        className={cn("min-w-0 flex-1 origin-left rounded-full p-1 transition-[transform,opacity]", moves, glass, orgSlug && "mr-[4.125rem]", open && "scale-90 opacity-0")}
      >
        <div className="relative flex h-full">
          {lit >= 0 && <span aria-hidden className={cn("absolute inset-y-0 left-0 rounded-full bg-accent transition-transform", moves)} style={{ width: `${100 / tabs.length}%`, transform: `translateX(${lit * 100}%)` }} />}
          {tabs.map((tab, i) => {
            const Icon = tab.icon;
            return (
              <Link
                key={tab.href}
                href={tab.href}
                aria-current={i === lit ? "page" : undefined}
                className={cn(
                  "relative flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-full text-xs outline-none transition-transform active:scale-95 focus-visible:ring-2 focus-visible:ring-ring",
                  i === lit ? "font-semibold text-primary" : "font-medium text-foreground",
                )}
              >
                <Icon className={cn("h-5 w-5", i === lit && "stroke-[2.5]")} aria-hidden />
                <span className="max-w-full truncate px-1">{tab.label}</span>
              </Link>
            );
          })}
        </div>
      </nav>
      {orgSlug && <Finder slug={orgSlug} open={open} onOpen={() => setOpening(true)} onClose={() => setOpening(false)} />}
    </div>
  );
}

/** A round button that is the field: one glass, one magnifier. Only the words and the way out come and go. */
function Finder({ slug, open, onOpen, onClose }: { slug: string; open: boolean; onOpen: () => void; onClose: () => void }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const field = React.useRef<HTMLInputElement>(null);
  const button = React.useRef<HTMLButtonElement>(null);
  const page = `/orgs/${slug}/search`;
  const asked = pathname === page ? (params.get("q") ?? "") : "";
  const [q, setQ] = React.useState(asked);
  React.useEffect(() => setQ(asked), [asked]);
  // Where the way out leads: where one came from.
  const from = React.useRef(`/orgs/${slug}/photos`);
  React.useEffect(() => {
    if (pathname && pathname !== page) from.current = pathname + window.location.search;
  }, [pathname, page, params]);

  return (
    <div className={cn("absolute inset-y-0 right-0 overflow-hidden rounded-full transition-[width]", moves, glass, open ? "w-full" : "w-14")}>
      <Search className="pointer-events-none absolute left-[1.05rem] top-1/2 h-5 w-5 -translate-y-1/2" aria-hidden />
      <form
        role="search"
        aria-label="Photos"
        inert={!open}
        className={cn("absolute inset-0 flex items-center pl-12 pr-1.5 transition-opacity", moves, !open && "opacity-0")}
        onSubmit={(e) => {
          e.preventDefault();
          field.current?.blur();
          // The filters that are on stay on.
          const to = writeSearch({ ...readSearch(pathname === page ? params : new URLSearchParams()), q: q.trim() });
          router.push(`${page}${to ? `?${to}` : ""}`);
        }}
      >
        <input
          ref={field}
          type="search"
          name="q"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search your photos"
          placeholder="Search your photos"
          maxLength={200}
          autoComplete="off"
          enterKeyHint="search"
          // 16 px: a smaller field makes an iPhone scale the page.
          className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
        />
        <button
          type="button"
          aria-label="Close search"
          onClick={() => {
            onClose();
            setQ("");
            if (pathname === page) router.push(from.current);
            requestAnimationFrame(() => button.current?.focus({ preventScroll: true }));
          }}
          className="grid h-11 w-11 shrink-0 place-items-center rounded-full outline-none active:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <X className="h-5 w-5" aria-hidden />
        </button>
      </form>
      {!open && (
        <button
          ref={button}
          type="button"
          aria-label="Search"
          onClick={() => {
            // Within the press itself, or a phone brings no keyboard.
            flushSync(onOpen);
            field.current?.focus({ preventScroll: true });
            router.push(page);
          }}
          className="absolute inset-0 rounded-full outline-none active:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
      )}
    </div>
  );
}

/** Lifts what is at the bottom above the keyboard, which covers the page and does not make it smaller. */
function useAboveKeyboard() {
  const box = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const put = () => {
      // Not while somebody has made the page larger with two fingers.
      const under = view.scale > 1.01 ? 0 : window.innerHeight - view.height - view.offsetTop;
      if (box.current) box.current.style.transform = under > 60 ? `translateY(${-Math.round(under)}px)` : "";
    };
    put();
    view.addEventListener("resize", put);
    view.addEventListener("scroll", put);
    return () => {
      view.removeEventListener("resize", put);
      view.removeEventListener("scroll", put);
    };
  }, []);
  return box;
}
