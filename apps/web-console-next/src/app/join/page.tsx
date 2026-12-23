import type { Metadata } from "next";
import { JoinPage } from "@/components/photos/join-page";

export const metadata: Metadata = { title: "Join a workspace", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function Page() {
  return <JoinPage />;
}
