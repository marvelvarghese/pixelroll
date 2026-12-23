"use client";

/** What went wrong, or what was done. */
export function Notice({ error, done }: { error: string | null; done?: string | null }) {
  return (
    <>
      {error && (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm">
          {error}
        </div>
      )}
      {done && !error && (
        <div role="status" className="rounded-md border border-success/40 bg-success/10 px-4 py-3 text-sm">
          {done}
        </div>
      )}
    </>
  );
}
