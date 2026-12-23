import {
  uploadErrorMessage,
  destinations,
  transferDetail,
  fileName,
  indexSummary,
  pathSteps,
  checksOf,
  connectionStatus,
  settingsOf,
  settingsPatch,
  spaceOf,
  bucketLabel,
  copiesLabel,
  copiesTone,
  defaultRole,
  emptyKeys,
  askedFields,
  keysCredentials,
  formatBytes,
  photosErrorMessage,
  probeSummary,
  readConnectReturn,
  totalPhotos,
} from "@web-console-next/components/photos/photos";
import { buildNavSections, settingsPlaces } from "@web-console-next/components/shell/nav-items";
import type { ConnectionProbe, ConnectionProbeReport, StorageConnection, StorageProviderManifest, StorageTransfer } from "@saas/contracts/photos";

const conn = (role: StorageConnection["role"], state: StorageConnection["state"] = "active") => ({ role, state }) as StorageConnection;

describe("photos page helpers", () => {
  it("labels copies and their tone", () => {
    expect(copiesLabel({ verified: 2, wanted: 2 })).toBe("2 of 2 copies");
    expect(copiesLabel({ verified: 1, wanted: 1 })).toBe("1 of 1 copy");
    expect([copiesTone({ verified: 2, wanted: 2 }), copiesTone({ verified: 1, wanted: 2 }), copiesTone({ verified: 0, wanted: 2 })]).toEqual(["ok", "warn", "bad"]);
  });

  it("formats bytes, buckets and totals", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(5 * 1024 ** 3)).toBe("5.0 GB");
    expect(formatBytes(null)).toBe("—");
    expect(bucketLabel("2023-05")).toBe("May 2023");
    expect(totalPhotos([{ bucket: "2023-05", count: 3 }, { bucket: "2023-04", count: 2 }])).toBe(5);
  });

  it("makes the first connection primary and later ones backups", () => {
    expect(defaultRole([])).toBe("primary");
    expect(defaultRole([conn("primary", "removed")])).toBe("primary");
    expect(defaultRole([conn("primary")])).toBe("backup");
  });

  it("reads the Google Drive return, and nothing else", () => {
    const ref = `isc_${"a".repeat(32)}`;
    expect(readConnectReturn(`?storageCredential=${ref}&provider=google-drive`)).toEqual({ ref, provider: "google-drive" });
    expect(readConnectReturn(`?storageCredential=isc_bad&provider=google-drive`)).toBeNull();
    expect(readConnectReturn(`?storageCredential=${ref}&provider=other`)).toBeNull();
    expect(readConnectReturn("?connectError=denied&provider=google-drive")).toEqual({ error: "Google Drive access was not granted." });
    expect(readConnectReturn("?connectError=scope&provider=google-drive")).toEqual({ error: expect.stringContaining("leave every box ticked") });
    expect(readConnectReturn("?connectError=x&provider=constructor")).toEqual({ error: "That storage could not be connected. Try again." });
    expect(readConnectReturn("")).toBeNull();
  });

  it("turns API codes into plain messages", () => {
    expect(photosErrorMessage("no_connections", "x")).toMatch(/storage connection/);
    expect(photosErrorMessage("something_else", "fallback")).toBe("fallback");
  });
});

describe("Photos in the sidebar", () => {
  it.each([true, false])("leads with home and Photos, then albums and sharing (solo: %s)", (solo: boolean) => {
    const s = buildNavSections({ orgSlug: "acme" }, solo);
    expect(s[0]!.id).toBe("photos");
    expect(s[0]!.links.map((l) => l.href)).toEqual(["/orgs/acme/home", "/orgs/acme/photos", "/orgs/acme/albums", "/orgs/acme/sharing"]);
    const { first, more } = settingsPlaces("acme", solo);
    expect([...first, ...more].slice(0, 6).map((l) => l.href)).toEqual(["/orgs/acme/storage", "/orgs/acme/people", "/orgs/acme/import", "/orgs/acme/libraries", "/orgs/acme/ai", "/orgs/acme/apps"]);
  });
});

describe("Immich server page helpers", () => {
  it("encodes a server URL as a square QR grid, finder pattern in the corner", async () => {
    const { qrModules, qrPath } = await import("@web-console-next/components/photos/immich");
    const m = qrModules("https://pixelroll-immich-gateway-worker-stage.cookpool.workers.dev/s/family-photos");
    expect(m.length).toBeGreaterThanOrEqual(21);
    expect(m.every((r) => r.length === m.length)).toBe(true);
    // A finder pattern: dark ring, light ring, dark 3×3 centre.
    expect([m[0]![0], m[0]![6], m[6]![0], m[1]![1], m[3]![3]]).toEqual([true, true, true, false, true]);
    expect(qrPath([[true, false], [false, true]])).toBe("M0 0h1v1h-1zM1 1h1v1h-1z");
  });

  it("writes the app steps with the address and version", async () => {
    const { appSteps, slugPreview } = await import("@web-console-next/components/photos/immich");
    const steps = appSteps("https://gw.test/s/home", "v4.0.1");
    expect(steps[0]).toContain("4.0.1");
    expect(steps[1]).toContain("https://gw.test/s/home");
    expect(slugPreview("Family Photos!")).toBe("family-photos");
  });
});

describe("an Immich server's form (PXK-4)", () => {
  const server = {
    id: "ims_1", name: "Home", slug: "home", url: "https://gw.test/s/home", state: "active" as const, appVersion: "v4.0.1", access: "members" as const, libraryIds: ["lib_a"], libraries: [{ id: "lib_a", name: "Photos" }],
    canManage: true, canSignIn: true, customHostnames: false, createdAt: "2026-01-01T00:00:00Z", devices: 1,
    members: [{ userId: "usr_1", role: "admin" as const, chosen: true, email: "a@x.org" }, { userId: "usr_2", role: "user" as const, chosen: true, email: null }],
  };

  it("sends only what was changed", async () => {
    const { formOf, formPatch } = await import("@web-console-next/components/photos/immich");
    const f = formOf(server);
    expect(formPatch(server, f)).toEqual({});
    expect(formPatch(server, { ...f, name: " Ours " })).toEqual({ name: "Ours" });
    expect(formPatch(server, { ...f, libraryIds: ["lib_b", "lib_a"] })).toEqual({ libraryIds: ["lib_b", "lib_a"] });
    expect(formPatch(server, { ...f, people: { usr_1: "admin", usr_2: "admin" } })).toEqual({ members: [{ userId: "usr_1", role: "admin" }, { userId: "usr_2", role: "admin" }] });
    expect(formPatch(server, { ...f, access: "everyone" })).toEqual({ access: "everyone" });
  });

  it("says what is missing, and who would be signed out", async () => {
    const { formOf, formProblems, leftOut } = await import("@web-console-next/components/photos/immich");
    const f = formOf(server);
    expect(formProblems(f)).toEqual([]);
    expect(formProblems({ name: " ", libraryIds: [], access: "members", people: {} })).toHaveLength(3);
    expect(leftOut(server, f)).toBe(0);
    expect(leftOut(server, { ...f, people: { usr_1: "admin" } })).toBe(1);
    expect(leftOut(server, { ...f, access: "everyone", people: {} })).toBe(0);
    // Someone who came in because everyone could is put out when that ends.
    const open = { ...server, access: "everyone" as const, members: [...server.members, { userId: "usr_3", role: "user" as const, chosen: false, email: "c@x.org" }] };
    expect(leftOut(open, { ...formOf(open), access: "members" })).toBe(1);
  });

  it("names people and libraries in words", async () => {
    const { libraryLabel, peopleChoices } = await import("@web-console-next/components/photos/immich");
    const role = (r: string) => [{ role: r, scopeKind: "organization" }];
    expect(peopleChoices([{ subjectId: "usr_1", subjectType: "user", status: "active", roles: role("owner") }, { subjectId: "sp_1", subjectType: "service_principal", status: "active", roles: [] }, { subjectId: "usr_2", subjectType: "user", status: "removed", roles: [] }], server.members)).toEqual([{ userId: "usr_1", label: "a@x.org", role: "owner" }]);
    expect(peopleChoices([{ subjectId: "usr_1", subjectType: "user", status: "active", roles: role("owner") }], [], "usr_1")[0]!.label).toBe("You");
    expect(libraryLabel({ name: "Photos", role: "owner" })).toBe("Photos (yours)");
    expect(libraryLabel({ name: "Photos", role: "viewer" })).toBe("Photos (shared with you, to look at)");
    const named = { subjectId: "usr_2", subjectType: "user", status: "active", roles: role("viewer"), displayName: "Lin" };
    expect(peopleChoices([named, { ...named, displayName: null }, { ...named, subjectId: "usr_9", displayName: null }], [{ userId: "usr_2", role: "user", chosen: true, email: "b@x.org" }]).map((p) => p.label)).toEqual(["Lin", "b@x.org", "usr_9"]);
  });

  it("does not choose an encrypted library for a new server, and says why", async () => {
    const { libraryLabel, newServerForm } = await import("@web-console-next/components/photos/immich");
    const papers = { id: "lib_b", name: "Papers", role: "owner" as const, encryption: { keyId: "0".repeat(16) } };
    expect(newServerForm([{ id: "lib_a", encryption: null }, papers]).libraryIds).toEqual(["lib_a"]);
    expect(libraryLabel(papers)).toBe("Papers (yours). Encrypted, so the Immich app cannot show it");
  });

  it("names devices and sums a server up", async () => {
    const { deviceLabel, serverSummary } = await import("@web-console-next/components/photos/immich");
    expect(deviceLabel({ deviceType: "Pixel 9", deviceOs: "Android", appVersion: "4.0.1" })).toBe("Pixel 9, Android, app 4.0.1");
    expect(deviceLabel({ deviceType: null, deviceOs: null, appVersion: null })).toBe("Device");
    expect(serverSummary(server)).toBe("1 library · 2 people · 1 device");
  });
});

describe("Immich OAuth confirmation", () => {
  it("accepts only the app's own callback and a valid server name", async () => {
    const { readAuthorizeRequest } = await import("@web-console-next/components/photos/immich");
    expect(readAuthorizeRequest("?server=home&redirect_uri=app.immich%3A%2F%2F%2Foauth-callback&state=s&code_challenge=c")).toEqual({
      server: "home", redirectUri: "app.immich:///oauth-callback", state: "s", codeChallenge: "c",
    });
    expect(readAuthorizeRequest("?server=home&redirect_uri=https%3A%2F%2Fevil.test")).toBeNull();
    expect(readAuthorizeRequest("?server=..&redirect_uri=app.immich%3A%2F%2F%2Foauth-callback")).toBeNull();
  });
});

describe("S3 presets in the connection form", () => {
  const field = (key: string, required = true) => ({ key, label: key === "accessKeyId" ? "Access key ID" : key === "secretAccessKey" ? "Secret access key" : key[0]!.toUpperCase() + key.slice(1), secret: /key/i.test(key), required });
  const s3 = {
    id: "s3-compatible",
    fields: [field("endpoint"), field("bucket"), field("region", false), field("accessKeyId"), field("secretAccessKey")],
    presets: [
      { id: "aws", label: "Amazon S3", endpoint: "https://s3.{region}.amazonaws.com", region: "{region}", variables: [{ key: "region", label: "Region", placeholder: "" }], notes: "" },
      { id: "minio", label: "MinIO", endpoint: null, region: "us-east-1", variables: [], notes: "" },
      { id: "other", label: "Other", endpoint: null, region: "auto", variables: [], notes: "" },
    ],
  } as unknown as StorageProviderManifest;
  const keys = { bucket: "photos", accessKeyId: "AKIA", secretAccessKey: "secret-key" };
  const form = (preset: string, values: Record<string, string> = {}, variables: Record<string, string> = {}) => ({ ...emptyKeys(s3, "backup"), preset, variables, values: { ...keys, ...values } });

  it("fill in the endpoint and region", () => {
    expect(keysCredentials(s3, form("aws", {}, { region: " EU-West-1 " }))).toEqual({ credentials: { ...keys, endpoint: "https://s3.eu-west-1.amazonaws.com", region: "eu-west-1" } });
    expect(keysCredentials(s3, form("minio", { endpoint: "https://m.example" }))).toEqual({ credentials: { ...keys, endpoint: "https://m.example", region: "us-east-1" } });
    expect(keysCredentials(s3, form("other", { endpoint: "https://m.example", region: "home" }))).toEqual({ credentials: { ...keys, endpoint: "https://m.example", region: "home" } });
  });

  it("ask only for what they do not know", () => {
    expect(["aws", "minio", "other"].map((p) => askedFields(s3, p).map((f) => f.key))).toEqual([
      ["bucket", "accessKeyId", "secretAccessKey"],
      ["endpoint", "bucket", "accessKeyId", "secretAccessKey"],
      ["endpoint", "bucket", "region", "accessKeyId", "secretAccessKey"],
    ]);
  });

  it("say what is missing or wrong, at the field it is about", () => {
    expect(keysCredentials(s3, form("aws"))).toEqual({ problems: { "var:region": "Enter the region." } });
    expect(keysCredentials(s3, form("aws", {}, { region: "a/b" }))).toEqual({ problems: { "var:region": "The region has only letters, digits and dashes." } });
    expect(keysCredentials(s3, form("minio", { endpoint: "http://x" }))).toEqual({ problems: { endpoint: "The address must start with https." } });
    expect(keysCredentials(s3, form("minio", { endpoint: "https://x", bucket: "My Photos" }))).toEqual({ problems: { bucket: expect.stringContaining("lowercase") } });
    expect(keysCredentials(s3, emptyKeys(s3, "backup"))).toEqual({ problems: { "var:region": "Enter the region.", bucket: "Enter the bucket.", accessKeyId: "Enter the access key ID.", secretAccessKey: "Enter the secret access key." } });
  });
});

describe("connection check result", () => {
  const r = (ok: boolean, error: string | null): ConnectionProbeReport => ({ connection: { label: "R2" } as StorageConnection, ok, checksumKind: "etag", quota: { usedBytes: null, totalBytes: null, source: "none" }, probes: [{ id: "prb_1", kind: "latency", ok, latencyMs: 42, error, at: "" }] });
  it.each([
    [r(true, null), "R2 works and answered in 42 ms."],
    [r(false, "auth: x"), "R2 no longer accepts its credentials. Reconnect it."],
    [r(false, "throttled: x"), "R2 is limiting requests right now. Try again in a few minutes."],
    [r(false, "unavailable: x"), "R2 did not answer as expected. Try again in a few minutes."],
  ])("%#", (report, line) => expect(probeSummary(report)).toBe(line));
});

describe("a form built from a provider's manifest", () => {
  const dav = {
    id: "webdav",
    fields: [{ key: "url", label: "Address", secret: false, required: true }, { key: "username", label: "User name", secret: false, required: true }, { key: "password", label: "App password", secret: true, required: true }],
    presets: [
      { id: "nextcloud", label: "Nextcloud", endpoint: "https://{host}/remote.php/dav/files/{username}", region: "", variables: [{ key: "host", label: "Server", placeholder: "" }], notes: "" },
      { id: "other", label: "Other", endpoint: null, region: "", variables: [], notes: "" },
    ],
  } as unknown as StorageProviderManifest;
  const form = { ...emptyKeys(dav, "backup"), variables: { host: " https://cloud.example.com:8443/ " }, values: { username: "ana maria", password: " pw " } };

  it("fills a preset's address from the server and the user name, and keeps a password as typed", () => {
    expect(keysCredentials(dav, form)).toEqual({ credentials: { url: "https://cloud.example.com:8443/remote.php/dav/files/ana%20maria", username: "ana maria", password: " pw " } });
  });
  it("asks for what is missing", () => {
    expect(keysCredentials(dav, emptyKeys(dav, "backup"))).toEqual({ problems: { "var:host": "Enter the server.", username: "Enter the user name.", password: "Enter the app password." } });
    expect(keysCredentials(dav, { ...form, preset: "other" })).toEqual({ problems: { url: "Enter the address." } });
  });
  it("wants an https address", () => {
    const other = (url: string) => keysCredentials(dav, { ...form, preset: "other", values: { ...form.values, url } });
    expect(other("http://nas.local/")).toEqual({ problems: { url: "The address must start with https." } });
    expect(other("nas")).toEqual({ problems: { url: "That address is not valid." } });
  });
});

describe("one connection's page", () => {
  const GB = 1024 ** 3;
  const con: StorageConnection = {
    id: "con_1", provider: "webdav", label: "NAS", account: "ana@nas.test", access: null, rootPath: "pixelroll", mode: "rw", role: "backup", capBytes: 10 * GB, priority: 5, tier: "hot",
    healthScore: 1, breaker: "closed", breakerReason: null, latencyMs: 90, checkedAt: null, failureDomain: { provider: "webdav:nas.test", location: "Home" }, quotaUsed: 5 * GB, quotaTotal: null, usedBytes: 5 * GB, nearlyFull: false, state: "active", createdAt: "2026-12-22T00:00:00Z",
  };

  it.each<[Partial<StorageConnection>, string]>([
    [{}, "Healthy"],
    [{ healthScore: 0.4 }, "Unreliable"],
    [{ breaker: "open", breakerReason: "auth" }, "Needs reconnecting"],
    [{ breaker: "open", breakerReason: "unavailable" }, "Not responding"],
    [{ state: "paused", breaker: "open" }, "Paused"],
    [{ state: "draining" }, "Being emptied"],
  ])("says how it is doing: %j", (over, label) => expect(connectionStatus({ ...con, ...over }).label).toBe(label));

  it("measures space against the lower of the limit and the provider's quota", () => {
    expect(spaceOf(con)).toEqual({ text: "5.0 GB of 10 GB", share: 0.5 });
    expect(spaceOf({ ...con, quotaTotal: 6 * GB }).text).toBe("5.0 GB of 6.0 GB");
    expect(spaceOf({ ...con, quotaUsed: 20 * GB }).share).toBe(1);
    expect(spaceOf({ ...con, capBytes: null })).toEqual({ text: "5.0 GB used", share: null });
    // A service that does not say how full it is: what PixelRoll wrote there counts.
    expect(spaceOf({ ...con, quotaUsed: null, usedBytes: GB })).toEqual({ text: "1.0 GB of 10 GB", share: 0.1 });
    expect(spaceOf({ ...con, quotaUsed: null, usedBytes: null }).text).toBe("Limit 10 GB");
    expect(spaceOf({ ...con, capBytes: null, quotaUsed: null, usedBytes: null }).text).toBe("Not known");
  });

  it("sends only what was changed", () => {
    const f = settingsOf(con);
    expect(settingsPatch(con, f)).toEqual({ patch: {} });
    expect(settingsPatch(con, { ...f, label: " Attic ", capGb: "1,5", priority: "9", location: "" })).toEqual({ patch: { label: "Attic", capBytes: 1.5 * GB, priority: 9, failureDomain: { location: null } } });
    expect(settingsPatch(con, { ...f, capGb: "" })).toEqual({ patch: { capBytes: null } });
    // A limit that is not a round number of GB is not changed by saving something else.
    const odd = { ...con, capBytes: 1_000_000_001 };
    expect(settingsPatch(odd, { ...settingsOf(odd), mode: "ro" })).toEqual({ patch: { mode: "ro" } });
    expect(settingsPatch(con, { ...f, label: " ", capGb: "lots" })).toEqual({ problems: ["Enter a name.", "The limit is a number of GB, or empty for no limit."] });
  });

  it("puts the probes of one check together", () => {
    const p = (at: string, kind: ConnectionProbe["kind"], ok: boolean): ConnectionProbe => ({ id: `${at}${kind}`, kind, ok, latencyMs: 80, error: null, at });
    expect(checksOf([p("t2", "auth", true), p("t2", "write", false), p("t1", "auth", true), p("t1", "latency", true)])).toEqual([
      { at: "t2", ok: false, text: "Failed on a test file" },
      { at: "t1", ok: true, text: "Passed, answered in 80 ms" },
    ]);
  });
});

describe("browsing a connection's files", () => {
  it("names the steps to a folder", () => {
    expect(pathSteps("")).toEqual([{ label: "All files", prefix: "" }]);
    expect(pathSteps("Trips/2024/")).toEqual([{ label: "All files", prefix: "" }, { label: "Trips", prefix: "Trips/" }, { label: "2024", prefix: "Trips/2024/" }]);
    expect([fileName("Trips/2024/"), fileName("Trips/a.jpg"), fileName("a.jpg"), fileName("a//")]).toEqual(["2024", "a.jpg", "a.jpg", "(no name)"]);
  });

  it("says how complete the list is", () => {
    const s = { state: "ready" as const, files: 50_000, seen: 0, listedAt: null, currentAt: null, error: null };
    expect(indexSummary(s)).toBe("50,000 files");
    expect(indexSummary({ ...s, state: "listing", seen: 1200 })).toBe("Listing files: 1,200 so far.");
    expect(indexSummary({ ...s, state: "waiting" })).toBe("Listing files. This can take a while.");
    expect(indexSummary({ ...s, error: "unavailable: x" })).toMatch(/could not look/);
  });
});

describe("transfers", () => {
  const t: StorageTransfer = { id: "trf_1", kind: "move", state: "failed", from: { connectionId: "con_1", ref: "r", name: "a.jpg" }, to: { connectionId: "con_2", name: "a.jpg" }, sizeBytes: 1, attempts: 1, error: "name_taken: x", verifiedBy: null, createdAt: "", finishedAt: null, nextTryAt: null };

  it("say what happened, and that a file that was not moved is still there", () => {
    expect(transferDetail(t)).toBe("A file with that name is already there. The file is still where it was.");
    expect(transferDetail({ ...t, kind: "copy" })).toBe("A file with that name is already there.");
    expect(transferDetail({ ...t, state: "queued", error: "unavailable: x" })).toBe("It was interrupted. It is tried again soon.");
    expect(transferDetail({ ...t, state: "queued", error: null })).toBe("");
    expect(transferDetail({ ...t, state: "done", error: null, verifiedBy: "reading" })).toMatch(/reading the copy back/);
  });

  it("go only to connections that take files", () => {
    const c = (id: string, over: Partial<StorageConnection> = {}) => ({ id, state: "active", mode: "rw", ...over }) as StorageConnection;
    const all = [c("a"), c("b"), c("c", { mode: "ro" }), c("d", { state: "draining" }), c("e", { mode: "append" })];
    expect(destinations(all[0]!, all).map((x) => x.id)).toEqual(["b", "e"]);
  });
});

it("builds an Azure account's address from its name", () => {
  const m = {
    id: "azure-blob", displayName: "Azure Blob container", connect: "keys", access: [], notes: "", capabilities: {} as never,
    fields: [{ key: "url", label: "Address", secret: false, required: true }, { key: "account", label: "Storage account", secret: false, required: true }, { key: "container", label: "Container", secret: false, required: true }, { key: "accountKey", label: "SAS token or account key", secret: true, required: true }],
    presets: [{ id: "global", label: "Azure", endpoint: "https://{account}.blob.core.windows.net", region: "", variables: [], notes: "" }],
  } as StorageProviderManifest;
  const f = { label: "", preset: "global", variables: {}, role: "backup" as const };
  expect(keysCredentials(m, { ...f, values: { account: " acc ", container: "photos", accountKey: "k" } })).toEqual({ credentials: { url: "https://acc.blob.core.windows.net", account: "acc", container: "photos", accountKey: "k" } });
  expect(keysCredentials(m, { ...f, values: {} })).toEqual({ problems: { account: "Enter the storage account.", container: "Enter the container.", accountKey: "Enter the SAS token or account key." } });
});

describe("a file refused for its size", () => {
  it("is told the limit, and what to do instead", () => {
    expect(uploadErrorMessage("large_upload_unsupported", 2 * 1024 ** 3)).toBe("Your storage takes files of up to 2 GB from PixelRoll. Add storage that takes larger ones, then try again.");
    expect(uploadErrorMessage("large_upload_unsupported")).toMatch(/takes no file this large.*Add storage/);
    expect(uploadErrorMessage("payload_too_large")).toMatch(/95 MB.*Load the page again/);
    expect(photosErrorMessage("payload_too_large", "")).toMatch(/4 GB.*by itself/);
  });
});
