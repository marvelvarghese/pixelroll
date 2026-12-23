"use client";

import * as React from "react";
import { cn } from "@/lib/cn";
import Link from "next/link";
import { Button } from "./button";
import type { LucideIcon } from "lucide-react";

export interface EmptyStateProps {
  icon?: LucideIcon;
  title: string;
  description?: string;
  primaryAction?: { label: string; onClick?: () => void; href?: string };
  secondaryAction?: { label: string; onClick?: () => void; href?: string };
  className?: string;
  /** 1 where it is all there is on the page. */
  level?: 1 | 2;
}

export function EmptyState({ icon: Icon, title, description, primaryAction, secondaryAction, className, level = 2 }: EmptyStateProps) {
  const Title = level === 1 ? "h1" : "h2";
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center text-center rounded-xl bg-muted px-6 py-16",
        className,
      )}
    >
      {Icon && (
        <div className="mb-4 text-primary">
          <Icon className="h-8 w-8" strokeWidth={1.75} aria-hidden />
        </div>
      )}
      <Title className="text-xl font-semibold tracking-tight">{title}</Title>
      {description && <p className="mt-2 max-w-md text-sm text-muted-foreground">{description}</p>}
      {(primaryAction || secondaryAction) && (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          {primaryAction &&
            (primaryAction.href ? (
              <Button asChild>
                <Link href={primaryAction.href}>{primaryAction.label}</Link>
              </Button>
            ) : (
              <Button onClick={primaryAction.onClick}>{primaryAction.label}</Button>
            ))}
          {secondaryAction &&
            (secondaryAction.href ? (
              <Button asChild variant="outline">
                <Link href={secondaryAction.href}>{secondaryAction.label}</Link>
              </Button>
            ) : (
              <Button variant="outline" onClick={secondaryAction.onClick}>
                {secondaryAction.label}
              </Button>
            ))}
        </div>
      )}
    </div>
  );
}
