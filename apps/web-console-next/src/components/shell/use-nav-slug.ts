import { useParams } from "next/navigation";
import { pickAccountBillingOrg } from "@/components/billing/account-org";
import { wrap } from "@/lib/api";
import { navSlug } from "@/lib/last-org";
import { qk, useApiQuery } from "@/lib/query";
import { useSession } from "@/lib/session";
import { SOLO_MODE } from "@/lib/solo-mode";

/**
 * The workspace the navigation is about: the one in the address, else the last
 * one, else, in a browser that has not seen any, the person's own. Without it a
 * link straight to one's account would come without a menu.
 */
export function useNavSlug(): string | null {
  const known = navSlug(useParams<{ orgSlug?: string }>()?.orgSlug);
  const { client, token } = useSession();
  const orgs = useApiQuery(qk.orgs(), () => wrap(async () => (await client.organizations.list()).organizations), { enabled: SOLO_MODE && known === null && token !== null });
  return known ?? (SOLO_MODE && orgs.data?.length ? (pickAccountBillingOrg(orgs.data)?.slug ?? null) : null);
}
