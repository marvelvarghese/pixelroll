"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { OAuthProviderInfo } from "@saas/contracts/auth";
import { ArriveFrame } from "@/components/account/arrive-frame";
import { PROVIDER_ICONS } from "@/components/account/provider-icons";
import { Field, Notice } from "@/components/photos/page-parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";
import { createClient, wrap } from "@/lib/api";
import { appConfig } from "@/lib/app-config";
import { keptInvitation } from "@/lib/invitation-link";
import { resolvePostAuthDestination } from "@/lib/last-org";
import { usePageTitle } from "@/lib/page-title";
import { useSession } from "@/lib/session";

const EMAIL = /^\S+@\S+\.\S+$/;
const quiet = "min-h-9 rounded text-sm font-medium underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * Coming back, and with `?new` signing up: other words, the same steps. The API
 * does not say before the code is entered whether an address has an account, so
 * this page does not pretend to know.
 */
export default function LoginPage() {
  const router = useRouter();
  const { client, target, availableTargets, setTarget, setToken, isLocked } = useSession();
  const { toast } = useToast();
  const testing = target.name !== "prod";
  const isNew = useSearchParams().get("new") !== null;
  const [stage, setStage] = React.useState<"email" | "code">("email");
  const [email, setEmail] = React.useState("");
  const [sent, setSent] = React.useState<{ challengeId: string; debug: string | null } | null>(null);
  const [code, setCode] = React.useState("");
  const [wrong, setWrong] = React.useState<string | null>(null);
  const [said, setSaid] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [tokenInput, setTokenInput] = React.useState("");
  const [invited, setInvited] = React.useState(false);
  const [oauthProviders, setOauthProviders] = React.useState<OAuthProviderInfo[]>([]);
  const heading = React.useRef<HTMLHeadingElement>(null);
  const name = appConfig().productName;
  usePageTitle(isNew ? "Create your account" : "Sign in");
  React.useEffect(() => setInvited(keptInvitation() !== null), []);

  // Discover configured OAuth providers so we only render buttons that work.
  React.useEffect(() => {
    let cancelled = false;
    void wrap(() => client.auth.listOAuthProviders()).then((r) => {
      if (!cancelled && r.ok) setOauthProviders(r.data.providers);
    });
    return () => {
      cancelled = true;
    };
  }, [client]);

  const startOAuth = (providerId: string) => {
    window.location.href = client.auth.oauthStartUrl(providerId, `${window.location.origin}/auth/callback`);
  };

  const goTo = (next: "email" | "code") => {
    setStage(next);
    setWrong(null);
    setSaid("");
    setCode("");
  };
  const send = async (again: boolean) => {
    const to = email.trim();
    if (!to) return setWrong("Enter your email address.");
    if (!EMAIL.test(to)) return setWrong("That address is not complete. It should look like name@example.com.");
    setBusy(true);
    setWrong(null);
    setSaid("");
    const r = await wrap(() => client.auth.loginStart({ email: to }));
    setBusy(false);
    if (!r.ok) return setWrong(r.error.message);
    setSent({ challengeId: r.data.challengeId, debug: r.data.delivery.code ?? null });
    if (again) {
      setCode("");
      setSaid("We sent another code. Use the newest one.");
    } else goTo("code");
  };
  const enter = async (token: string, done: string) => {
    setToken(token);
    toast({ kind: "success", title: done });
    router.push(await resolvePostAuthDestination(createClient(target, token)));
  };
  const complete = async () => {
    if (!sent) return;
    if (code.trim().length < 4) return setWrong("Enter the code from the email.");
    setBusy(true);
    setWrong(null);
    const r = await wrap(() => client.auth.loginComplete({ challengeId: sent.challengeId, code: code.trim() }));
    if (!r.ok) {
      setBusy(false);
      return setWrong(r.error.message);
    }
    await enter(r.data.token, "Signed in");
  };

  const byEmail =
    stage === "email" ? (
      <form
        noValidate
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void send(false);
        }}
      >
        <Field id="email" label="Email address" error={wrong ?? undefined}>
          {(p) => <Input {...p} type="email" autoComplete="email" inputMode="email" className="sm:h-11" value={email} onChange={(e) => setEmail(e.target.value)} />}
        </Field>
        <Button type="submit" loading={busy} className="h-12 w-full text-base">
          Email me a code
        </Button>
      </form>
    ) : (
      <form
        noValidate
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void complete();
        }}
      >
        <Field id="code" label="Code from the email" error={wrong ?? undefined}>
          {(p) => <Input {...p} autoFocus autoComplete="one-time-code" inputMode="numeric" className="h-14 text-2xl tabular-nums tracking-[0.25em] sm:h-14 sm:text-2xl" value={code} onChange={(e) => setCode(e.target.value)} />}
        </Field>
        {sent?.debug && (
          <p className="text-sm text-muted-foreground">
            Code for testing: <code className="font-mono">{sent.debug}</code>
          </p>
        )}
        <Button type="submit" loading={busy} className="h-12 w-full text-base">
          Sign in
        </Button>
        <div className="flex flex-wrap gap-x-5">
          <button type="button" className={quiet} disabled={busy} onClick={() => void send(true)}>
            Send another code
          </button>
          <button
            type="button"
            className={quiet}
            onClick={() => {
              goTo("email");
              heading.current?.focus();
            }}
          >
            Use another address
          </button>
        </div>
        <p role="status" className="text-sm font-medium text-success-text empty:hidden">
          {said}
        </p>
      </form>
    );

  return (
    <ArriveFrame>
      <div className="space-y-6">
        <header className="space-y-3">
          <h1 ref={heading} tabIndex={-1} className="text-3xl font-semibold leading-tight tracking-tight outline-none sm:text-4xl">
            {stage === "code" ? "Enter the code we sent you" : isNew ? "Create your account" : "Sign in"}
          </h1>
          <p className="text-muted-foreground">
            {stage === "code" ? (
              <>
                It went to <strong className="break-words font-semibold text-foreground">{email.trim()}</strong>. {isNew ? "If you already have an account, it signs you in." : "If you are new here, it makes your account."}
              </>
            ) : isNew ? (
              "We send a code to your email. There is no password to remember."
            ) : (
              "We send a code to the email you signed up with."
            )}
          </p>
        </header>
        {invited && <Notice title="An invitation is waiting for you">Once you are signed in you see who it is from, and can say yes or no.</Notice>}

        {stage === "email" && oauthProviders.length > 0 && (
          <div className="space-y-2.5">
            {oauthProviders.map((p) => (
              <Button key={p.id} variant="outline" className="h-12 w-full text-base" onClick={() => startOAuth(p.id)}>
                {PROVIDER_ICONS[p.id] ?? null}
                Continue with {p.displayName}
              </Button>
            ))}
            <p className="flex items-center gap-4 pt-2 text-sm text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">or use your email</p>
          </div>
        )}

        {testing && stage === "email" ? (
          <Tabs defaultValue="email" className="w-full">
            {/* A token by hand is for whoever tests; nobody else has one. */}
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="email">Email code</TabsTrigger>
              <TabsTrigger value="token">Bearer token</TabsTrigger>
            </TabsList>
            <TabsContent value="email">{byEmail}</TabsContent>
            <TabsContent value="token">
              <form
                noValidate
                className="space-y-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (tokenInput) void enter(tokenInput, "Token set");
                }}
              >
                <Field id="bearer" label="Bearer token" hint="Kept in this browser only.">
                  {(p) => <Input {...p} type="password" className="sm:h-11" value={tokenInput} onChange={(e) => setTokenInput(e.target.value)} />}
                </Field>
                <Button type="submit" className="h-12 w-full text-base" disabled={!tokenInput}>
                  Sign in with this token
                </Button>
              </form>
            </TabsContent>
          </Tabs>
        ) : (
          byEmail
        )}

        {stage === "email" && (
          <p className="text-sm">
            {isNew ? "Already have an account?" : `New to ${name}?`}{" "}
            <button type="button" className={quiet} onClick={() => router.replace(isNew ? "/login" : "/login?new")}>
              {isNew ? "Sign in" : "Create an account"}
            </button>
          </p>
        )}

        {testing && !isLocked && availableTargets.length > 1 && (
          <div className="space-y-1.5 border-t pt-4">
            <Label>API target</Label>
            <div className="flex flex-wrap gap-2">
              {availableTargets.map((t) => (
                <Button key={t.name} size="sm" variant={t.name === target.name ? "default" : "outline"} aria-pressed={t.name === target.name} onClick={() => setTarget(t)}>
                  {t.name}
                </Button>
              ))}
            </div>
          </div>
        )}
        <p className="text-sm text-muted-foreground">By signing in you agree to the Acceptable Use Policy.{testing && ` This is ${target.name}.`}</p>
      </div>
    </ArriveFrame>
  );
}
