"use client";

import { initials } from "@/components/account/profile";
import { wrap } from "@/lib/api";
import { cn } from "@/lib/cn";
import { qk, useApiQuery } from "@/lib/query";
import { useSession } from "@/lib/session";

/** The person signed in, by their first letters. What it stands for is said beside it. */
export function AccountPicture({ className }: { className?: string }) {
  const { client } = useSession();
  const user = useApiQuery(qk.profile(), () => wrap(async () => (await client.auth.getProfile()).user)).data;
  return (
    <span aria-hidden className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary text-sm font-semibold text-primary-foreground", className)}>
      {user ? initials(user.displayName ?? null, user.email) : ""}
    </span>
  );
}
