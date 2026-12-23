import type { Metadata } from "next";
import { headers } from "next/headers";
import { GoOn } from "@/components/site/go-on";
import { Landing } from "@/components/site/landing";
import { rememberRequestHost, resolveAppConfig } from "@/lib/app-config";
import { orgHomePath } from "@/lib/solo-mode";

async function request() {
  const host = (await headers()).get("host");
  rememberRequestHost(host);
  return { host: host ?? "localhost", config: resolveAppConfig(process.env, undefined, host) };
}

export async function generateMetadata(): Promise<Metadata> {
  const { host, config } = await request();
  const title = `${config.productName}: your photos, on storage that is yours`;
  const description = "One timeline for your photos, with the files on storage you own. Add a second place and every photo is kept in both, checked every week and repaired. Open source.";
  return {
    metadataBase: new URL(`${/^(localhost|127\.)/.test(host) ? "http" : "https"}://${host}`),
    title,
    description,
    alternates: { canonical: "/" },
    robots: { index: true, follow: true },
    openGraph: { type: "website", siteName: config.productName, title, description, url: "/", images: [{ url: "/preview.jpg", width: 1200, height: 630, alt: "A wall of photos: a pier, a carousel, a balloon and a lighthouse" }] },
    twitter: { card: "summary_large_image", title, description, images: ["/preview.jpg"] },
  };
}

/**
 * What a visitor sees (PXD-3). It comes whole from the server and reads without
 * script. The session is in the browser's storage, so only the browser knows
 * whether somebody is signed in: it looks before it paints, and goes on.
 */
export default async function Page() {
  const { config } = await request();
  const at = { tokenKey: `${config.storagePrefix}.token`, lastOrgKey: `${config.storagePrefix}.last-org`, home: orgHomePath("*") };
  const script = `try{var c=${JSON.stringify(at).replace(/</g, "\\u003c")};if(localStorage.getItem(c.tokenKey)){document.documentElement.style.visibility="hidden";var s=localStorage.getItem(c.lastOrgKey);location.replace(s?c.home.replace("*",encodeURIComponent(s)):"/onboarding")}}catch(e){}`;
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: script }} />
      <GoOn {...at} />
      <Landing name={config.productName} sourceUrl={config.sourceUrl} />
    </>
  );
}
