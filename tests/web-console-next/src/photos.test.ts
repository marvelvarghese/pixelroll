import {
  bucketLabel,
  copiesLabel,
  copiesTone,
  defaultRole,
  formatBytes,
  photosErrorMessage,
  readConnectReturn,
  s3Problems,
  totalPhotos,
  EMPTY_S3,
} from "@web-console-next/components/photos/photos";
import { buildNavSections } from "@web-console-next/components/shell/nav-items";
import type { StorageConnection } from "@saas/contracts/photos";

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
    expect(readConnectReturn(`?storageCredential=${ref}&provider=google-drive`)).toEqual({ ref });
    expect(readConnectReturn(`?storageCredential=isc_bad&provider=google-drive`)).toBeNull();
    expect(readConnectReturn(`?storageCredential=${ref}&provider=other`)).toBeNull();
    expect(readConnectReturn("?connectError=denied")).toEqual({ error: "Google Drive access was not granted." });
    expect(readConnectReturn("")).toBeNull();
  });

  it("checks the S3 form before sending it", () => {
    expect(s3Problems(EMPTY_S3).length).toBeGreaterThan(0);
    expect(s3Problems({ ...EMPTY_S3, endpoint: "https://a.r2.cloudflarestorage.com", bucket: "photos", accessKeyId: "AKIA", secretAccessKey: "secret-key" })).toEqual([]);
    expect(s3Problems({ ...EMPTY_S3, endpoint: "http://x", bucket: "photos", accessKeyId: "A", secretAccessKey: "secret-key" })).toContain("The endpoint must be an https URL.");
  });

  it("turns API codes into plain messages", () => {
    expect(photosErrorMessage("no_connections", "x")).toMatch(/storage connection/);
    expect(photosErrorMessage("something_else", "fallback")).toBe("fallback");
  });
});

describe("Photos in the sidebar", () => {
  it.each([true, false])("leads with Photos and Storage (solo: %s)", (solo: boolean) => {
    const s = buildNavSections({ orgSlug: "acme" }, solo);
    expect(s[0]!.id).toBe("photos");
    expect(s[0]!.links.map((l) => l.href)).toEqual(["/orgs/acme/photos", "/orgs/acme/storage", "/orgs/acme/immich"]);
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
