import { controlScope } from "@saas/photos-db";
import { requireUse, userIdOf, userUuid } from "./auth.js";
import { signedIn } from "./groups.js";
import { ImmichError } from "./http.js";
import { on, type ServerRequest } from "./surface.js";

// The people of a server, as the app shows them beside albums and comments
// (PXK-5). Known here are those who have signed in to it: PixelRoll does not
// tell members of a workspace each other's addresses.

export interface UserWire {
  id: string;
  name: string;
  email: string;
  profileImagePath: string;
  avatarColor: string;
  profileChangedAt: string;
}

const COLORS = ["primary", "pink", "red", "yellow", "blue", "green", "purple", "orange", "gray", "amber"];
const EPOCH = new Date(0).toISOString();

export interface Known {
  user_id: string;
  email: string;
  name: string | null;
}

export function userWire(id: string, k?: Known): UserWire {
  const uuid = userUuid(id);
  return { id: uuid, name: k ? (k.name ?? k.email.split("@")[0]!) : "Someone in PixelRoll", email: k?.email ?? "", profileImagePath: "", avatarColor: COLORS[parseInt(uuid.slice(-2), 16) % COLORS.length]!, profileChangedAt: EPOCH };
}

/** The same in the sync stream. */
export function syncUser(id: string, k?: Known) {
  const { id: uuid, name, email, avatarColor, profileChangedAt } = userWire(id, k);
  return { id: uuid, name, email, avatarColor, profileChangedAt, deletedAt: null, hasProfileImage: false };
}

/** Everyone who has signed in to this server; read once in a request. */
const read = new WeakMap<ServerRequest, Promise<Map<string, Known>>>();
export function knownPeople(r: ServerRequest): Promise<Map<string, Known>> {
  let known = read.get(r);
  if (!known) {
    known = controlScope(r.env, r.ctx)
      .select<Known>("immich_user", { server_id: r.server.id }, { columns: ["user_id", "email", "name"], orderBy: [["email", "asc"]] })
      .then((rows) => new Map(rows.map((k) => [k.user_id, k])));
    read.set(r, known);
  }
  return known;
}

/** Someone the app names: a person of this server who may still use it. */
export async function personOf(r: ServerRequest, uuid: unknown, otherwise = "User not found"): Promise<string> {
  const id = typeof uuid === "string" ? userIdOf(uuid) : null;
  if (!id || !(await knownPeople(r)).has(id)) throw new ImmichError(400, otherwise);
  try {
    await requireUse(r.env, r.ctx, r.server.id, id, otherwise);
  } catch (err) {
    throw err instanceof ImmichError && err.status === 401 ? new ImmichError(400, otherwise) : err;
  }
  return id;
}

on("GET", "/users", signedIn(async (r) => [...(await knownPeople(r)).values()].map((k) => userWire(k.user_id, k))));

on(
  "GET",
  "/users/{id}",
  signedIn(async (r) => {
    const id = userIdOf(r.params.id!);
    const k = id && (await knownPeople(r)).get(id);
    if (!k) throw new ImmichError(400, "User not found");
    return userWire(id, k);
  }),
);

// Nobody has a picture yet. The app shows a letter in its place.
on("GET", "/users/{id}/profile-image", signedIn(() => {
  throw new ImmichError(404, "No profile image");
}));
