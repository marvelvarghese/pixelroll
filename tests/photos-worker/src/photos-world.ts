import { AssetPipeline } from "@photos-worker/pipeline";
import { hubWorld, ORG } from "./hub-world";
import { route } from "@photos-worker/router";

// photos-worker with a real storage-hub behind it (hub-world.ts), Images and
// Media stood in for, and the pipeline run in place when the test says so.

export class MediaRefusal extends Error {
  constructor(readonly code: number) {
    super(`refused ${code}`);
  }
}

export interface Seen {
  images: { bytes: Uint8Array; transforms: ImageTransform[] }[];
  media: { bytes: number; mode: string; duration?: string | undefined; time?: string | undefined }[];
}

export async function photosWorld() {
  const w = await hubWorld();
  const seen: Seen = { images: [], media: [] };
  /** Set by a test: throw this from the next Images or Media calls. */
  const trouble: { images?: Error | undefined; media?: Error | undefined } = {};
  const read = async (s: ReadableStream) => new Uint8Array(await new Response(s).arrayBuffer());
  w.env.IMAGES = {
    info: async () => ({ format: "image/webp", fileSize: 1, width: 250, height: 188 }),
    input: (stream: ReadableStream) => {
      const transforms: ImageTransform[] = [];
      const t = {
        transform: (x: ImageTransform) => (transforms.push(x), t),
        output: async () => {
          const bytes = await read(stream);
          if (trouble.images) throw trouble.images;
          seen.images.push({ bytes, transforms });
          return { response: () => new Response(new TextEncoder().encode(`webp ${transforms.at(-1)!.width}`)) };
        },
      };
      return t;
    },
  };
  w.env.MEDIA = {
    input: (stream: ReadableStream) => {
      const t = {
        transform: () => t,
        output: (o: { mode: string; duration?: string; time?: string }) => ({
          response: async () => {
            const bytes = await read(stream);
            if (trouble.media) throw trouble.media;
            seen.media.push({ bytes: bytes.length, ...o });
            return new Response(new TextEncoder().encode(`${o.mode} output`));
          },
        }),
      };
      return t;
    },
  };
  const queue: { id: string; params: { tenantId: string; assetId: string } }[] = [];
  const used = new Set<string>();
  w.env.ASSET_PIPELINE = {
    create: async (o: (typeof queue)[number]) => {
      if (used.has(o.id)) throw new Error("instance exists");
      used.add(o.id);
      queue.push(o);
    },
  };
  /** Runs what was started, also meanwhile, retrying nothing; tells `ran` each photo, and answers the errors Workflows would log. */
  const run = async (ran?: (assetId: string) => void): Promise<Error[]> => {
    const errors: Error[] = [];
    while (queue.length) {
      const o = queue.shift()!;
      const step = { do: async (_n: string, a: unknown, b?: unknown) => structuredClone(await ((typeof a === "function" ? a : b) as () => Promise<unknown>)()) };
      await new AssetPipeline({} as never, w.env as never).run({ payload: o.params, timestamp: new Date(), instanceId: o.id } as never, step as never).catch((e: Error) => errors.push(e));
      ran?.(o.params.assetId);
    }
    return errors;
  };
  w.env.STORAGE_HUB_WORKER = { fetch: (u: string, init?: RequestInit) => w.internal(new URL(u).pathname + new URL(u).search, init) };
  // What goes on after an answer; `settled` waits for it.
  const after: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void after.push(p) } as unknown as ExecutionContext;
  const settled = () => Promise.all(after.splice(0));
  const photos = (path: string, init: RequestInit & { actor?: string; org?: string } = {}): Promise<Response> =>
    route(new Request(`https://p/v1/organizations/${init.org ?? ORG}/photos${path}`, { ...init, headers: { "x-actor-subject-id": init.actor ?? "usr_owner", "x-actor-subject-type": "user", ...(init.headers as Record<string, string>) } }), w.env as never, ctx);
  const json = async <T>(path: string, init: Parameters<typeof photos>[1] = {}): Promise<T> => {
    const res = await photos(path, init);
    const body = (await res.json()) as { data: T; error?: unknown };
    if (!res.ok) throw new Error(`${path}: ${res.status} ${JSON.stringify(body.error)}`);
    return body.data;
  };
  const post = <T>(path: string, body: unknown, actor?: string) => json<T>(path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" }, ...(actor ? { actor } : {}) });
  const libraryId = (await json<{ libraries: { id: string }[] }>("/tenants/current")).libraries[0]!.id;
  const upload = (file: Uint8Array, type: string, headers: Record<string, string> = {}, actor?: string) =>
    photos(`/libraries/${libraryId}/assets`, { method: "POST", body: file as never, headers: { "content-type": type, ...headers }, ...(actor ? { actor } : {}) });
  const add = async (file: Uint8Array, type: string, headers: Record<string, string> = {}, actor?: string): Promise<string> => {
    const res = await upload(file, type, headers, actor);
    if (res.status !== 201) throw new Error(`upload: ${res.status} ${await res.text()}`);
    return ((await res.json()) as { data: { asset: { id: string } } }).data.asset.id;
  };
  /** Lets someone into the owner's library. */
  const share = (userId: string, role = "editor") => json(`/libraries/${libraryId}/members/${userId}`, { method: "PUT", body: JSON.stringify({ role }) });
  /** Rows like this photo's until there are `count` of them, for tests of many: uploading each would take most of their time. */
  const copies = async (id: string, count: number): Promise<string[]> => {
    const db = w.env.DB_IDX_00 as D1Database;
    const same = "tenant_id, library_id, owner_id, kind, mime, size_bytes, original_name, taken_at, replica_state, pipeline_state, created_at, updated_at";
    await db
      .prepare(`WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) INSERT INTO photos_asset (id, checksum_sha1, ${same}) SELECT 'ast_' || printf('%026d', i), printf('%040x', i), ${same} FROM n, photos_asset WHERE id = ?`)
      .bind(count - 1, id)
      .run();
    return [id, ...Array.from({ length: count - 1 }, (_, i) => `ast_${String(i + 1).padStart(26, "0")}`)];
  };
  return { ...w, copies, settled, share, seen, trouble, queue, run, photos, json, post, libraryId, upload, add };
}
