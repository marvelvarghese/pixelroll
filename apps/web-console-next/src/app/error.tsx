"use client";

import * as React from "react";
import { buttonVariants } from "@/components/ui/button";

/** For errors that escape the console's own boundary. Inside the root layout, so the look is there. */
export default function RootError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  React.useEffect(() => {
    console.error("Root error boundary:", error);
  }, [error]);
  return (
    <main className="grid min-h-dvh place-items-center px-4">
      <div className="w-full max-w-md space-y-5">
        <h1 className="text-3xl font-semibold leading-tight tracking-tight">Something went wrong</h1>
        <p className="text-muted-foreground">This page stopped working. Your photos are not affected. Try again, or go back to the start.</p>
        {error.digest && <p className="font-mono text-xs text-muted-foreground">ref: {error.digest}</p>}
        <div className="flex flex-wrap gap-3">
          <button type="button" onClick={() => reset()} className={buttonVariants()}>
            Try again
          </button>
          <a href="/" className={buttonVariants({ variant: "outline" })}>
            Go to the start
          </a>
        </div>
      </div>
    </main>
  );
}
