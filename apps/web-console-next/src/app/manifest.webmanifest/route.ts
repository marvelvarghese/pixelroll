import { appConfig } from "@/lib/app-config";

// The web app manifest, built per request from the runtime config
// (saas-console-artifact CA2) instead of a static file in public/, so a console
// built from one tree names the product it is deployed as. The root layout's
// metadata links it at /manifest.webmanifest.
export const dynamic = "force-dynamic";

export function GET(): Response {
  const config = appConfig();
  const manifest = {
    name: config.productName,
    short_name: config.productName,
    description: config.productDescription,
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#00565f",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
    ],
  };
  return new Response(JSON.stringify(manifest, null, 2), {
    headers: { "content-type": "application/manifest+json; charset=utf-8" },
  });
}
