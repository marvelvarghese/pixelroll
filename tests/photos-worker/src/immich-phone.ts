import type { ImmichWorld } from "./immich-world";

// A phone on a virtual server, for sync tests (PXK-9, PXK-10): it asks for
// everything the pinned app asks for, keeps it as the app does (its sync
// stream service and repository at v4.0.1), and acknowledges the last line of
// each run of one type. It is stricter than the app in one thing: a line about
// something it has not been told of is an error, as the app's database has it.

const TYPES = [
  "AuthUsersV2", "UsersV1", "AssetsV2", "AssetExifsV1", "AssetEditsV1", "AssetMetadataV1", "PartnersV1", "PartnerAssetsV2", "PartnerAssetExifsV1", "AlbumsV3", "AlbumUsersV1", "AlbumAssetsV2", "AlbumAssetExifsV1", "AlbumToAssetsV1",
  "MemoriesV2", "MemoryToAssetsV2", "StacksV1", "PartnerStacksV1", "UserMetadataV1", "PeopleV1", "AssetFacesV3", "AssetOcrV1", "PendingResetV1",
];

type Row = Record<string, never>;
export interface Asset {
  id: string; ownerId: string; isFavorite: boolean; visibility: string; deletedAt: string | null; stackId: string | null; livePhotoVideoId: string | null; originalFileName: string;
}

const empty = () => ({
  users: new Map<string, Row>(), assets: new Map<string, Asset>(), exifs: new Map<string, { description: string | null; city: string | null }>(), partners: new Map<string, boolean>(), albums: new Map<string, { name: string; thumbnailAssetId: string | null }>(), albumUsers: new Map<string, string>(),
  albumAssets: new Set<string>(), stacks: new Map<string, { primaryAssetId: string }>(), memories: new Map<string, { isSaved: boolean; data: { year: number } }>(), memoryAssets: new Set<string>(), metadata: new Map<string, unknown>(),
  persons: new Map<string, { name: string; isHidden: boolean; ownerId: string }>(), faces: new Map<string, { assetId: string; personId: string | null }>(),
});

/** `prunes`: as the app after v4.0.1 does, which throws away what is no one's it knows of after each sync. */
export function phone(w: ImmichWorld, slug: string, token: string, opts: { prunes?: boolean } = {}) {
  const p = {
    ...empty(),
    /** Photos whose copy on the phone itself an Android app would have put in the trash. */
    trashedLocally: new Set<string>(),
    resets: 0,
    lines: 0,
    last: [] as string[],
    /** One sync, as `sync()` in the app. `stopAfter`: the connection breaks after so many lines. */
    async sync(opts: { stopAfter?: number; batch?: number } = {}): Promise<boolean> {
      const res = (await w.app(slug, token, "/sync/stream", { method: "POST", body: { types: TYPES } })).res;
      if (res.status !== 200) throw new Error(`sync: ${res.status} ${await res.text()}`);
      const all = (await res.text()).split("\n").filter(Boolean).map((l) => JSON.parse(l) as { type: string; data: Row; ack: string });
      const got = all.slice(0, opts.stopAfter ?? all.length);
      p.lines += got.length;
      p.last = got.map((l) => l.type);
      let again = false;
      for (let i = 0; i < got.length; i += opts.batch ?? 5000) {
        const chunk = got.slice(i, i + (opts.batch ?? 5000));
        while (chunk.length) {
          const end = chunk.findIndex((l) => l.type !== chunk[0]!.type);
          const run = chunk.splice(0, end < 0 ? chunk.length : end);
          for (const l of run) take(l.type, l.data);
          again ||= run[0]!.type === "SyncResetV1";
          const ack = await w.app(slug, token, "/sync/ack", { method: "POST", body: { acks: [run.at(-1)!.ack] } });
          if (ack.status !== 204) throw new Error(`ack: ${ack.status} ${JSON.stringify(ack.body)}`);
        }
      }
      return again ? p.sync(opts) : got.length === all.length && all.at(-1)?.type === "SyncCompleteV1";
    },
    own: (user: string) => [...p.assets.values()].filter((a) => a.ownerId === user),
    in: (album: string) => [...p.albumAssets].filter((x) => x.startsWith(`${album} `)).map((x) => x.split(" ")[1]!).sort(),
    people: (album: string) => [...p.albumUsers].filter(([k]) => k.startsWith(`${album} `)).map(([k, role]) => `${k.split(" ")[1]} ${role}`).sort(),
    /** The timeline as the app draws it: one's own and partners' in it, and a stack by its first. */
    timeline: (user: string) => {
      const who = new Set([user, ...[...p.partners].filter(([k, on]) => on && k.endsWith(` ${user}`)).map(([k]) => k.split(" ")[0]!)]);
      return [...p.assets.values()].filter((a) => who.has(a.ownerId) && a.deletedAt === null && a.visibility === "timeline" && (a.stackId === null || p.stacks.get(a.stackId)?.primaryAssetId === a.id)).map((a) => a.id).sort();
    },
  };
  const must = (map: { has(k: string): boolean }, id: string, what: string) => {
    if (!map.has(id)) throw new Error(`${what} ${id} is not known here`);
  };
  const drop = (set: Set<string> | Map<string, unknown>, match: (k: string) => boolean) => [...set.keys()].filter(match).forEach((k) => set.delete(k));
  let me = "";
  function prune(): void {
    const mine = new Set([me, ...[...p.partners.keys()].flatMap((k) => (k.endsWith(` ${me}`) ? [k.split(" ")[0]!] : []))]);
    for (const a of [...p.assets.values()]) if (p.users.has(a.ownerId) && !mine.has(a.ownerId) && ![...p.albumAssets].some((k) => k.endsWith(` ${a.id}`))) p.assets.delete(a.id);
  }
  function take(type: string, d: Row): void {
    const s = d as Record<string, string>;
    switch (type) {
      case "SyncAckV1": return;
      case "AuthUserV2": return void (me = s.id!);
      case "SyncCompleteV1": return opts.prunes ? prune() : undefined;
      case "SyncResetV1":
        Object.assign(p, empty());
        p.resets++;
        return;
      case "UserV1": return void p.users.set(s.id!, d);
      case "UserMetadataV1": return void p.metadata.set(s.key!, d.value);
      case "PartnerV1":
        must(p.users, s.sharedById!, "partner");
        must(p.users, s.sharedWithId!, "partner");
        return void p.partners.set(`${s.sharedById} ${s.sharedWithId}`, d.inTimeline as unknown as boolean);
      case "PartnerDeleteV1": return void p.partners.delete(`${s.sharedById} ${s.sharedWithId}`);
      case "AssetV2": case "PartnerAssetV2": case "AlbumAssetCreateV2": return void p.assets.set(s.id!, d as unknown as Asset);
      case "AssetDeleteV1": case "PartnerAssetDeleteV1":
        if (type === "AssetDeleteV1" && p.assets.has(s.assetId!)) p.trashedLocally.add(s.assetId!);
        p.assets.delete(s.assetId!);
        p.exifs.delete(s.assetId!);
        drop(p.albumAssets, (k) => k.endsWith(` ${s.assetId}`));
        drop(p.memoryAssets, (k) => k.endsWith(` ${s.assetId}`));
        return;
      case "AssetExifV1": case "PartnerAssetExifV1": case "AlbumAssetExifCreateV1":
        must(p.assets, s.assetId!, `${type}: photo`);
        return void p.exifs.set(s.assetId!, d as never);
      case "PersonV1":
        must(p.users, s.ownerId!, "person's owner");
        return void p.persons.set(s.id!, d as never);
      case "PersonDeleteV1": return void p.persons.delete(s.personId!);
      // The app's table of faces refers to nothing: it keeps one whose photo it does not have.
      case "AssetFaceV3": return void p.faces.set(s.id!, d as never);
      case "AssetFaceDeleteV1": return void p.faces.delete(s.assetFaceId!);
      case "StackV1": return void p.stacks.set(s.id!, d as never);
      case "StackDeleteV1": return void p.stacks.delete(s.stackId!);
      case "AlbumV3": return void p.albums.set(s.id!, d as never);
      case "AlbumDeleteV1":
        p.albums.delete(s.albumId!);
        drop(p.albumUsers, (k) => k.startsWith(`${s.albumId} `));
        drop(p.albumAssets, (k) => k.startsWith(`${s.albumId} `));
        return;
      case "AlbumUserV1":
        must(p.albums, s.albumId!, "album");
        must(p.users, s.userId!, "album user");
        return void p.albumUsers.set(`${s.albumId} ${s.userId}`, s.role!);
      case "AlbumUserDeleteV1": return void p.albumUsers.delete(`${s.albumId} ${s.userId}`);
      case "AlbumToAssetV1":
        must(p.albums, s.albumId!, "album");
        must(p.assets, s.assetId!, "photo in an album");
        return void p.albumAssets.add(`${s.albumId} ${s.assetId}`);
      case "AlbumToAssetDeleteV1": return void p.albumAssets.delete(`${s.albumId} ${s.assetId}`);
      case "MemoryV2": return void p.memories.set(s.id!, d as never);
      case "MemoryDeleteV1":
        p.memories.delete(s.memoryId!);
        drop(p.memoryAssets, (k) => k.startsWith(`${s.memoryId} `));
        return;
      case "MemoryToAssetV2":
        must(p.memories, s.memoryId!, "memory");
        must(p.assets, s.assetId!, "photo in a memory");
        return void p.memoryAssets.add(`${s.memoryId} ${s.assetId}`);
      default: throw new Error(`the app does not know ${type}`);
    }
  }
  return p;
}
export type Phone = ReturnType<typeof phone>;
