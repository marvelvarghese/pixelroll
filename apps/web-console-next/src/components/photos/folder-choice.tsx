"use client";

import * as React from "react";
import Link from "next/link";
import type { HomeAgent } from "@saas/contracts/agents";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { agentsPath, folderChoices } from "./agents";
import { ChoiceCards, LoadError, Notice } from "./page-parts";

/** Which folder of which computer; or what is missing before one can be chosen. */
export function FolderChoice({ agents, slug, value, onChange }: { agents: { data: HomeAgent[] | null; error: { code: string; message: string } | null; reload: () => void }; slug: string; value: string; onChange: (v: string) => void }) {
  if (agents.error && !agents.data) return <LoadError what="your computers" error={agents.error} onRetry={agents.reload} />;
  if (!agents.data) return <Skeleton className="h-24 w-full rounded-md" />;
  const choices = folderChoices(agents.data);
  if (choices.length === 0) {
    const none = agents.data.length === 0;
    return (
      <Notice
        title={none ? "Pair a computer first" : "No folder is offered yet"}
        action={
          <Button asChild variant="outline" size="sm">
            <Link href={agentsPath(slug)}>Open Agents</Link>
          </Button>
        }
      >
        {none ? "PixelRoll reaches a folder at home through a small program that you run there." : "At the computer, say which folder PixelRoll may use: pixelroll-agent folder add photos /srv/photos"}
      </Notice>
    );
  }
  return <ChoiceCards legend="Folder" name="home-folder" value={value} onChange={onChange} choices={choices} />;
}
