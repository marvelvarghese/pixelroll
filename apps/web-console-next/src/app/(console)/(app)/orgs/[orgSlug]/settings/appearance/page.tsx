"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import { Moon, Sun, SunMoon } from "lucide-react";
import { useTheme } from "next-themes";
import { SettingsCard } from "@/components/settings/settings-card";
import { OrgScope } from "@/components/shell/org-scope";
import { PageHeader } from "@/components/photos/page-parts";

const LOOKS = [
  ["system", "As the device", SunMoon],
  ["light", "Light", Sun],
  ["dark", "Dark", Moon],
] as const;

export default function AppearancePage() {
  const slug = useParams<{ orgSlug: string }>()?.orgSlug ?? "";
  return <OrgScope slug={slug}>{() => <Inner />}</OrgScope>;
}

function Inner() {
  const { theme, setTheme } = useTheme();
  // What was kept is only known in the browser.
  const [here, setHere] = React.useState(false);
  React.useEffect(() => setHere(true), []);
  return (
    <div className="space-y-6">
      <PageHeader title="Appearance" />
      <SettingsCard title="Light or dark">
        <fieldset className="grid max-w-md">
          <legend className="sr-only">Light or dark</legend>
          {LOOKS.map(([id, label, Icon]) => (
            <label key={id} className="flex min-h-12 cursor-pointer items-center gap-3 rounded border-b px-1 last:border-b-0 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring">
              <Icon className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="flex-1">{label}</span>
              <input type="radio" name="look" checked={here && theme === id} onChange={() => setTheme(id)} className="h-5 w-5 accent-primary outline-none" />
            </label>
          ))}
        </fieldset>
      </SettingsCard>
    </div>
  );
}
