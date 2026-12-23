"use client";

import * as React from "react";
import { SOLO_MODE, TENANT_NOUN } from "@/lib/solo-mode";
import { LoadError, PageHeader } from "@/components/photos/page-parts";
import { useParams } from "next/navigation";
import { Receipt, ExternalLink } from "lucide-react";
import { OrgScope } from "@/components/shell/org-scope";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableHeader, TableRow, TableHead, TableBody, TableCell } from "@/components/ui/table";
import { PreconditionInsight } from "@/components/precondition/insight";
import { BillingActions } from "@/components/billing/billing-actions";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useApiQuery, qk } from "@/lib/query";

export default function BillingPage() {
  const params = useParams<{ orgSlug: string }>();
  const slug = params?.orgSlug ?? "";
  return <OrgScope slug={slug}>{(org) => <Inner orgId={org.id} />}</OrgScope>;
}

function Inner({ orgId }: { orgId: string }) {
  const { client } = useSession();
  const summary = useApiQuery(qk.billingSummary(orgId), () => wrap(() => client.billing.getSummary(orgId)));
  const ents = useApiQuery(qk.entitlements(orgId), () => wrap(() => client.billing.getEntitlements(orgId)));
  const inv = useApiQuery(qk.invoices(orgId), () => wrap(() => client.billing.listInvoices(orgId)));

  return (
    <div className="space-y-6">
      <PageHeader title="Billing" description={`The plan of this ${TENANT_NOUN.toLowerCase()}, what it includes, and invoices.`} />

      {/* Plan / customer */}
      {summary.loading ? (
        <Card>
          <CardContent className="pt-6">
            <Skeleton className="h-16 w-full" />
          </CardContent>
        </Card>
      ) : summary.error ? (
        summary.error.code === "precondition_failed" ? (
          <PreconditionInsight
            error={{ code: summary.error.code, message: summary.error.message }}
            resource="billing"
          />
        ) : (
          <LoadError what="the plan" error={summary.error} onRetry={summary.reload} />
        )
      ) : summary.data ? (
        (() => {
          const plan = summary.data.plan;
          const sub = summary.data.activeSubscription;
          const paidActive =
            !!sub && (sub.status === "active" || sub.status === "trialing") && (plan?.priceAmountCents ?? 0) > 0;
          const nextCharge =
            paidActive && plan && sub?.currentPeriodEnd
              ? `${formatMoney(plan.priceAmountCents, plan.priceCurrency)} on ${formatDate(sub.currentPeriodEnd)}`
              : null;
          return (
            <Card>
              <CardHeader>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <CardTitle>{plan ? plan.name : "No active plan"}</CardTitle>
                    <CardDescription>{!plan ? "No active subscription" : plan.priceAmountCents || plan.billingInterval === "none" ? planPriceLabel(plan) : "Costs nothing."}</CardDescription>
                  </div>
                  {sub ? <Badge variant={statusVariant(sub.status)}>{sub.status}</Badge> : null}
                </div>
              </CardHeader>
              {sub && (
              <CardContent className="space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
                  <Stat label="Started" value={formatDate(sub?.currentPeriodStart ?? null)} />
                  <Stat label="Renews on" value={formatDate(sub?.currentPeriodEnd ?? null)} />
                  <Stat label="Next charge" value={nextCharge ?? "—"} />
                  <Stat
                    label="Billing contact"
                    value={summary.data.customer?.displayName ?? summary.data.customer?.email ?? "—"}
                  />
                </div>
                {nextCharge ? (
                  <p className="text-xs text-muted-foreground">
                    An estimate. Taxes are added when it is billed.
                  </p>
                ) : null}
              </CardContent>
              )}
            </Card>
          );
        })()
      ) : null}

      {/* Manage plan: upgrade checkout + customer portal */}
      {summary.loading ? (
        <Card>
          <CardContent className="pt-6">
            <Skeleton className="h-24 w-full" />
          </CardContent>
        </Card>
      ) : summary.data ? (
        <BillingActions
          orgId={orgId}
          activePlanCode={summary.data.plan?.code ?? null}
          providerManaged={!!summary.data.activeSubscription?.providerSubscriptionId}
        />
      ) : null}

      {/* Entitlements */}
      <section className="space-y-2">
        <h2 className="text-xl font-semibold tracking-tight">What the plan includes</h2>
        {ents.loading ? (
          <Skeleton className="h-32 w-full" />
        ) : ents.error ? (
          ents.error.code === "precondition_failed" ? (
            <PreconditionInsight
              error={{ code: ents.error.code, message: ents.error.message }}
              resource="entitlement"
            />
          ) : (
            <LoadError what="what the plan includes" error={ents.error} onRetry={ents.reload} />
          )
        ) : !ents.data || ents.data.entitlements.length === 0 ? (
          <EmptyState icon={Receipt} title="Nothing is listed for this plan" />
        ) : (
          <dl className="divide-y border-y text-sm">
            {ents.data.entitlements.filter((e) => entitlementLabel(e.entitlementKey) !== null).map((e) => (
              <div key={e.id} className="flex items-baseline justify-between gap-4 py-3">
                <dt className="min-w-0 break-words">{entitlementLabel(e.entitlementKey)}</dt>
                <dd className="shrink-0 font-semibold">{e.valueType === "quantity" && e.enabled ? (e.limitValue === null ? "No limit" : e.limitValue.toLocaleString("en-US")) : e.enabled ? "Yes" : "No"}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      {/* Invoices */}
      <section className="space-y-2">
        <h2 className="text-xl font-semibold tracking-tight">Invoices</h2>
        {inv.loading ? (
          <Skeleton className="h-24 w-full" />
        ) : inv.error ? (
          <LoadError what="the invoices" error={inv.error} onRetry={inv.reload} />
        ) : !inv.data || inv.data.invoices.length === 0 ? (
          <EmptyState icon={Receipt} title="No invoices" description="They show here once something has been billed." />
        ) : (
          <Card>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Number</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Due</TableHead>
                  <TableHead className="max-sm:hidden">Paid</TableHead>
                  <TableHead className="max-sm:hidden">Issued</TableHead>
                  <TableHead className="text-right">Receipt</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {inv.data.invoices.map((i) => (
                  <TableRow key={i.id}>
                    <TableCell>
                      {i.number ?? i.id.slice(0, 12)}
                      <span className="block text-xs text-muted-foreground sm:hidden">{formatDate(i.issuedAt)}</span>
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          i.status === "paid" ? "success" : i.status === "void" ? "secondary" : "warning"
                        }
                      >
                        {i.status}
                      </Badge>
                    </TableCell>
                    <TableCell>{formatMoney(i.amountDueCents, i.currency)}</TableCell>
                    <TableCell className="max-sm:hidden">{formatMoney(i.amountPaidCents, i.currency)}</TableCell>
                    <TableCell className="text-xs text-muted-foreground max-sm:hidden">{formatDate(i.issuedAt)}</TableCell>
                    <TableCell className="text-right">
                      {i.hostedUrl ? (
                        <a
                          href={i.hostedUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-h-6 items-center gap-1 font-medium underline underline-offset-4"
                        >
                          View<span className="sr-only"> receipt {i.number}</span> <ExternalLink className="h-3 w-3" aria-hidden />
                        </a>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        )}
      </section>
    </div>
  );
}

/** What a plan's line is called; null for what this profile does not have: projects and the like answer 404 at the edge. */
function entitlementLabel(key: string): string | null {
  if (key === "limit.members") return "People in the workspace";
  if (SOLO_MODE && ["limit.projects", "limit.environments", "limit.organizations", "feature.multi_org", "feature.custom_domains"].includes(key)) return null;
  const words = key.replace(/^(limit|feature)\./, "").replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="break-words font-medium">{value}</div>
    </div>
  );
}

/** Locale date, or an em dash when absent. */
function formatDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? "—"
    : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** Money from minor units, e.g. (2000, "usd") → "$20.00". */
function formatMoney(cents: number | null, currency: string): string {
  if (cents == null) return "—";
  const symbol = currency.toLowerCase() === "usd" ? "$" : `${currency.toUpperCase()} `;
  return `${symbol}${(cents / 100).toFixed(2)}`;
}

/** Plan price with interval, e.g. "$20.00 / month". Free/contact tiers read plainly. */
function planPriceLabel(plan: { priceAmountCents: number | null; priceCurrency: string; billingInterval: string }): string {
  if (plan.billingInterval === "none") return "Ask us for a price";
  if (!plan.priceAmountCents) return "Free";
  const per = plan.billingInterval === "year" ? "year" : "month";
  return `${formatMoney(plan.priceAmountCents, plan.priceCurrency)} / ${per}`;
}

/** Badge variant for a subscription status. */
function statusVariant(status: string): "success" | "warning" | "secondary" | "destructive" {
  if (status === "active" || status === "trialing") return "success";
  if (status === "past_due") return "warning";
  if (status === "canceled" || status === "expired") return "destructive";
  return "secondary";
}
