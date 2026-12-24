"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArriveFrame, ArriveTitle } from "@/components/account/arrive-frame";
import { Button } from "@/components/ui/button";
import { wrap } from "@/lib/api";
import { appConfig } from "@/lib/app-config";
import { usePageTitle } from "@/lib/page-title";
import { useSession } from "@/lib/session";

/**
 * How to delete an account, for anybody, and where whoever did it arrives. The
 * app and its page in a store link here. Where accounts cannot be deleted yet
 * the API has no such route, and this page says so.
 */
export default function DeleteAccountInfoPage() {
  const { client, token, setToken } = useSession();
  const done = useSearchParams().get("done") !== null;
  const [off, setOff] = React.useState(false);
  /** Known only in the browser, after the first picture of the page. */
  const [signedIn, setSignedIn] = React.useState(false);
  React.useEffect(() => setSignedIn(token !== null), [token]);
  const name = appConfig().productName;
  usePageTitle(done ? "Account deleted" : "Delete your account");
  React.useEffect(() => {
    let here = true;
    // Only a session that is really over: anybody can follow a link to here.
    if (done) {
      if (token) void wrap(() => client.auth.getSession()).then((r) => here && !r.ok && r.error.code === "unauthenticated" && setToken(null));
      return () => {
        here = false;
      };
    }
    void wrap(() => client.auth.deletionPreview()).then((r) => here && setOff(!r.ok && r.error.code === "not_found"));
    return () => {
      here = false;
    };
  }, [client, done, token, setToken]);

  if (done)
    return (
      <ArriveFrame>
        <div className="space-y-6">
          <ArriveTitle title="Your account is closed">What was in it is being deleted now. We email you when that is done.</ArriveTitle>
          <Button asChild variant="outline" className="h-12 w-full text-base"><Link href="/">Done</Link></Button>
        </div>
      </ArriveFrame>
    );
  if (off)
    return (
      <ArriveFrame>
        <ArriveTitle title="Not possible yet">Accounts cannot be deleted here yet.</ArriveTitle>
      </ArriveFrame>
    );
  return (
    <ArriveFrame>
      <div className="space-y-6">
        <ArriveTitle title={`Delete your ${name} account`} />
        <ol className="list-decimal space-y-2 pl-5">
          <li>Sign in</li>
          <li>Open your account and choose <strong className="font-semibold">Delete account</strong></li>
          <li>Say what becomes of your photo files, and enter the code we email you</li>
        </ol>
        <div className="space-y-2 text-sm text-muted-foreground">
          <p><strong className="font-semibold text-foreground">Goes at once:</strong> your way in, shared links and your subscription. Your profile, albums, faces and settings follow, as a rule within a day.</p>
          <p><strong className="font-semibold text-foreground">Your photo files</strong> are on your own storage. They stay there unless you ask us to delete them too.</p>
          <p><strong className="font-semibold text-foreground">We keep:</strong> invoices, as the law asks; sign-ins for 90 days, without your name or address; backups for up to 30 days.</p>
        </div>
        <Button asChild className="h-12 w-full text-base"><Link href={signedIn ? "/account/delete" : "/login"}>{signedIn ? "Continue" : "Sign in"}</Link></Button>
      </div>
    </ArriveFrame>
  );
}
