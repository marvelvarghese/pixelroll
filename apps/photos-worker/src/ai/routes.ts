import type { Env } from "../env.js";
import { connection, connections, listProviders } from "./connections.js";
import { librarySettings, reindex } from "./library-settings.js";
import { assetFaces, libraryPeople, mergePeople, oneFace, onePerson, peopleChanges, personAssets, personThumbnail } from "./people.js";
import { assetResults, modelResults, searchText } from "./results.js";

// The AI routes of the native photos API (ai-integrations design §2). Each says
// what a caller needs in the workspace per method: `read` is any member,
// `manage` an owner or admin, because it spends the workspace's money. What a
// library's own members may do is checked by each handler (library-access.ts).

export interface AiRequest {
  request: Request;
  env: Env;
  url: URL;
  org: string;
  /** The path's captures after the org. */
  params: (string | undefined)[];
  actorId: string;
  requestId: string;
}

type Methods = Record<string, "read" | "manage">;
export type AiRoute = [RegExp, Methods, (r: AiRequest) => Promise<Response>];

const LIB = "(lib_[0-9A-HJKMNP-TV-Z]{26})";
const PER = "(per_[0-9A-HJKMNP-TV-Z]{26})";
const at = (rest: string) => new RegExp(`^/v1/organizations/([^/]+)/photos${rest}$`);

export const AI_ROUTES: AiRoute[] = [
  [at("/ai/providers"), { GET: "read" }, listProviders],
  [at("/ai/connections"), { GET: "read", POST: "manage" }, connections],
  [at("/ai/connections/(aic_[0-9A-HJKMNP-TV-Z]{26})"), { GET: "read", PATCH: "manage", DELETE: "manage" }, connection],
  [at("/ai/connections/(aic_[0-9A-HJKMNP-TV-Z]{26}):(probe)"), { POST: "manage" }, connection],
  [at(`/libraries/${LIB}/ai`), { GET: "read", PUT: "read" }, librarySettings],
  [at(`/libraries/${LIB}/ai:reindex`), { POST: "read" }, reindex],
  [at(`/libraries/${LIB}/ai/results`), { GET: "read", DELETE: "read" }, modelResults],
  [at(`/libraries/${LIB}/ai/search`), { GET: "read" }, searchText],
  [at("/assets/(ast_[0-9A-HJKMNP-TV-Z]{26})/ai"), { GET: "read" }, assetResults],
  [at(`/libraries/${LIB}/people`), { GET: "read", POST: "read" }, libraryPeople],
  [at(`/libraries/${LIB}/people:changes`), { GET: "read" }, peopleChanges],
  [at(`/people/${PER}`), { GET: "read", PATCH: "read", DELETE: "read" }, onePerson],
  [at(`/people/${PER}:merge`), { POST: "read" }, mergePeople],
  [at(`/people/${PER}/assets`), { GET: "read" }, personAssets],
  [at(`/people/${PER}/thumbnail`), { GET: "read" }, personThumbnail],
  [at("/assets/(ast_[0-9A-HJKMNP-TV-Z]{26})/faces"), { GET: "read" }, assetFaces],
  [at("/faces/(fac_[0-9A-HJKMNP-TV-Z]{26})"), { PUT: "read" }, oneFace],
];
