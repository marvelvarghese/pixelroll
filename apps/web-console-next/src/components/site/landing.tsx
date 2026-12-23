import * as React from "react";
import { CircleCheck } from "lucide-react";
import { Wordmark } from "@/components/brand";
import { cn } from "@/lib/cn";
import { picture } from "./pictures";
import { STORAGE_KINDS } from "./storage-names";

// Every claim here is in the table of specs/epics/pixelroll-redesign/design.md
// §3.2, with what it rests on. No client code: a visitor needs none of it.

const button = "inline-flex min-h-12 items-center justify-center rounded-full px-6 py-2.5 text-center font-semibold transition-[background-color,filter] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";
const solid = cn(button, "bg-primary text-primary-foreground hover:brightness-125 dark:hover:brightness-110");
const line = cn(button, "border border-input hover:bg-accent");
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
          {[["#copies", "Copies"], ["#storage", "Storage"], ["#open", "Open source"]].map(([href, label]) => (
            <a key={href} href={href} className={cn(link, "hidden md:block")}>
              {label}
            </a>
          ))}
          <a href="/login" className={link}>
            Sign in
          </a>
        </nav>
        <a href="/login?new" className={cn(solid, "hidden md:inline-flex")}>
          Create an account
        </a>
      </header>

      <main id="main">
        <div className="grid auto-rows-[24vw] grid-cols-4 max-lg:grid-rows-[24vw_24vw_auto] gap-[var(--wall)] lg:auto-rows-[11.4vw] lg:grid-cols-8">
          {HERO.map((t, i) => (
            <Tile key={t.id} {...t} first={i < 2} />
          ))}
          <div className="col-span-4 flex flex-col justify-center px-4 py-8 [grid-row:3] sm:px-8 lg:col-start-3 lg:row-span-3 lg:row-start-2 lg:px-[3.2vw] lg:py-4 lg:[grid-row:2/span_3]">
            <h1 className="text-[clamp(2.2rem,4.5vw,4.6rem)] font-bold leading-none tracking-tight">All your photos, on storage that is yours</h1>
            <p className="mt-4 max-w-xl text-pretty text-base sm:text-lg lg:mt-[1.4vw] xl:text-xl">One timeline for the photos you add, with the files on your own cloud drive, bucket or server. Give {name} a second place and it keeps each photo in both, checks them every week and repairs what is damaged.</p>
            <div className="mt-6 flex flex-wrap gap-3 max-sm:gap-2 max-sm:[&>a]:flex-auto max-sm:[&>a]:whitespace-nowrap max-sm:[&>a]:px-3 lg:mt-[1.8vw]">
              <a href="/login?new" className={solid}>
                Create an account
              </a>
              <a href={sourceUrl} rel="noreferrer" className={line}>
                Read the source
              </a>
            </div>
          </div>
          {BELOW.map((t) => (
            <Tile key={t.id} {...t} />
          ))}
        </div>

        <section id="copies" className="mt-20 grid scroll-mt-6 gap-[var(--wall)] lg:mt-32 lg:grid-cols-[1.35fr_1fr]">
          <Photo id="lighthouse" className="aspect-[4/3] h-full w-full lg:aspect-auto lg:max-h-[46rem]" />
          <div className="flex flex-col justify-center gap-5 bg-muted px-4 py-12 sm:px-8 lg:px-14 lg:py-20">
            <h2 className={h2}>Every photo can tell you where it is</h2>
            <p className="max-w-lg text-lg">Open one and see each of its copies, on which storage, and when {name} last checked it. An example:</p>
            <ul className="max-w-lg divide-y border-y">
              {[["Main copy", "Your cloud drive"], ["Backup", "The server at home"]].map(([role, where]) => (
                <li key={role} className="flex items-center gap-4 py-3.5">
                  <CircleCheck className="h-6 w-6 shrink-0 text-success-text" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">{where}</p>
                    <p className="text-sm text-muted-foreground">{role}</p>
                  </div>
                  <p className="text-sm text-muted-foreground">Checked on Sunday</p>
                </li>
              ))}
            </ul>
            <p className="max-w-lg text-lg">When one goes missing or is damaged, it is made again from a good one. Photos down to their last copy go first.</p>
          </div>
        </section>

        <section className={cn(wrap, "mt-20 lg:mt-32")}>
          <h2 className={cn(h2, "max-w-[18ch]")}>What happens when something goes wrong</h2>
          <dl className="mt-8 grid gap-x-16 md:grid-cols-2">
            {[
              ["A service stops answering", "Your photos open from the other copy. You see how many are down to their last one, and the missing copies are made again as soon as there is storage for them."],
              ["A file is damaged", `Once a week ${name} asks each service about every copy, and every day it reads a sample of them in full. A bad one is replaced.`],
              ["You want to leave a service", "Everything on it is copied to your other storage first. It can be removed once no photo counts on it."],
              ["You delete the wrong photo", "It goes to the trash, and you can bring it back from there."],
            ].map(([q, a]) => (
              <div key={q} className="border-t py-6">
                <dt className="type-wide text-xl font-semibold tracking-tight">{q}</dt>
                <dd className="mt-2 max-w-xl text-lg text-muted-foreground">{a}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="mt-20 lg:mt-32">
          <div className={wrap}>
            <h2 className={h2}>One roll, for one person or a family</h2>
          </div>
          <div tabIndex={0} role="region" aria-label="An example of a timeline, by month" className="mt-8 flex gap-[var(--wall)] overflow-x-auto pb-3 [scrollbar-width:thin] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            {MONTHS.map(([month, ids], i) => (
              <React.Fragment key={month}>
                <p className={cn("type-wide shrink-0 self-end px-5 text-2xl font-semibold tracking-tight", i === 0 && "pl-4 sm:pl-8 lg:pl-14")}>{month}</p>
                {ids.map((id) => (
                  <Photo key={id} id={id} className="h-[clamp(11rem,21vw,19rem)] w-auto max-w-none shrink-0" />
                ))}
              </React.Fragment>
            ))}
          </div>
          <div className={cn(wrap, "mt-10 grid gap-x-14 gap-y-8 md:grid-cols-3")}>
            {[
              ["A library each", "Invite people with a link. Everyone sees their own photos, and those that others share with them. The Free plan has room for six people."],
              ["Albums and links", "Fill an album together, or send it to somebody without an account, with a password if you like."],
              ["From your phone", "Use the Immich app on iPhone or Android to back up your camera roll. PixelRoll gives you a server address for it."],
            ].map(([t, d]) => (
              <div key={t}>
                <h3 className="text-xl font-semibold tracking-tight">{t}</h3>
                <p className="mt-2 text-lg text-muted-foreground">{d!.replace("PixelRoll", name)}</p>
              </div>
            ))}
          </div>
        </section>

        <section id="storage" className="mt-20 scroll-mt-6 bg-field py-16 text-field-foreground lg:mt-32 lg:py-28">
          <div className={wrap}>
            <h2 className={h2}>Bring the storage you have</h2>
            <dl className="mt-10 grid gap-x-14 gap-y-9 md:grid-cols-3">
              {STORAGE_KINDS.map((k) => (
                <div key={k.id}>
                  <dt className="type-wide text-2xl font-semibold tracking-tight">{k.title}</dt>
                  <dd className="mt-2 text-lg">
                    {k.text}
                    {k.names.length > 0 && <span className="mt-4 block text-base font-medium">{[...k.names.slice(0, k.more ? undefined : -1)].join(", ")} and {k.more ?? k.names.at(-1)}.</span>}
                  </dd>
                </div>
              ))}
            </dl>
            <p className="mt-10 max-w-3xl border-t border-field-foreground/30 pt-6 text-lg">One place means one copy. Add a second one as a backup, so that your photos are safe if the first one fails.</p>
          </div>
        </section>

        <section id="open" className={cn(wrap, "grid scroll-mt-6 gap-x-20 gap-y-14 py-20 md:grid-cols-2 lg:py-32")}>
          <div>
            <h2 className="text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">What we keep, and what we do not</h2>
            <p className="mt-4 max-w-xl text-lg text-muted-foreground">{name} keeps the index: dates, places, albums, and who may see what. The photo files stay on your storage.</p>
          </div>
          <div>
            <h2 className="text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">Open source</h2>
            <p className="mt-4 max-w-xl text-lg text-muted-foreground">
              {name} is free software under the{" "}
              <a href={license} rel="noreferrer" className="rounded underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                GNU AGPL v3
              </a>
              . Read it, change it, or run your own on a Cloudflare account.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <a href="/login?new" className={solid}>
                Create an account
              </a>
              <a href={sourceUrl} rel="noreferrer" className={line}>
                Read the source
              </a>
            </div>
          </div>
        </section>
        <div aria-hidden className="grid grid-cols-3 gap-[var(--wall)] sm:grid-cols-6">
          {["coast", "palms", "wheel", "beach", "old-bridge", "harbour"].map((id) => (
            <img key={id} src={`/wall/${id}-s.webp`} alt="" width={360} height={360} loading="lazy" className="aspect-square w-full bg-muted object-cover" />
          ))}
        </div>
      </main>

      <footer className={cn(wrap, "flex flex-wrap items-center gap-x-10 gap-y-3 py-8 text-sm text-muted-foreground")}>
        <Wordmark name={name} className="text-lg text-foreground" />
        <p className="min-w-0 flex-1 basis-80">Free software under the GNU AGPL v3. Not affiliated with or endorsed by the Immich project or the storage services named here. Photos by Carol M. Highsmith, Library of Congress.</p>
        <a href={sourceUrl} rel="noreferrer" className={cn(link, "underline")}>
          Source code
        </a>
      </footer>
    </>
  );
}
