import type { PolicyDryRun, PolicyRule, RepairQueue, RepairReason, ScrubInput, ScrubRun, ScrubRunDetail, StoragePolicy, StoragePolicyInput, StoragePool, StoragePoolInput } from "@saas/contracts/placement";

import type { RequestOptions, Transport } from "./transport.js";

const enc = encodeURIComponent;

/**
 * Where photos are kept: pools of connections, and policies that say how many
 * copies of which photos go to which pool. Reading is for any member of the
 * workspace, changing for its owners and admins. A library's owner chooses its
 * policy with `photos.updateLibrary`.
 */
export class StoragePlacementClient {
  constructor(private readonly transport: Transport) {}

  private base(orgId: string, what: "pools" | "policies", id?: string): string {
    return `/v1/organizations/${enc(orgId)}/storage/${what}${id ? `/${enc(id)}` : ""}`;
  }

  pools(orgId: string, opts: RequestOptions = {}): Promise<StoragePool[]> {
    return this.transport.request({ method: "GET", path: this.base(orgId, "pools") }, opts);
  }

  createPool(orgId: string, input: StoragePoolInput, opts: RequestOptions = {}): Promise<StoragePool> {
    return this.transport.request({ method: "POST", path: this.base(orgId, "pools"), body: input }, opts);
  }

  updatePool(orgId: string, poolId: string, patch: Partial<StoragePoolInput>, opts: RequestOptions = {}): Promise<StoragePool> {
    return this.transport.request({ method: "PATCH", path: this.base(orgId, "pools", poolId), body: patch }, opts);
  }

  /** Refused with `pool_in_use` while a policy names it. */
  deletePool(orgId: string, poolId: string, opts: RequestOptions = {}): Promise<{ id: string; deleted: true }> {
    return this.transport.request({ method: "DELETE", path: this.base(orgId, "pools", poolId) }, opts);
  }

  policies(orgId: string, opts: RequestOptions = {}): Promise<StoragePolicy[]> {
    return this.transport.request({ method: "GET", path: this.base(orgId, "policies") }, opts);
  }

  policy(orgId: string, policyId: string, opts: RequestOptions = {}): Promise<StoragePolicy> {
    return this.transport.request({ method: "GET", path: this.base(orgId, "policies", policyId) }, opts);
  }

  /** Refused with `policy_invalid`, and `details.problems` saying where, when a rule cannot be. */
  createPolicy(orgId: string, input: StoragePolicyInput, opts: RequestOptions = {}): Promise<StoragePolicy> {
    return this.transport.request({ method: "POST", path: this.base(orgId, "policies"), body: input }, opts);
  }

  /** Send the `version` that was read, and a change somebody made meanwhile is not written over. */
  updatePolicy(orgId: string, policyId: string, patch: Partial<StoragePolicyInput>, opts: RequestOptions = {}): Promise<StoragePolicy> {
    return this.transport.request({ method: "PATCH", path: this.base(orgId, "policies", policyId), body: patch }, opts);
  }

  deletePolicy(orgId: string, policyId: string, opts: RequestOptions = {}): Promise<{ id: string; deleted: true }> {
    return this.transport.request({ method: "DELETE", path: this.base(orgId, "policies", policyId) }, opts);
  }

  /** Photos without the copies they should have, most urgent first, of the libraries this person is in; `meta.cursor` is the next page's. */
  repairs(orgId: string, query: { reason?: RepairReason; cursor?: string } = {}, opts: RequestOptions = {}): Promise<{ data: RepairQueue; meta: { cursor?: string | null } }> {
    return this.transport.requestWithEnvelope({ method: "GET", path: `/v1/organizations/${enc(orgId)}/storage/repairs`, query: { reason: query.reason, cursor: query.cursor } }, opts);
  }

  /** The last 50 scrubs, newest first. */
  scrubs(orgId: string, opts: RequestOptions = {}): Promise<ScrubRun[]> {
    return this.transport.request({ method: "GET", path: `/v1/organizations/${enc(orgId)}/storage/scrubs` }, opts);
  }

  /** One of them, with the copies it found missing or damaged. */
  scrub(orgId: string, scrubId: string, opts: RequestOptions = {}): Promise<ScrubRunDetail> {
    return this.transport.request({ method: "GET", path: `/v1/organizations/${enc(orgId)}/storage/scrubs/${enc(scrubId)}` }, opts);
  }

  /** Checks every copy now, or those on one connection. */
  startScrub(orgId: string, input: ScrubInput = {}, opts: RequestOptions = {}): Promise<ScrubRun> {
    return this.transport.request({ method: "POST", path: `/v1/organizations/${enc(orgId)}/storage/scrubs`, body: input }, opts);
  }

  /** Where the newest photos of this person's libraries would go; with `rules`, by those in place of the saved ones. */
  dryRun(orgId: string, policyId: string, input: { rules?: PolicyRule[]; libraryId?: string; sample?: number } = {}, opts: RequestOptions = {}): Promise<PolicyDryRun> {
    return this.transport.request({ method: "POST", path: `${this.base(orgId, "policies", policyId)}:dry-run`, body: input }, opts);
  }
}
