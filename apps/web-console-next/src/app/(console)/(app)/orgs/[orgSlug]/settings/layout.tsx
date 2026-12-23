import * as React from "react";
import { SettingsRail } from "@/components/shell/sidebar";
import { SettingsMobileSwitcher } from "@/components/settings/settings-mobile-switcher";

/**
 * Settings: its pages beside the one that is open, and on a phone a choice of
 * them above it.
 */
export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="md:flex md:gap-10">
      <SettingsRail />
      <div className="w-full min-w-0 max-w-3xl">
        <SettingsMobileSwitcher />
        {children}
      </div>
    </div>
  );
}
