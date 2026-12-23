import { mkdtemp, rm, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PixelRoll } from "@saas/sdk";

import { runCli } from "../cli-runner.js";
import { ContextStore } from "../context/store.js";
import { MemoryTokenStore } from "./helpers.js";

// The commands against the API are in tests/photos-worker (photos-devices);
// this is what they print and how they exit.

let dir: string;
beforeEach(async () => void (dir = await mkdtemp(path.join(os.tmpdir(), "pixelroll-cli-"))));
afterEach(() => rm(dir, { recursive: true }));

async function run(argv: string[], answers: unknown[] = []) {
  await writeFile(path.join(dir, "config.json"), JSON.stringify({ activeOrgId: "org_1" }));
  const [out, err, sent]: [string[], string[], string[]] = [[], [], []];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    sent.push(`${init.method} ${url.replace("https://api.test/v1/organizations/org_1/photos", "")}${typeof init.body === "string" ? ` ${init.body}` : ""}`);
    return Response.json({ data: answers.shift(), meta: { requestId: "r", cursor: null } });
  }) as unknown as typeof fetch;
  const { exitCode } = await runCli(argv, {
    stdout: (l) => out.push(l), stderr: (l) => err.push(l), contextStore: new ContextStore({ configDir: dir }), tokenStore: new MemoryTokenStore({ apiUrl: "https://api.test", token: "t" } as never),
    sdkFactory: () => new PixelRoll({ baseUrl: "https://api.test", auth: { kind: "bearer", token: "t" }, fetch: fetchImpl }),
  });
  return { exitCode, out: out.join("\n"), err: err.join("\n"), sent };
}

describe("photos and albums", () => {
  it("follows the feed as a device, page by page, and acknowledges each after printing it", async () => {
    const c = (id: string) => ({ kind: "asset", op: "delete", id, at: "2026-01-01T00:00:00.000Z" });
    const r = await run(["photos", "changes", "--device=nas"], [{ changes: [c("ast_1")], cursor: "5", more: true, reset: false }, {}, { changes: [c("ast_2")], cursor: "7", more: false, reset: false }, {}]);
    expect(r.sent).toEqual(["GET /changes?device=nas", 'POST /changes:ack {"device":"nas","cursor":"5"}', "GET /changes?since=5", 'POST /changes:ack {"device":"nas","cursor":"7"}']);
    expect(r.out).toBe("2026-01-01T00:00:00.000Z  delete  asset  ast_1\n2026-01-01T00:00:00.000Z  delete  asset  ast_2");
    expect((await run(["photos", "changes", "--since=3"], [{ changes: [], cursor: "3", more: false, reset: false }])).sent).toEqual(["GET /changes?since=3"]);
    expect((await run(["photos", "changes"], [{ changes: [], cursor: "9", more: false, reset: true }, {}])).out).toContain('Device "cli" is new here');
  });

  it("says what was refused, and exits 1 for it", async () => {
    const r = await run(["photos", "trash", "ast_1", "ast_2"], [{ changed: ["ast_1"], refused: ["ast_2"] }]);
    expect(r.exitCode).toBe(1);
    expect(r.out).toContain("ast_2");
    expect((await run(["photos", "set", "ast_1", "--favourite"], [{ assets: [{ id: "ast_1" }], refused: [] }]))).toMatchObject({ exitCode: 0, sent: ['POST /assets:update {"assetIds":["ast_1"],"favourite":true}'] });
  });

  it.each([[["photos", "upload"]], [["photos", "trash"]], [["photos", "set", "ast_1"]], [["photos", "set", "ast_1", "--favourite=maybe"]], [["albums", "create"]], [["albums", "add", "alb_1"]]])("%j is asked for properly, or nothing is sent", async (argv) => {
    const r = await run(argv);
    expect(r.exitCode).not.toBe(0);
    expect(r.sent).toEqual([]);
  });
});
