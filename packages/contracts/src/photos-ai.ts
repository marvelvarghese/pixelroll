// Wire types for photo AI (ai-integrations design §1, §2), in the baseline
// `{ data, meta }` envelope. No model is built in: every feature here is off
// until a workspace connects a model that can do its task and a library opts in.

/** What a model is asked to do with a photo. */
export const AI_TASKS = ["caption", "ocr", "faces"] as const;
export type AiTask = (typeof AI_TASKS)[number];

export function isAiTask(v: unknown): v is AiTask {
  return typeof v === "string" && (AI_TASKS as readonly string[]).includes(v);
}

export interface AiProviderField {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder: string;
  help?: string;
  /** A closed choice; the first is the default. */
  options?: { value: string; label: string }[];
  /** Shown and required only when another field has one of these values. */
  when?: { key: string; in: string[] };
}

/** GET …/photos/ai/providers */
export interface AiProviderManifest {
  id: string;
  displayName: string;
  /** hosted: a company's model. self_hosted: a server the person runs. rented_gpu: a machine rented by the hour or second. */
  kind: "hosted" | "self_hosted" | "rented_gpu";
  /** The tasks it could do. Which ones a connection can do is probed, never taken from here. */
  tasks: AiTask[];
  fields: AiProviderField[];
  /** The model suggested for each task, by task. Another can be typed in. */
  models: Partial<Record<AiTask, { default: string; suggestions: string[] }>>;
  /** It may be asleep: the first call can take minutes. */
  coldStart: boolean;
  notes: string;
}

export interface AiTaskStatus {
  /** The last probe passed: the connection can do this task. */
  ok: boolean;
  model: string;
  latencyMs: number | null;
  /** Our words, never the provider's. */
  error: string | null;
  at: string;
}

export interface AiConnection {
  id: string;
  provider: string;
  label: string;
  /** Where previews go: the host, for consent. */
  sendsTo: string;
  models: Partial<Record<AiTask, string>>;
  tasks: Partial<Record<AiTask, AiTaskStatus>>;
  state: "active" | "paused";
  /** The most calls in a calendar month (UTC); null is no limit. */
  monthlyCallCap: number | null;
  callsThisMonth: number;
  /** Not being called for now: it failed several times, or refused its key. */
  tripped: "auth" | "unavailable" | null;
  createdAt: string;
}

export interface CreateAiConnectionRequest {
  provider: string;
  label?: string;
  /** By the manifest's field keys. Secrets go to custody and are never returned. */
  fields: Record<string, string>;
  models?: Partial<Record<AiTask, string>>;
  monthlyCallCap?: number | null;
}

export interface UpdateAiConnectionRequest {
  label?: string;
  models?: Partial<Record<AiTask, string>>;
  monthlyCallCap?: number | null;
  state?: "active" | "paused";
}

/** What a library's people see. Smart search is not built, so it is always false. */
export interface AiFeatures {
  smartSearch: false;
  ocr: boolean;
  captions: boolean;
  faces: boolean;
}

export interface AiTaskProgress {
  queued: number;
  done: number;
  failed: number;
  skipped: number;
}

/** GET …/photos/libraries/{lib}/ai */
export interface AiLibrarySettings {
  libraryId: string;
  optedIn: boolean;
  /** Connections to try for each task, in order. */
  routes: Partial<Record<AiTask, string[]>>;
  /** Who agreed to previews going to each connection, and when. */
  consents: Record<string, { sendsTo: string; by: string; at: string }>;
  features: AiFeatures;
  progress: Partial<Record<AiTask, AiTaskProgress>>;
}

/** PUT …/photos/libraries/{lib}/ai */
export interface UpdateAiLibraryRequest {
  optedIn: boolean;
  routes: Partial<Record<AiTask, string[]>>;
  /** Every connection in `routes`: the caller was shown where previews go. */
  acknowledged: string[];
  /** new: photos added from now on. all: those already in the library too. */
  scope?: "new" | "all";
}

/** POST …/photos/libraries/{lib}/ai:reindex */
export interface AiReindexRequest {
  task?: AiTask;
  /** missing: what no model in the route has done. all: everything again. */
  scope?: "missing" | "all";
}

/** One thing a model said about a photo, or read in it. */
export interface AiResult {
  id: string;
  task: "caption" | "ocr";
  /** `<provider>:<model>`. */
  modelId: string;
  text: string;
  tags: string[];
  createdAt: string;
}

/** GET …/photos/libraries/{lib}/ai/results: what each model has in the library. */
export interface AiModelResults {
  task: AiTask;
  modelId: string;
  count: number;
  latestAt: string;
}

/** GET …/photos/libraries/{lib}/ai/search?q= */
export interface AiSearchHit {
  assetId: string;
  takenAt: string;
  task: "caption" | "ocr";
  modelId: string;
  /** The part of the text around the first word found. */
  snippet: string;
}

/** Someone in a library's photos. A name is given by a person; a model only groups faces. */
export interface Person {
  id: string;
  libraryId: string;
  /** Empty until someone names them. */
  name: string;
  /** YYYY-MM-DD */
  birthDate: string | null;
  hidden: boolean;
  favourite: boolean;
  color: string | null;
  coverFaceId: string | null;
  /** How many photos of them can be shown. */
  photos: number;
  createdAt: string;
  updatedAt: string;
}

/** GET …/photos/libraries/{lib}/people */
export interface PeopleList {
  people: Person[];
  total: number;
  hidden: number;
  /** Faces found and not grouped yet. */
  facesWaiting: number;
}

/** One face in a photo; the box is in pixels of a picture of `imageWidth` by `imageHeight`. */
export interface Face {
  id: string;
  assetId: string;
  personId: string | null;
  imageWidth: number;
  imageHeight: number;
  box: { x1: number; y1: number; x2: number; y2: number };
}

/** GET …/photos/libraries/{lib}/people:changes */
export interface PeopleChanges<T = Person | Face> {
  changes: { seq: number; id: string; op: "upsert" | "delete" }[];
  /** What was upserted, as it is now, by id. */
  now: Record<string, T>;
  cursor: number;
  more: boolean;
}
