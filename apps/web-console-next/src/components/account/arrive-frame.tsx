"use client";

import * as React from "react";
import { Wordmark } from "@/components/brand";
import { SourceFooter } from "@/components/shell/source-footer";
import { WALL_PICTURES } from "@/components/site/pictures";
import { appConfig } from "@/lib/app-config";

/**
 * Where people come in: signing in, first steps, an invitation. The words stand
 * in a wall of photos, on a phone under a row of it. The photos are decoration
 * and say nothing to a screen reader.
 */
export function ArriveFrame({ children, aside }: { children: React.ReactNode; aside?: React.ReactNode }) {
  const many = Array.from({ length: 64 }, (_, i) => WALL_PICTURES[(i * 5) % WALL_PICTURES.length]!);
  return (
    <div className="relative min-h-dvh lg:grid lg:grid-cols-8 lg:gap-x-[var(--wall)]">
      <div aria-hidden className="grid h-[25vw] grid-cols-4 gap-[var(--wall)] overflow-hidden sm:h-[12vw] sm:grid-cols-8 lg:fixed lg:inset-0 lg:h-auto lg:auto-rows-[12.5vw]">
        {many.map((p, i) => (
          <img key={i} src={`/wall/${p.id}-s.webp`} alt="" width={360} height={360} className={i > 7 ? "hidden aspect-square h-full w-full bg-muted object-cover lg:block" : i > 3 ? "hidden aspect-square h-full w-full bg-muted object-cover sm:block" : "aspect-square h-full w-full bg-muted object-cover"} />
        ))}
      </div>
      <main className="relative flex min-h-0 flex-col justify-center bg-background px-4 pb-10 pt-6 sm:px-10 lg:col-span-4 lg:col-start-3 lg:min-h-dvh lg:py-12">
        <div className="mx-auto w-full max-w-lg">
          <div className="mb-8 flex items-center justify-between gap-4">
            <a href="/" className="rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <Wordmark name={appConfig().productName} />
            </a>
            {aside}
          </div>
          {children}
          <SourceFooter className="mt-8" />
        </div>
      </main>
    </div>
  );
}

/** What this step is, and a line or two about it. */
export function ArriveTitle({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <h1 className="text-balance text-3xl font-semibold leading-tight tracking-tight sm:text-4xl [overflow-wrap:anywhere]">{title}</h1>
      {children && <p className="text-muted-foreground">{children}</p>}
    </div>
  );
}
