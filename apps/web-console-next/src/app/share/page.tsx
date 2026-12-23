import type { Metadata } from "next";
import { SharedPage } from "@/components/photos/shared-page";

// Outside the signed-in pages: whoever has the link needs no account. The key
// is after the # of the address, so it is in no server's log; and the page
// says nothing of where it is to the places it links to.
export const metadata: Metadata = { title: "Shared photos", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function Page() {
  return <SharedPage />;
}
