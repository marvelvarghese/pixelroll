import type {
  AiConnection,
  AiLibrarySettings,
  AiModelResults,
  AiProviderManifest,
  AiReindexRequest,
  AiResult,
  AiSearchHit,
  AiTask,
  CreateAiConnectionRequest,
  Face,
  PeopleList,
  Person,
  UpdateAiConnectionRequest,
  UpdateAiLibraryRequest,
} from "@saas/contracts/photos-ai";

import type { RequestOptions, Transport } from "./transport.js";

/**
 * Photo AI (ai-integrations design §2): the models a workspace connected, and
 * what each library uses them for. Org-scoped; maps to photos-worker through
 * the api-edge photos facade.
 */
export class PhotosAiClient {
  constructor(private readonly transport: Transport) {}

  private base(orgId: string): string {
    return `/v1/organizations/${encodeURIComponent(orgId)}/photos`;
  }
  private library(orgId: string, libraryId: string): string {
    return `${this.base(orgId)}/libraries/${encodeURIComponent(libraryId)}/ai`;
  }
  private connectionPath(orgId: string, id: string): string {
    return `${this.base(orgId)}/ai/connections/${encodeURIComponent(id)}`;
  }

  /** GET …/photos/ai/providers */
  providers(orgId: string, opts: RequestOptions = {}): Promise<AiProviderManifest[]> {
    return this.transport.request({ method: "GET", path: `${this.base(orgId)}/ai/providers` }, opts);
  }

  /** GET …/photos/ai/connections */
  connections(orgId: string, opts: RequestOptions = {}): Promise<AiConnection[]> {
    return this.transport.request({ method: "GET", path: `${this.base(orgId)}/ai/connections` }, opts);
  }

  /** POST …/photos/ai/connections: tries each task first; refused when none works. */
  connect(orgId: string, input: CreateAiConnectionRequest, opts: RequestOptions = {}): Promise<AiConnection> {
    return this.transport.request({ method: "POST", path: `${this.base(orgId)}/ai/connections`, body: input }, opts);
  }

  /** PATCH …/photos/ai/connections/:id; a new model is checked before it is used. */
  update(orgId: string, id: string, patch: UpdateAiConnectionRequest, opts: RequestOptions = {}): Promise<AiConnection> {
    return this.transport.request({ method: "PATCH", path: this.connectionPath(orgId, id), body: patch }, opts);
  }

  /** POST …/photos/ai/connections/:id:probe: checks again what it can do. */
  check(orgId: string, id: string, opts: RequestOptions = {}): Promise<AiConnection> {
    return this.transport.request({ method: "POST", path: `${this.connectionPath(orgId, id)}:probe` }, opts);
  }

  /** DELETE …/photos/ai/connections/:id: erases its key; results stay. */
  remove(orgId: string, id: string, opts: RequestOptions = {}): Promise<{ id: string; state: "removed" }> {
    return this.transport.request({ method: "DELETE", path: this.connectionPath(orgId, id) }, opts);
  }

  /** GET …/photos/libraries/:lib/ai */
  settings(orgId: string, libraryId: string, opts: RequestOptions = {}): Promise<AiLibrarySettings> {
    return this.transport.request({ method: "GET", path: this.library(orgId, libraryId) }, opts);
  }

  /** PUT …/photos/libraries/:lib/ai: 409 `consent_required` unless every connection used is acknowledged. */
  saveSettings(orgId: string, libraryId: string, input: UpdateAiLibraryRequest, opts: RequestOptions = {}): Promise<AiLibrarySettings> {
    return this.transport.request({ method: "PUT", path: this.library(orgId, libraryId), body: input }, opts);
  }

  /** POST …/photos/libraries/:lib/ai:reindex: runs tasks over photos already there. */
  reindex(orgId: string, libraryId: string, input: AiReindexRequest = {}, opts: RequestOptions = {}): Promise<{ queued: Partial<Record<AiTask, number>> }> {
    return this.transport.request({ method: "POST", path: `${this.library(orgId, libraryId)}:reindex`, body: input }, opts);
  }

  /** GET …/photos/libraries/:lib/ai/results: what each model has in the library. */
  results(orgId: string, libraryId: string, opts: RequestOptions = {}): Promise<AiModelResults[]> {
    return this.transport.request({ method: "GET", path: `${this.library(orgId, libraryId)}/results` }, opts);
  }

  /** DELETE …/photos/libraries/:lib/ai/results?model=&task=: one model's results, and nothing else. */
  deleteResults(orgId: string, libraryId: string, input: { modelId: string; task?: AiTask }, opts: RequestOptions = {}): Promise<{ deleted: number }> {
    return this.transport.request({ method: "DELETE", path: `${this.library(orgId, libraryId)}/results`, query: { model: input.modelId, task: input.task } }, opts);
  }

  /** GET …/photos/libraries/:lib/ai/search: photos whose text or caption has every word, newest first. */
  searchText(orgId: string, libraryId: string, input: { q: string; in?: "ocr" | "caption"; cursor?: string; limit?: number }, opts: RequestOptions = {}) {
    return this.transport.requestWithEnvelope<AiSearchHit[]>({ method: "GET", path: `${this.library(orgId, libraryId)}/search`, query: { q: input.q, in: input.in, cursor: input.cursor, limit: input.limit === undefined ? undefined : String(input.limit) } }, opts);
  }

  /** GET …/photos/assets/:ast/ai: what models said about one photo. */
  ofAsset(orgId: string, assetId: string, opts: RequestOptions = {}): Promise<AiResult[]> {
    return this.transport.request({ method: "GET", path: `${this.base(orgId)}/assets/${encodeURIComponent(assetId)}/ai` }, opts);
  }

  /** GET …/photos/libraries/:lib/people: favourites, then named, then by how many photos. */
  people(orgId: string, libraryId: string, input: { name?: string; hidden?: boolean; limit?: number; offset?: number } = {}, opts: RequestOptions = {}): Promise<PeopleList> {
    const query = { name: input.name, hidden: input.hidden ? "1" : undefined, limit: input.limit, offset: input.offset };
    return this.transport.request({ method: "GET", path: `${this.base(orgId)}/libraries/${encodeURIComponent(libraryId)}/people`, query }, opts);
  }

  private person(orgId: string, personId: string): string {
    return `${this.base(orgId)}/people/${encodeURIComponent(personId)}`;
  }

  /** PATCH …/photos/people/:per */
  updatePerson(orgId: string, personId: string, patch: Partial<Pick<Person, "name" | "birthDate" | "hidden" | "favourite" | "color" | "coverFaceId">>, opts: RequestOptions = {}): Promise<Person> {
    return this.transport.request({ method: "PATCH", path: this.person(orgId, personId), body: patch }, opts);
  }

  /** POST …/photos/people/:per:merge: the others become this one. */
  mergePeople(orgId: string, personId: string, ids: string[], opts: RequestOptions = {}): Promise<Person> {
    return this.transport.request({ method: "POST", path: `${this.person(orgId, personId)}:merge`, body: { ids } }, opts);
  }

  /** DELETE …/photos/people/:per: forgets them; their faces are not grouped again. */
  removePerson(orgId: string, personId: string, opts: RequestOptions = {}): Promise<{ id: string; deleted: true }> {
    return this.transport.request({ method: "DELETE", path: this.person(orgId, personId) }, opts);
  }

  /** GET …/photos/people/:per/assets: their photos, newest first. */
  photosOf(orgId: string, personId: string, input: { cursor?: string; limit?: number } = {}, opts: RequestOptions = {}) {
    return this.transport.requestWithEnvelope<{ assetId: string; takenAt: string }[]>({ method: "GET", path: `${this.person(orgId, personId)}/assets`, query: { cursor: input.cursor, limit: input.limit } }, opts);
  }

  /** GET …/photos/people/:per/thumbnail, as a Blob. */
  async personPicture(orgId: string, personId: string): Promise<Blob> {
    return (await this.transport.raw("GET", `${this.person(orgId, personId)}/thumbnail`)).blob();
  }

  /** GET …/photos/assets/:ast/faces */
  faces(orgId: string, assetId: string, opts: RequestOptions = {}): Promise<Face[]> {
    return this.transport.request({ method: "GET", path: `${this.base(orgId)}/assets/${encodeURIComponent(assetId)}/faces` }, opts);
  }

  /** PUT …/photos/faces/:fac: whose face it is; null for nobody's. It stays so. */
  assignFace(orgId: string, faceId: string, personId: string | null, opts: RequestOptions = {}): Promise<Face> {
    return this.transport.request({ method: "PUT", path: `${this.base(orgId)}/faces/${encodeURIComponent(faceId)}`, body: { personId } }, opts);
  }
}
