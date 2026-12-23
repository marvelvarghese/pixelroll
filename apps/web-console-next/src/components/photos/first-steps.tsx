"use client";

import * as React from "react";
import Link from "next/link";
import { Check, HardDrive, ImagePlus, Smartphone, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { appConfig } from "@/lib/app-config";
import type { Step, StepId } from "./home";

const STEPS: Record<StepId, { icon: LucideIcon; title: string; action: string; path: string }> = {
  storage: { icon: HardDrive, title: "Storage", action: "Choose storage", path: "storage/new" },
  photos: { icon: ImagePlus, title: "Photos", action: "Add photos", path: "photos" },
  phone: { icon: Smartphone, title: "Phone", action: "Show me how", path: "immich" },
};

/** Which steps somebody put away, in this browser (design §5.3). */
const key = (orgId: string) => `${appConfig().storagePrefix}.steps.${orgId}`;
const IDS: StepId[] = ["storage", "photos", "phone"];
export function useSkipped(orgId: string) {
  const [skipped, setSkipped] = React.useState<ReadonlySet<StepId>>(new Set());
  React.useEffect(() => {
    try {
      const kept = (window.localStorage.getItem(key(orgId)) ?? "").split(",");
      setSkipped(new Set(IDS.filter((i) => kept.includes(i))));
    } catch {
      /* they show again */
    }
  }, [orgId]);
  const set = (next: ReadonlySet<StepId>) => {
    setSkipped(next);
    try {
      window.localStorage.setItem(key(orgId), [...next].join(","));
    } catch {
      /* they show again */
    }
  };
  return {
    skipped,
    toggle: (id: StepId) => {
      const next = new Set(skipped);
      if (!next.delete(id)) next.add(id);
      set(next);
    },
    all: () => set(new Set(IDS)),
  };
}

/** Storage, photos, phone: what is done says so by itself, and each can be skipped. `onAdd` picks files at once. */
export function FirstSteps({ slug, steps, skipped, onSkip, manage, onAdd, level: Heading = "h2" }: { slug: string; steps: Step[]; skipped: ReadonlySet<StepId>; onSkip: (id: StepId) => void; manage: boolean; onAdd?: (() => void) | undefined; level?: "h2" | "h3" }) {
  const next = steps.find((s) => s.done !== true && !s.waits && !skipped.has(s.id))?.id;
  return (
    <ol className="divide-y">
      {steps.map((s) => {
        const { icon: Icon, title, action, path } = STEPS[s.id];
        const off = skipped.has(s.id) && s.done !== true;
        // Storage and Immich servers are for whoever runs the workspace.
        const theirs = s.id !== "photos" && !manage;
        return (
          <li key={s.id} className="flex items-center gap-4 py-3">
            <span aria-hidden className={cn("grid h-7 w-7 shrink-0 place-items-center", s.done ? "rounded-full bg-primary text-primary-foreground" : "text-primary", off && "text-muted-foreground")}>
              {s.done ? <Check className="h-4 w-4" strokeWidth={3} /> : <Icon className="h-6 w-6" />}
            </span>
            <div className="flex min-h-10 min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-1">
              <Heading className="text-lg font-semibold leading-tight tracking-tight">
                {title}
                {s.done && <span className="sr-only">: done</span>}
              </Heading>
              {!s.done && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                  {!off && (s.waits ? <p className="text-muted-foreground">After storage</p> : theirs ? <p className="font-medium">Ask an owner or admin</p> : s.id === "photos" && onAdd ? <Button variant={next === s.id ? "default" : "outline"} onClick={onAdd}>{action}</Button> : <Button asChild variant={next === s.id ? "default" : "outline"}><Link href={`/orgs/${slug}/${path}`}>{action}</Link></Button>)}
                  <button type="button" onClick={() => onSkip(s.id)} className="min-h-9 rounded font-medium underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    {off ? "Undo skip" : "Skip"}
                    <span className="sr-only">: {title.toLowerCase()}</span>
                  </button>
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
