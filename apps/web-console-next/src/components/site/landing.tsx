import * as React from "react";
import { CircleCheck } from "lucide-react";
import { Wordmark } from "@/components/brand";
import { cn } from "@/lib/cn";
import { picture } from "./pictures";
import { STORAGE_NAMES } from "./storage-names";

// Every claim here is in the table of specs/epics/pixelroll-redesign/design.md
// §3.2, with what it rests on. No client code: a visitor needs none of it.

const button = "inline-flex min-h-12 items-center justify-center rounded-full px-6 py-2.5 text-center font-semibold transition-[background-color,filter] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";
const solid = cn(button, "bg-primary text-primary-foreground hover:brightness-125 dark:hover:brightness-110");
const link = "rounded py-2 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const wrap = "mx-auto w-full max-w-[90rem] px-4 sm:px-8 lg:px-14";
const h2 = "text-3xl font-semibold leading-[1.06] tracking-tight sm:text-4xl lg:text-5xl";

/** `small`: the square of 360, for a tile of one place. */
function Photo({ id, small = false, first = false, className }: { id: string; small?: boolean; first?: boolean; className?: string }) {
  const p = picture(id);
  return <img src={`/wall/${id}${small ? "-s" : ""}.webp`} alt={p.alt} width={small ? 360 : p.width} height={small ? 360 : p.height} decoding="async" {...(first ? { fetchPriority: "high" as const } : { loading: "lazy" as const })} className={cn("bg-muted object-cover", className)} />;
}

/** The hero's wall: where each photo stands on a wide window, and on a phone. */
const HERO: { id: string; at: string; small?: boolean; seen?: "copies" }[] = [
  { id: "pier", at: "col-span-2 lg:col-start-1 lg:row-start-1 lg:row-span-2" },
  { id: "barn", at: "col-span-2 lg:col-start-3 lg:row-start-1" },
  { id: "snapdragons", at: "lg:col-start-5 lg:row-start-1", small: true },
  { id: "sunset", at: "col-span-2 lg:col-start-6 lg:row-start-1" },
  { id: "burner", at: "lg:col-start-8 lg:row-start-1 lg:row-span-2", small: true },
];
const BELOW: typeof HERO = [
  { id: "fair", at: "col-span-2 lg:col-start-1 lg:row-start-3 lg:row-span-2" },
  { id: "carousel", at: "col-span-2 lg:col-start-7 lg:row-start-4 lg:row-span-2", seen: "copies" },
  { id: "red-bridge", at: "lg:col-start-7 lg:row-start-2 lg:row-span-2" },
  { id: "balloon", at: "lg:col-start-8 lg:row-start-3", small: true },
  { id: "headland", at: "col-span-2 lg:col-start-1 lg:row-start-5" },
  { id: "garden", at: "hidden lg:block lg:col-start-3 lg:row-start-5", small: true },
  { id: "night-fair", at: "hidden lg:block lg:col-span-2 lg:col-start-4 lg:row-start-5" },
  { id: "pony", at: "hidden lg:block lg:col-start-6 lg:row-start-5", small: true },
];
const Tile = ({ id, at, small = false, seen, first }: (typeof HERO)[number] & { first?: boolean }) => (
  <figure className={cn("relative min-h-0 overflow-hidden", at)}>
    <Photo id={id} small={small} {...(first ? { first } : {})} className="h-full w-full" />
    {seen && (
      <figcaption className="absolute inset-x-2 bottom-2 flex w-fit max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-full bg-on-photo px-3 py-1.5 text-sm font-semibold leading-tight text-ink-on-photo">
        <CircleCheck className="h-4 w-4 shrink-0" aria-hidden /> 2 copies, checked
      </figcaption>
    )}
  </figure>
);

const MONTHS: [string, string[]][] = [
  ["December", ["barn", "fair", "dusk"]],
  ["October", ["autumn-bridge", "carousel", "red-bridge"]],
  ["July", ["beach", "balloon", "snapdragons", "harbour"]],
];

export function Landing({ name, sourceUrl }: { name: string; sourceUrl: string }) {
  const license = sourceUrl.startsWith("https://github.com/") ? `${sourceUrl}/blob/main/LICENSE` : sourceUrl;
  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-10 focus:rounded-full focus:bg-primary focus:px-4 focus:py-2 focus:text-primary-foreground">
        Skip to the content
      </a>
      <header className={cn(wrap, "flex h-16 items-center gap-7 sm:h-20")}>
        <Wordmark name={name} />
        <nav aria-label={name} className="ml-auto flex items-center gap-7 font-medium">
          <a href="/login" className={link}>
            Sign in
          </a>
        </nav>
      </header>

      <main id="main">
        <div className="grid auto-rows-[24vw] grid-cols-4 max-lg:grid-rows-[24vw_24vw_auto] gap-[var(--wall)] lg:auto-rows-[11.4vw] lg:grid-cols-8">
          {HERO.map((t, i) => (
            <Tile key={t.id} {...t} first={i < 2} />
          ))}
          <div className="col-span-4 flex flex-col justify-center px-4 py-8 [grid-row:3] sm:px-8 lg:col-start-3 lg:row-span-3 lg:row-start-2 lg:px-[3.2vw] lg:py-4 lg:[grid-row:2/span_3]">
            <h1 className="text-[clamp(2.2rem,4.5vw,4.6rem)] font-bold leading-none tracking-tight">All your photos, on storage that is yours</h1>
            <p className="mt-4 text-balance text-lg lg:mt-[1.4vw] xl:text-2xl">Connect two, and every photo is kept in both, checked and repaired.</p>
            <a href="/login?new" className={cn(solid, "mt-6 sm:self-start lg:mt-[1.8vw]")}>
              Create an account
            </a>
          </div>
          {BELOW.map((t) => (
            <Tile key={t.id} {...t} />
          ))}
        </div>

        <section className="mt-12 grid gap-[var(--wall)] lg:mt-24 lg:grid-cols-[1.6fr_1fr]">
          <Photo id="lighthouse" className="aspect-[4/3] h-full w-full lg:aspect-auto lg:max-h-[40rem]" />
          <div className="flex flex-col justify-center gap-6 bg-muted px-4 py-10 sm:px-8 lg:px-12">
            <h2 className={h2}>See where every photo is</h2>
            <ul aria-label="An example" className="divide-y border-y">
              {["Your cloud storage", "The server at home"].map((where) => (
                <li key={where} className="flex items-center gap-3 py-3.5">
                  <CircleCheck className="h-6 w-6 shrink-0 text-success-text" aria-hidden />
                  <p className="min-w-0 flex-1 font-semibold">{where}</p>
                  <p className="text-sm text-muted-foreground">Checked Sunday</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="mt-14 lg:mt-24">
          <div className={wrap}>
            <h2 className={h2}>For you, or the whole family</h2>
            <ul className="mt-4 flex flex-wrap gap-x-8 gap-y-1 text-lg font-medium">
              {["A library each", "Shared albums", "Phone backup with the Immich app"].map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </div>
          <div tabIndex={0} role="region" aria-label="An example of a timeline, by month" className="mt-7 flex gap-[var(--wall)] overflow-x-auto pb-3 [scrollbar-width:thin] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            {MONTHS.map(([month, ids], i) => (
              <React.Fragment key={month}>
                <p className={cn("type-wide shrink-0 self-end px-5 text-2xl font-semibold tracking-tight", i === 0 && "pl-4 sm:pl-8 lg:pl-14")}>{month}</p>
                {ids.map((id) => (
                  <Photo key={id} id={id} className="h-[clamp(11rem,21vw,19rem)] w-auto max-w-none shrink-0" />
                ))}
              </React.Fragment>
            ))}
          </div>
        </section>

        <section className="mt-14 bg-field py-12 text-field-foreground lg:mt-24 lg:py-20">
          <div className={wrap}>
            <h2 className={h2}>Bring the storage you have</h2>
            <ul className="mt-7 flex flex-wrap gap-x-6 gap-y-2 font-medium sm:text-lg lg:gap-x-9 lg:gap-y-3">
              {STORAGE_NAMES.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </div>
        </section>
        <div aria-hidden className="mt-[var(--wall)] grid grid-cols-3 gap-[var(--wall)] sm:grid-cols-6 max-sm:[&>:nth-child(n+4)]:hidden">
          {["coast", "palms", "wheel", "beach", "old-bridge", "harbour"].map((id) => (
            <img key={id} src={`/wall/${id}-s.webp`} alt="" width={360} height={360} loading="lazy" className="aspect-square w-full bg-muted object-cover" />
          ))}
        </div>
      </main>

      <footer className={cn(wrap, "flex flex-wrap items-center gap-x-10 gap-y-3 py-8 text-sm text-muted-foreground")}>
        <Wordmark name={name} className="text-lg text-foreground" />
        <p className="min-w-0 flex-1 basis-80">Not affiliated with or endorsed by Immich or the storage services named here. Photos: Carol M. Highsmith, Library of Congress.</p>
        <p className="flex flex-wrap gap-x-5 gap-y-2">
          <a href={license} rel="noreferrer" className={cn(link, "underline")}>
            GNU AGPL v3
          </a>
          <a href={sourceUrl} rel="noreferrer" className={cn(link, "underline")}>
            Source code
          </a>
          <a href="/third-party.txt" className={cn(link, "underline")}>
            Work of others
          </a>
        </p>
      </footer>
    </>
  );
}
