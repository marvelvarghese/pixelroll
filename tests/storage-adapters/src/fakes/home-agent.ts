import { createHash } from "node:crypto";
import type { HomeAgentAnswer, HomeAgentLink } from "@saas/storage-adapters";

// A home agent with one folder, in memory: what apps/agent/internal/folder does
// with the work it is sent, for the adapter's tests. The real agent is tested
// against the real adapter in tests/photos-worker/e2e/agent.mjs.

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** `files`: those of another one, when both offer one folder. */
export function fakeHomeAgent(folder = "nas", files = new Map<string, { bytes: Uint8Array; modifiedAt: number }>()) {
  const parts = new Map<string, Uint8Array>();
  let clock = 1_700_000_000_000;
  const state = { away: false, asked: [] as string[], ids: [] as string[], mangle: null as ((op: string, a: HomeAgentAnswer) => HomeAgentAnswer) | null };
  const no = (code: string): HomeAgentAnswer => ({ ok: false, code, message: code });
  const facts = (p: string) => ({ size: files.get(p)!.bytes.byteLength, modifiedAt: files.get(p)!.modifiedAt, sha256: sha(files.get(p)!.bytes) });
  const write = (p: string, bytes: Uint8Array) => void files.set(p, { bytes: new Uint8Array(bytes), modifiedAt: ++clock });

  const answer = async (op: string, a: Record<string, unknown>, body: Uint8Array | undefined): Promise<HomeAgentAnswer> => {
    if (state.away) return no("unavailable");
    if (a.folder !== folder) return no("unavailable");
    const path = a.path as string;
    const f = files.get(path);
    const taken = a.exclusive === true && f;
    const key = `${path}:${String(a.part)}`;
    const part = parts.get(key);
    switch (op) {
      case "file.stat":
        return f ? { ok: true, value: facts(path) } : no("not_found");
      case "file.put":
        if (taken) return no("conflict");
        if (sha(body!) !== a.sha256) return no("unavailable");
        write(path, body!);
        return { ok: true, value: facts(path) };
      case "file.read": {
        if (!f) return no("not_found");
        const was = a.was as { size: number; modifiedAt: number } | undefined;
        if (was && (was.size !== f.bytes.byteLength || was.modifiedAt !== f.modifiedAt)) return no("changed");
        const bytes = f.bytes.slice(a.offset as number, (a.offset as number) + (a.length as number));
        return { ok: true, bytes: new Blob([bytes]).stream(), sha256: sha(bytes), value: facts(path) };
      }
      case "file.delete":
        files.delete(path);
        return { ok: true, value: {} };
      case "file.move":
        if (!f) return no("not_found");
        if (a.to !== path && files.has(a.to as string)) return no("conflict");
        files.delete(path);
        files.set(a.to as string, f);
        return { ok: true, value: facts(a.to as string) };
      case "file.list": {
        const all = [...files.keys()].filter((p) => p.startsWith(a.prefix as string)).sort();
        const from = a.cursor ? all.findIndex((p) => p > (a.cursor as string)) : 0;
        const page = from < 0 ? [] : all.slice(from, from + (a.limit as number));
        return { ok: true, value: { entries: page.map((p) => ({ path: p, ...facts(p) })), cursor: page.length && page.at(-1) !== all.at(-1) ? page.at(-1) : null } };
      }
      case "part.open": {
        const id = createHash("md5").update(String(++clock)).digest("hex");
        parts.set(`${path}:${id}`, new Uint8Array());
        return { ok: true, value: { part: id } };
      }
      case "part.write": {
        if (!part) return no("not_found");
        const at = a.offset as number;
        if (at > part.byteLength) return no("invalid");
        if (sha(body!) !== a.sha256) return no("unavailable");
        const next = new Uint8Array(at + body!.byteLength);
        next.set(part.subarray(0, at));
        next.set(body!, at);
        parts.set(key, next);
        return { ok: true, value: { held: next.byteLength } };
      }
      case "part.held":
        return { ok: true, value: { held: part ? part.byteLength : f?.bytes.byteLength === a.size ? a.size : -1 } };
      case "part.finish":
        if (!part) return f && f.bytes.byteLength === a.size ? { ok: true, value: facts(path) } : no("not_found");
        if (part.byteLength !== a.size) return no("invalid");
        if (taken || (a.sha256 && sha(part) !== a.sha256)) return no("conflict");
        write(path, part);
        parts.delete(key);
        return { ok: true, value: facts(path) };
      case "part.drop":
        parts.delete(key);
        return { ok: true, value: {} };
      case "folder.quota":
        return { ok: true, value: { totalBytes: 1e12, usedBytes: 5e11, ids: state.ids } };
    }
    return no("refused");
  };
  const link: HomeAgentLink = {
    work: async (op, args, opts) => {
      state.asked.push(op);
      const a = await answer(op, args, opts?.body?.stream);
      return state.mangle ? state.mangle(op, a) : a;
    },
  };
  return { link, files, parts, state };
}
