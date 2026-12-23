import type { Metadata, Viewport } from "next";
import "../styles/globals.css";
import { sans, sansExt } from "./fonts";
import { headers } from "next/headers";
import { rememberRequestHost, resolveAppConfig, type AppConfig } from "@/lib/app-config";

// The product's identity for this request, from the Worker's `vars` (OpenNext
// copies them into process.env per request), falling back to the compiled-in
// defaults (saas-console-artifact CA1); the deploy environment falls back to
// the one the host names (CA2). Server only: the client receives it through
// <Providers config>.
async function requestConfig(): Promise<AppConfig> {
  const host = (await headers()).get("host");
  rememberRequestHost(host);
  return resolveAppConfig(process.env, undefined, host);
}

export async function generateMetadata(): Promise<Metadata> {
  const config = await requestConfig();
  return {
    title: config.productName,
    description: config.productDescription,
    manifest: "/manifest.webmanifest",
    // Only the landing page is for search engines; it says so itself.
    robots: { index: false, follow: false },
    appleWebApp: {
      capable: true,
      title: config.productName,
      statusBarStyle: "black-translucent",
    },
  };
}

// `viewport-fit=cover` enables `env(safe-area-inset-*)` on notched devices;
// theme-color tints the mobile browser chrome to match light/dark surfaces.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#000000" },
  ],
};

// The product's name comes from the request, so nothing is rendered ahead of
// it. (The console's own providers are client-only and would trip a static
// export besides: see (console)/layout.tsx.)
export const dynamic = "force-dynamic";

/**
 * Before anything is painted: the theme this browser chose, or the system's.
 * next-themes does the same in the console; pages outside it have only this.
 * `__name` is esbuild's `keepNames` helper, which the inline script of
 * next-themes refers to in the @opennextjs/cloudflare build and no browser has.
 */
const BEFORE_PAINT = `globalThis.__name=globalThis.__name||function(t){return t};try{var t=localStorage.getItem("theme");if(t!=="light"&&t!=="dark")t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";document.documentElement.classList.add(t);document.documentElement.style.colorScheme=t}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${sansExt.variable}`} suppressHydrationWarning>
      <body className="min-h-screen bg-background text-foreground antialiased">
        <script dangerouslySetInnerHTML={{ __html: BEFORE_PAINT }} />
        {children}
      </body>
    </html>
  );
}
