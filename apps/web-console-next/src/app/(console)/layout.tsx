import { headers } from "next/headers";
import { rememberRequestHost, resolveAppConfig } from "@/lib/app-config";
import { Providers } from "../providers";

/**
 * Everything but the landing page: what needs a session, the query cache, the
 * command palette and toasts. The landing page is outside, so that a visitor
 * does not download them.
 */
export default async function ConsoleLayout({ children }: { children: React.ReactNode }) {
  const host = (await headers()).get("host");
  rememberRequestHost(host);
  return <Providers config={resolveAppConfig(process.env, undefined, host)}>{children}</Providers>;
}
