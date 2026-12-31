"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import { ZoomIn, ZoomOut } from "lucide-react";
import { SettingsCard } from "@/components/settings/settings-card";
import { OrgScope } from "@/components/shell/org-scope";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { fitOf, isNarrow, SIZES } from "@/components/photos/grid-layout";
import { SortBy } from "@/components/photos/look-card";
import { PageHeader } from "@/components/photos/page-parts";
import { setSize, setWall, sizeOf, useWall } from "@/components/photos/wall";

export default function PhotosSettingsPage() {
  const slug = useParams<{ orgSlug: string }>()?.orgSlug ?? "";
  return <OrgScope slug={slug}>{() => <Inner />}</OrgScope>;
}

/** The same choices as on the photos themselves: the pinch, the card from the left and the View menu. */
function Inner() {
  const wall = useWall();
  // How many go across depends on the room there is.
  const box = React.useRef<HTMLDivElement>(null);
  const [width, setWidth] = React.useState(0);
  React.useEffect(() => {
    const el = box.current;
    if (!el) return;
    const o = new ResizeObserver(() => setWidth(el.clientWidth));
    o.observe(el);
    return () => o.disconnect();
  }, []);
  const narrow = isNarrow(width || 716);
  const size = sizeOf(wall, narrow);
  const { columns } = fitOf(width || 716, size);
  return (
    <div ref={box} className="space-y-6">
      <PageHeader title="Photos" description="Kept in this browser. Your other devices have their own." />
      <SettingsCard title="Size">
        <div className="flex max-w-md items-center gap-3">
          <ZoomOut className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
          <input type="range" min={0} max={SIZES - 1} step={1} value={SIZES - 1 - size} onChange={(e) => setSize(narrow, SIZES - 1 - Number(e.target.value))} aria-label="Size of photos" aria-valuetext={`${columns} across`} className="h-11 w-full accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
          <ZoomIn className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
        </div>
        <p className="text-sm text-muted-foreground">
          {columns === 1 ? "One photo" : `${columns} photos`} across on this screen
        </p>
      </SettingsCard>
      <SettingsCard title="Sort by">
        <SortBy className="max-w-md [&>p]:px-0 [&>p]:text-sm" label="Newest at the" />
      </SettingsCard>
      <SettingsCard title="Names of months">
        <div className="flex min-h-11 max-w-md items-center justify-between gap-4">
          <Label htmlFor="names">Show each month under its name</Label>
          <Switch id="names" checked={wall.names} onCheckedChange={(on) => setWall({ names: on })} />
        </div>
      </SettingsCard>
    </div>
  );
}
