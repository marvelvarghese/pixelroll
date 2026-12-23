import type { SharedLink } from "@saas/contracts/photos";
import { formOfLink, keyFrom, linkAddress, linkInput, linkText, newLinkForm, spanOf } from "@web-console-next/components/photos/sharing";

const now = Date.parse("2026-01-10T12:00:00.000Z");
const link = (more: Partial<SharedLink> = {}): SharedLink => ({ id: "shl_1", kind: "album", albumId: "alb_1", assetCount: null, description: null, hasPassword: false, allowUpload: false, allowDownload: false, showMetadata: false, uploads: 0, expiresAt: null, expired: false, createdAt: "2026-01-01T00:00:00.000Z", ...more });

test("a link's key is after the #, and only a whole one is taken", () => {
  const key = "A".repeat(42) + "_";
  const address = linkAddress("https://photos.test", key);
  expect(new URL(address).pathname + new URL(address).search).toBe("/share");
  expect(keyFrom(new URL(address).hash)).toBe(key);
  for (const bad of ["", "#", "#short", `#${key}/../x`, `#${key}?a`]) expect(keyFrom(bad)).toBeNull();
});

test("a new link says little, ends in 30 days, and never downloads what it does not describe", () => {
  expect(linkInput(newLinkForm(), now)).toEqual({ description: null, expiresAt: "2026-02-09T12:00:00.000Z", showMetadata: false, allowDownload: false, allowUpload: false });
  expect(linkInput({ ...newLinkForm(), allowDownload: true }, now)).toMatchObject({ allowDownload: false });
  expect(linkInput({ ...newLinkForm(), password: "abc", expires: "date", date: "2026-01-09" }, now)).toEqual({ problems: { password: expect.any(String), date: expect.any(String) } });
});

test("changing a link leaves its password and end as they are unless asked", () => {
  const f = formOfLink(link({ hasPassword: true, expiresAt: "2026-03-01T00:00:00.000Z", showMetadata: true }));
  const input = linkInput(f, now);
  expect(input).not.toHaveProperty("password");
  expect(input).not.toHaveProperty("expiresAt");
  expect(linkInput({ ...f, dropPassword: true, expires: "never" }, now)).toMatchObject({ password: null, expiresAt: null });
});

test("what a link allows, in a line", () => {
  expect(linkText(link({ hasPassword: true, allowUpload: true, uploads: 1 }))).toBe("No end date · password · visitors can add photos · 1 photo added by visitors");
  expect(linkText(link({ expired: true, expiresAt: "2026-01-01T00:00:00.000Z" }))).toBe("Expired");
});

test("an album's months, whichever way it is ordered", () => {
  expect(spanOf({ from: "2023-05-02T00:00:00.000Z", to: "2023-05-30T00:00:00.000Z" })).toBe("May 2023");
  expect(spanOf({ from: "2023-05-02T00:00:00.000Z", to: "2024-01-01T00:00:00.000Z" })).toBe("May 2023 to January 2024");
  expect(spanOf({ from: null, to: null })).toBeNull();
});
