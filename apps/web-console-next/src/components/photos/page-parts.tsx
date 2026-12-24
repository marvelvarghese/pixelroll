"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AlertTriangle, CheckCircle2, Info, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { usePageTitle } from "@/lib/page-title";
import { loadProblem } from "./problems";
import type { SectionTab } from "./tabs";

// What the Photos and Storage pages are put together from.

export function PageHeader({ title, description, children }: { title: string; description?: React.ReactNode; children?: React.ReactNode }) {
  usePageTitle(title);
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
      <div className={cn("min-w-0 flex-1", description ? "basis-72" : "basis-32")}>
        <h1 className="break-words text-2xl font-semibold leading-tight tracking-tight sm:text-3xl">{title}</h1>
        {description && <p className="mt-1 max-w-2xl break-words text-sm text-muted-foreground">{description}</p>}
      </div>
      {children && <div className="flex flex-wrap gap-2">{children}</div>}
    </div>
  );
}

export type Tone = "info" | "success" | "warning" | "error";
const NOTICE: Record<Tone, { box: string; icon: typeof Info; mark: string }> = {
  info: { box: "border-transparent bg-muted", icon: Info, mark: "text-muted-foreground" },
  success: { box: "border-transparent bg-success/10", icon: CheckCircle2, mark: "text-success-text" },
  warning: { box: "border-transparent bg-warning/15", icon: AlertTriangle, mark: "text-warning-text" },
  error: { box: "border-transparent bg-destructive/10", icon: XCircle, mark: "text-destructive-text" },
};

/** Something to know. An error or a warning that comes up while the page is open is read out at once. */
export function Notice({ tone = "info", title, children, action, live = tone === "error" || tone === "success", className }: { tone?: Tone; title?: string; children?: React.ReactNode; action?: React.ReactNode; live?: boolean; className?: string }) {
  const { box, icon: Icon, mark } = NOTICE[tone];
  return (
    <div {...(live ? { role: tone === "error" ? "alert" : "status" } : {})} className={cn("flex flex-wrap items-start gap-x-4 gap-y-3 rounded-lg border px-4 py-3 text-sm", box, className)}>
      <div className="flex min-w-0 flex-1 basis-64 gap-3">
        <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", mark)} aria-hidden />
        <div className="min-w-0 space-y-1 break-words">
          {title && <p className="font-medium">{title}</p>}
          {children && <div>{children}</div>}
        </div>
      </div>
      {action}
    </div>
  );
}

/** In place of what could not be read. With `stale`, what is on the page is from before. */
export function LoadError({ what, error, onRetry, stale = false }: { what: string; error: { code: string; message: string }; onRetry: () => void; stale?: boolean }) {
  const p = loadProblem(error, what);
  return (
    <Notice
      tone={stale ? "warning" : "error"}
      title={stale ? `Could not refresh ${what}` : p.title}
      action={
        p.retry && (
          <Button variant="outline" size="sm" onClick={onRetry}>
            Try again
          </Button>
        )
      }
    >
      {stale ? "This is how it was a moment ago." : p.text}
    </Notice>
  );
}

/** How full something is. The words beside it say the same. */
export function Meter({ share, label, tone }: { share: number; label: string; tone?: "primary" | "warning" | "destructive" }) {
  const at = Math.round(share * 100);
  const color = tone ?? (share > 0.95 ? "destructive" : share > 0.9 ? "warning" : "primary");
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={at} aria-valuetext={`${at}%`} className="h-1.5 overflow-hidden rounded-full bg-border">
      <div className={cn("h-full rounded-full", { primary: "bg-primary", warning: "bg-warning", destructive: "bg-destructive" }[color])} style={{ width: `${share > 0 ? Math.max(share * 100, 1) : 0}%` }} />
    </div>
  );
}

/** The pages of one area, as links. Scrolls sideways where they do not fit. */
export function SectionTabs({ label, tabs }: { label: string; tabs: SectionTab[] }) {
  const pathname = usePathname() ?? "";
  const active = tabs.filter((t) => pathname === t.href || (!t.exact && pathname.startsWith(`${t.href}/`))).sort((a, b) => b.href.length - a.href.length)[0];
  const here = React.useRef<HTMLAnchorElement>(null);
  const box = React.useRef<HTMLElement>(null);
  React.useEffect(() => {
    // Sideways only: the page itself stays where it is.
    if (box.current && here.current) box.current.scrollLeft = here.current.offsetLeft - (box.current.clientWidth - here.current.offsetWidth) / 2;
  }, [active?.href]);
  return (
    <nav ref={box} aria-label={label} className="-mx-4 overflow-x-auto border-b px-4 [scrollbar-width:none] md:mx-0 md:px-0">
      <ul className="flex gap-1">
        {tabs.map((t) => (
          <li key={t.href}>
            <Link
              ref={t === active ? here : undefined}
              href={t.href}
              aria-current={t === active ? "page" : undefined}
              className={cn(
                "flex min-h-11 items-center whitespace-nowrap border-b-2 px-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:min-h-10",
                t === active ? "border-primary font-medium" : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {t.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export interface Choice<T extends string> {
  value: T;
  label: string;
  help: string;
  /** Why it cannot be chosen now. */
  disabled?: boolean;
}

/** One of a few, each with what it means. */
export function ChoiceCards<T extends string>({ legend, name, value, choices, onChange, hint }: { legend: string; name: string; value: T | null; choices: Choice<T>[]; onChange: (v: T) => void; hint?: string }) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{legend}</legend>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {choices.map((c) => (
        <label
          key={c.value}
          className={cn(
            "flex cursor-pointer gap-3 rounded-lg border p-3 text-sm transition-colors has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
            c.disabled ? "cursor-not-allowed opacity-60" : "hover:bg-accent/50",
          )}
        >
          <input type="radio" className="mt-0.5 h-4 w-4 shrink-0 accent-[hsl(var(--primary))] focus-visible:outline-none" name={name} value={c.value} checked={value === c.value} disabled={c.disabled} onChange={() => onChange(c.value)} />
          <span className="min-w-0">
            <span className="block font-medium">{c.label}</span>
            {c.help && <span className={cn("text-muted-foreground", c.disabled || value === c.value ? "block" : "sr-only")}>{c.help}</span>}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** What only some want to read, a press away. */
export function More({ label = "Learn more", children }: { label?: string; children: React.ReactNode }) {
  return (
    <details className="text-sm">
      <summary className="inline-flex min-h-6 cursor-pointer list-none rounded underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">{label}</summary>
      <div className="mt-3">{children}</div>
    </details>
  );
}

/** A form's field with its words, what is wrong with it, and both tied to the input. */
export function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: React.ReactNode; error?: string | undefined; children: (props: { id: string; "aria-describedby"?: string; "aria-invalid"?: true }) => React.ReactNode }) {
  const by = [error ? `${id}-error` : null, hint ? `${id}-hint` : null].filter(Boolean).join(" ");
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-sm font-medium leading-tight">
        {label}
      </label>
      {children({ id, ...(by ? { "aria-describedby": by } : {}), ...(error ? { "aria-invalid": true as const } : {}) })}
      {error && (
        <p id={`${id}-error`} className="text-xs font-medium text-destructive-text">
          {error}
        </p>
      )}
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}
