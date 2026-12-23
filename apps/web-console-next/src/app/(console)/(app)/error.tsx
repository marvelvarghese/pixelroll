"use client";

import * as React from "react";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Segment error boundary for the authenticated app. Turns an unhandled
 * client-side exception on any page into a recoverable card (instead of the
 * bare "Application error" white-screen), and — crucially — gives an escape
 * back to the org picker so a single bad org/page can't trap the user.
 */
export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  React.useEffect(() => {
    // Surface for diagnostics; the boundary already prevents the crash.
    console.error("App segment error:", error);
  }, [error]);

  return (
    <div className="grid min-h-[60vh] place-items-center px-4">
      <div className="w-full max-w-md space-y-4 text-center">
        <div className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-destructive/10 text-destructive-text">
          <AlertTriangle className="h-5 w-5" />
        </div>
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold leading-tight tracking-tight sm:text-3xl">Something went wrong</h1>
          <p className="text-sm text-muted-foreground">
            This page stopped working. Your photos are not affected. Try again, or go back to the start.
          </p>
          {error.digest && (
            <p className="pt-1 font-mono text-xs text-muted-foreground">ref: {error.digest}</p>
          )}
        </div>
        <div className="flex items-center justify-center gap-2">
          <Button variant="outline" onClick={() => reset()}>
            Try again
          </Button>
          <Button onClick={() => window.location.assign("/")}>Go to the start</Button>
        </div>
      </div>
    </div>
  );
}
