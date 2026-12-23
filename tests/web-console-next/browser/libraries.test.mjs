// Libraries, policies and apps, end to end in a browser (PXC2).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { API, AT, act, chromium, faults, open, settle } from "./lib.mjs";

const ORG = "org_588df0a755204f96a6bf0da326e9daa0";
const api = async (path) => (await (await fetch(`${API}/v1/organizations/${ORG}${path}`, { headers: { authorization: "Bearer usr_owner" } })).json()).data;
const choose = async (page, trigger, option) => {
  await page.getByLabel(trigger, { exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
};

let browser;
before(async () => (browser = await chromium.launch()));
after(() => browser.close());

test("a policy built in the form is the same JSON through the API, and in the form again", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/storage/policies`);
  await page.getByRole("link", { name: "New policy" }).click();
  await page.getByRole("button", { name: /^Two services/ }).click();
  await page.getByRole("heading", { name: "Rule 1" }).waitFor();
  // Favourites that are videos over 1.5 GB get three copies, and come first.
  await page.getByRole("button", { name: "Add a rule" }).click();
  await page.getByRole("button", { name: "Only some photos" }).last().click();
  await page.getByRole("button", { name: "And", exact: true }).click();
  await page.getByRole("button", { name: "And", exact: true }).click();
  await choose(page, "Rule 2, condition 3", "Larger than");
  await page.getByLabel("Rule 2, Larger than", { exact: true }).fill("1.5");
  await choose(page, "Rule 2, Larger than, unit", "GB");
  await page.getByLabel("Rule 2, number of copies 1").fill("0");
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByText("1 to 10.").waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Rule 2, number of copies 1");
  await page.getByLabel("Rule 2, number of copies 1").fill("3");
  await page.getByRole("button", { name: "Move rule 2 up" }).click();
  await page.getByLabel("Name").fill("Safe & sound");
  await page.getByText("The same as JSON").click();
  const written = await page.getByTestId("policy-json").innerText();
  await page.getByRole("button", { name: "Save" }).click();
  await page.waitForURL(/policies\/plc_/);
  const id = page.url().split("/").at(-1);
  const kept = (await api("/storage/policies")).find((p) => p.id === id);
  assert.equal(JSON.stringify(kept.rules), JSON.stringify(JSON.parse(written).rules));
  assert.deepEqual(kept.rules[0].match, { kind: "video", favourite: true, size_gt: 1.5 * 1024 ** 3 });
  await page.reload();
  await page.getByText("The same as JSON").click();
  assert.equal(await page.getByTestId("policy-json").innerText(), written);
  assert.equal(await page.getByRole("button", { name: "Save" }).isDisabled(), true, "nothing was changed by reading it");
  assert.deepEqual(page.problems, []);
});

test("the trial shows where recent photos would go by rules that are not saved", async () => {
  const [policy] = await api("/storage/policies");
  const page = await open(browser);
  await page.goto(`${AT}/storage/policies/${policy.id}`);
  const list = page.getByRole("list", { name: "Newest photos and where they would go" });
  await list.getByText("Rule 2").first().waitFor();
  const before = await list.getByRole("listitem").first().innerText();
  assert.match(before, /Family R2|Backblaze|NAS/);
  await page.getByLabel("Rule 2, number of copies 1").fill("9");
  await page.getByText(/would lack a copy/).waitFor();
  await page.getByText(/Rule 2: The pool has 3 usable connections for 9 copies/).waitFor();
  assert.equal((await api("/storage/policies"))[0].version, policy.version, "trying saves nothing");
});

test("two people change one policy: the second is told, and nothing is written over", async () => {
  const [policy] = await api("/storage/policies");
  const page = await open(browser);
  await page.goto(`${AT}/storage/policies/${policy.id}`);
  await page.getByLabel("Name").fill("Mine");
  await fetch(`${API}/v1/organizations/${ORG}/storage/policies/${policy.id}`, { method: "PATCH", headers: { authorization: "Bearer usr_admin", "content-type": "application/json" }, body: JSON.stringify({ name: "Theirs" }) });
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByText(/Somebody else changed this policy/).waitFor();
  // The policies are read again now; what was typed and what was said about it stay.
  await page.waitForTimeout(700);
  await page.getByText(/Somebody else changed this policy/).waitFor();
  assert.equal(await page.getByLabel("Name").inputValue(), "Mine");
  assert.equal((await api("/storage/policies"))[0].name, "Theirs");
});

test("a library is renamed and given a policy by its owner", async () => {
  const [policy] = await api("/storage/policies");
  const page = await open(browser);
  await page.goto(`${AT}/libraries`);
  await page.getByRole("main").getByRole("link", { name: "Photos", exact: true }).click();
  await page.getByLabel("Name").fill("Asha’s photos");
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByRole("heading", { level: 1, name: "Asha’s photos" }).waitFor();
  await choose(page, "Policy", policy.name);
  await page.getByText(/Its photos are looked at again/).first().waitFor();
  const { libraries } = await api("/photos/tenants/current");
  assert.deepEqual([libraries[0].name, libraries[0].policyId], ["Asha’s photos", policy.id]);
  // Those of the workspace can be let in, by name.
  await page.getByLabel("Let somebody in").click();
  assert.deepEqual((await page.getByRole("option").allInnerTexts()).sort(), ["Lin Wei", "Tomás Rey"]);
});

test("a new library is made, and encryption is not offered where the server does not offer it", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/libraries`);
  await page.getByRole("link", { name: "New library" }).click();
  await page.getByLabel("Name").fill("Holidays");
  await page.waitForLoadState("networkidle");
  assert.equal(await page.getByRole("radio").count(), 0);
  assert.equal(await page.getByText(/encrypt/i).count(), 0);
  // Nor does the server take one from somebody who asks it directly.
  const encryption = { keyId: "0123456789abcdef", keyCheck: "0".repeat(32), kdf: { name: "PBKDF2", hash: "SHA-256", iterations: 600_000, salt: Buffer.alloc(16).toString("base64") }, wrappedKey: Buffer.alloc(60).toString("base64") };
  const before = (await api("/photos/tenants/current")).libraries.length;
  const asked = await fetch(`${API}/v1/organizations/${ORG}/photos/libraries`, { method: "POST", headers: { authorization: "Bearer usr_owner", "content-type": "application/json" }, body: JSON.stringify({ name: "Papers", encryption, recoveryKeySaved: true }) });
  assert.deepEqual([asked.status, (await asked.json()).error.code], [409, "feature_off"]);
  assert.equal((await api("/photos/tenants/current")).libraries.length, before);
  await settle(page);
  assert.deepEqual(await faults(page), []);
  await page.getByRole("button", { name: "Make the library" }).click();
  await page.getByRole("heading", { level: 1, name: "Holidays" }).waitFor();
  assert.deepEqual(page.problems, []);
});

test("the apps page leads to Immich servers", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/apps`);
  await page.getByRole("link", { name: "Immich servers" }).click();
  await page.waitForURL(`${AT}/immich`);
});

test("a policy is read, not changed, by a member", async () => {
  const [policy] = await api("/storage/policies");
  const page = await open(browser, { who: "usr_viewer" });
  await page.goto(`${AT}/storage/policies/${policy.id}`);
  await page.getByText(/Only owners and admins of this workspace can change policies/).waitFor();
  await page.getByText(/Every photo: 2 copies in All storage/).waitFor();
  assert.equal(await page.getByRole("button", { name: "Save" }).count(), 0);
});

test("a library's owner downloads everything in it", async () => {
  const mine = (await (await fetch(`${API}/v1/organizations/${ORG}/photos/tenants`, { method: "POST", headers: { authorization: "Bearer usr_owner" } })).json()).data.libraries.find((l) => l.role === "owner");
  const page = await open(browser);
  await page.goto(`${AT}/libraries/${mine.id}`);
  await page.getByRole("button", { name: "Prepare the files" }).click();
  const files = page.getByRole("list", { name: "Files to download" });
  await files.getByText(/^File 1 of/).waitFor();
  const [zip] = await Promise.all([page.waitForEvent("download"), files.getByRole("button", { name: "Download file 1", exact: true }).click()]);
  assert.match(zip.suggestedFilename(), /\.zip$/);
  await files.getByText("Downloaded").waitFor();
  assert.deepEqual(page.problems, []);
});

test("a lock nobody can take off asks first, and is then on the photos; pieces say what they mean", async () => {
  const [policy] = await api("/storage/policies");
  const page = await open(browser);
  await page.goto(`${AT}/storage/policies/${policy.id}`);
  const last = page.getByRole("group", { name: /^Rule/ }).last();
  await last.getByRole("switch", { name: "Lock a copy against deletion" }).click();
  await last.getByLabel("For how many days").fill("0");
  await page.getByRole("button", { name: "Save" }).click();
  await last.getByText("1 to 3,650 days.").waitFor();
  await last.getByLabel("For how many days").fill("2");
  await last.getByRole("radio", { name: /Nobody can take it off/ }).click();
  await settle(page);
  assert.deepEqual(await faults(page), []);
  await page.getByRole("button", { name: "Save" }).click();
  const ask = page.getByRole("dialog", { name: "Lock photos so that nobody can delete them?" });
  await ask.getByText(/is locked for 2 days/).waitFor();
  await ask.getByRole("button", { name: "Cancel" }).click();
  assert.equal((await api("/storage/policies"))[0].version, policy.version, "nothing is locked without a yes");
  await page.getByRole("button", { name: "Save" }).click();
  await ask.getByRole("button", { name: "Lock them" }).click();
  await page.getByText(/^Saved\./).first().waitFor();
  assert.deepEqual((await api("/storage/policies"))[0].rules.at(-1).lock?.mode, "compliance");

  // The same policy again, with another name only: already said yes to.
  await page.getByLabel("Name", { exact: true }).fill("Locked");
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByRole("heading", { level: 1, name: "Locked" }).waitFor();

  // The locked rule stays as it is, but without the rule before it more photos come to it.
  const same = (await api("/storage/policies"))[0];
  assert.ok(same.rules.length > 1);
  await page.getByRole("button", { name: "Remove rule 1" }).click();
  await page.getByRole("button", { name: "Save" }).click();
  await ask.getByText(/is locked for 2 days/).waitFor();
  await ask.getByRole("button", { name: "Cancel" }).click();
  assert.deepEqual((await api("/storage/policies"))[0], same);
  await page.reload();

  let held;
  for (let i = 0; i < 60 && !held; i++) {
    const r = await fetch(`${API}/v1/organizations/${ORG}/photos/search`, { method: "POST", headers: { authorization: "Bearer usr_owner", "content-type": "application/json" }, body: "{}" });
    held = (await r.json()).data.find((a) => a.copies.lockedUntil);
    if (!held) await page.waitForTimeout(500);
  }
  assert.ok(held, "a copy is locked");
  await page.goto(`${AT}/photos?photo=${held.id}`);
  await page.getByRole("button", { name: "Show details" }).click();
  await page.getByText(/One copy is locked\./).waitFor();

  // Pieces, tried and not saved.
  await page.goto(`${AT}/storage/policies/${policy.id}`);
  await last.getByRole("switch", { name: "Keep photos in pieces" }).click();
  await last.getByLabel("Pieces that give a photo back").fill("2");
  await last.getByLabel("Pieces that may be lost").fill("1");
  await last.getByText(/That is 3 pieces, each on a connection of its own, and 1.5 times/).waitFor();
  await page.getByRole("list", { name: "Newest photos and where they would go" }).getByText(/3 of 3 pieces/).first().waitFor();
  await settle(page);
  assert.deepEqual(await faults(page), []);
  assert.deepEqual(page.problems, []);
});

test("the ways around a policy that bring photos to such a lock ask too", async () => {
  const locked = (await api("/storage/policies")).find((p) => p.rules.some((r) => r.lock?.mode === "compliance"));
  const send = async (method, path, body) => assert.ok((await fetch(`${API}/v1/organizations/${ORG}${path}`, { method, headers: { authorization: "Bearer usr_owner", "content-type": "application/json" }, body: JSON.stringify(body) })).ok, path);
  const { lock, ...open_ } = locked.rules.at(-1);
  await send("POST", "/storage/policies", { name: "Not locked", rules: [open_] });
  const free = (await api("/storage/policies")).find((p) => p.name === "Not locked");
  const mine = async () => (await api("/photos/tenants/current")).libraries.find((l) => l.role === "owner");
  await send("PATCH", `/photos/libraries/${(await mine()).id}`, { policyId: free.id });

  const page = await open(browser);
  const ask = page.getByRole("dialog", { name: "Lock photos so that nobody can delete them?" });
  await page.goto(`${AT}/libraries/${(await mine()).id}`);
  await choose(page, "Policy", locked.name);
  await ask.getByText(/is locked for 2 days/).waitFor();
  await settle(page);
  assert.deepEqual(await faults(page), []);
  await ask.getByRole("button", { name: "Cancel" }).click();
  await ask.waitFor({ state: "detached" });
  assert.equal((await mine()).policyId, free.id);
  // The server asks it of everybody, not only of who uses these pages.
  const bare = await fetch(`${API}/v1/organizations/${ORG}/photos/libraries/${(await mine()).id}`, { method: "PATCH", headers: { authorization: "Bearer usr_owner", "content-type": "application/json" }, body: JSON.stringify({ policyId: locked.id }) });
  assert.deepEqual([bare.status, (await bare.json()).error.code], [409, "confirmation_required"]);
  assert.equal((await mine()).policyId, free.id);
  await choose(page, "Policy", locked.name);
  await ask.getByText(/is locked for 2 days/).waitFor();
  // Somebody makes it longer while the question is open: that is not what was said yes to.
  await send("PATCH", `/storage/policies/${locked.id}`, { rules: locked.rules.map((r) => (r.lock ? { ...r, lock: { ...r.lock, days: 3 } } : r)), acceptCompliance: true });
  await ask.getByRole("button", { name: "Lock them" }).click();
  await ask.getByText(/is locked for 3 days/).waitFor();
  assert.equal((await mine()).policyId, free.id);
  await ask.getByRole("button", { name: "Lock them" }).click();
  await page.getByText(/^Saved\./).first().waitFor();
  assert.equal((await mine()).policyId, locked.id);

  const pool = async () => (await api("/storage/pools")).find((p) => p.id === lock.pool);
  const was = await pool();
  await page.goto(`${AT}/storage/pools`);
  await page.getByRole("button", { name: `Edit ${was.name}` }).click();
  const edit = page.getByRole("dialog", { name: `Edit ${was.name}` });
  await edit.getByRole("checkbox", { name: /^Family R2/ }).click();
  await edit.getByRole("button", { name: "Save" }).click();
  await ask.getByRole("button", { name: "Cancel" }).click();
  await ask.waitFor({ state: "detached" });
  assert.deepEqual(await pool(), was);
  const direct = await fetch(`${API}/v1/organizations/${ORG}/storage/pools/${was.id}`, { method: "PATCH", headers: { authorization: "Bearer usr_owner", "content-type": "application/json" }, body: JSON.stringify({ connectionIds: was.connectionIds.slice(1) }) });
  assert.deepEqual([direct.status, (await direct.json()).error.code], [409, "confirmation_required"]);
  await edit.getByRole("button", { name: "Save" }).click();
  await ask.getByRole("button", { name: "Lock them" }).click();
  await page.getByText(`${was.name} is saved.`).first().waitFor();
  assert.equal((await pool()).connectionIds.length, was.connectionIds.length - 1);

  // The last bucket that can lock stays while a policy locks there.
  await edit.waitFor({ state: "detached" });
  const alone = await pool();
  await page.getByRole("button", { name: `Edit ${was.name}` }).click();
  await edit.getByRole("checkbox", { name: /^Backblaze/ }).click();
  await edit.getByRole("button", { name: "Save" }).click();
  await edit.getByText(/no bucket in it could/).waitFor();
  assert.deepEqual(await pool(), alone);
  await edit.getByRole("button", { name: "Cancel" }).click();

  // Renamed from a page that has not heard of it: what somebody else took out stays out.
  const out = (await api("/storage/connections")).find((c) => c.label === "NAS in the hall").id;
  assert.ok((await pool()).connectionIds.includes(out));
  await page.reload();
  await page.getByRole("button", { name: `Edit ${was.name}` }).click();
  await send("PATCH", `/storage/pools/${was.id}`, { connectionIds: was.connectionIds.filter((c) => c !== out), acceptCompliance: true });
  await edit.getByLabel("Name").fill("Renamed");
  await edit.getByRole("button", { name: "Save" }).click();
  await edit.waitFor({ state: "detached" });
  assert.deepEqual([(await pool()).name, (await pool()).connectionIds.includes(out)], ["Renamed", false]);

  // Emptying a connection makes its copies anew elsewhere, and locks those.
  await send("PATCH", `/storage/pools/${was.id}`, { connectionIds: was.connectionIds, acceptCompliance: true });
  const full = (await api("/storage/connections")).find((c) => c.label === "Backblaze");
  await page.goto(`${AT}/storage/${full.id}`);
  await page.getByRole("button", { name: "Empty it" }).click();
  await page.getByRole("dialog").getByText(/locked in its new place too, until the day its lock ends now/).waitFor();
  await settle(page);
  assert.deepEqual(await faults(page), []);
  await page.getByRole("button", { name: "Cancel" }).click();

  // Whoever makes a library while such a policy is everybody's is told.
  await send("PATCH", `/storage/policies/${locked.id}`, { isDefault: true, acceptCompliance: true });
  await page.goto(`${AT}/libraries/new`);
  await page.getByText("Its photos will be locked").waitFor();
  await settle(page);
  assert.deepEqual(await faults(page), []);
  assert.deepEqual(page.problems, []);
});
