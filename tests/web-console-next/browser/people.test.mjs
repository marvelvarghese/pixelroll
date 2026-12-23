// Letting people into a workspace, end to end in a browser (PXC-12), with the
// single-person mode as it is live:
//   SCENE=demo PHOTOS=6, freshly started
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { API, AT, CONSOLE, DESKTOP, PHONE, chromium, open, settle } from "./lib.mjs";

const ORG = "org_588df0a755204f96a6bf0da326e9daa0";
const api = async (path, who = "usr_owner") => {
  const r = await fetch(`${API}/v1/organizations/${ORG}${path}`, { headers: { authorization: `Bearer ${who}` } });
  return { status: r.status, data: (await r.json()).data };
};
let browser;
before(async () => (browser = await chromium.launch()));
after(() => browser.close());

async function invite(page, { role = "Member", email } = {}) {
  await page.getByRole("button", { name: "Invite" }).click();
  await page.getByRole("radio", { name: new RegExp(`^${role}`) }).check();
  if (email) await page.getByLabel("Only for this e-mail address").fill(email);
  await page.getByRole("button", { name: "Make link" }).click();
  const link = await page.getByLabel("The link").inputValue();
  await page.getByRole("button", { name: "Done" }).click();
  return link;
}
async function signIn(page, email) {
  await page.getByRole("textbox", { name: "Email address" }).fill(email);
  await page.getByRole("button", { name: "Email me a code" }).click();
  await page.getByLabel("Code from the email").fill("123456");
  await page.getByRole("button", { name: "Sign in" }).click();
}

/** Invitations that wait in the tab. */
const kept = (page) => page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.endsWith(".invitation")));

test("somebody without an account opens the link, signs up, joins, and can go between two workspaces", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/people`);
  const link = await invite(page);
  assert.match(link, new RegExp(`^${CONSOLE}/join#${ORG}\\.[0-9a-f]{64}$`));
  await page.getByText("Whoever has the link", { exact: true }).waitFor();

  const guest = await open(browser, { who: null });
  const asked = [];
  guest.on("request", (r) => asked.push(r.url() + (r.headers().referer ?? "")));
  await guest.goto(link);
  await guest.getByRole("heading", { name: "You have been invited" }).waitFor();
  assert.equal(guest.url(), `${CONSOLE}/join`, "the secret is out of the address");
  await guest.getByRole("button", { name: "Sign in or sign up" }).click();
  await signIn(guest, "mira@example.com");
  await guest.getByRole("heading", { name: "Join Menon family" }).waitFor();
  assert.equal(await guest.getByRole("button", { name: "Join", exact: true }).isDisabled(), true, "the others see a name");
  await guest.getByLabel("Your name").fill("Mira");
  await guest.getByRole("button", { name: "Join", exact: true }).click();
  await guest.waitForURL(`${AT}/home`);
  // Storage is there already; photos of their own are not.
  await guest.getByRole("heading", { name: "Your photos will be here", exact: true }).waitFor();
  const secret = link.split(".").at(-1);
  assert.deepEqual(asked.filter((u) => u.includes(secret)), []);

  await guest.getByRole("button", { name: "Workspace: Menon family" }).click();
  await guest.getByRole("menuitem", { name: /mira Your own/ }).click();
  await guest.waitForURL(/\/orgs\/personal-usr-/);
  await guest.getByRole("heading", { name: "Your photos will be here. Start with storage" }).waitFor();

  await page.reload();
  await page.getByText("Mira", { exact: true }).first().waitFor();
  assert.equal(await page.getByText("Whoever has the link", { exact: true }).count(), 0);
  const { data } = await api("/members");
  assert.equal(JSON.stringify(data).includes("@"), false);

  // The same link again, for somebody else.
  const late = await open(browser, { who: "usr_viewer" });
  await late.goto(link);
  await late.getByText(/in Menon family already|does not work/).waitFor();
  assert.deepEqual([...page.problems, ...guest.problems], []);
});

test("a link for one address does not work for another, and a cancelled one for nobody", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/people`);
  const link = await invite(page, { email: "noor@example.com", role: "Admin" });
  const guest = await open(browser, { who: null, viewport: PHONE });
  await guest.goto(`${CONSOLE}/login`);
  await signIn(guest, "someone@example.com");
  await guest.waitForURL(/\/home$/);
  await guest.goto(link);
  await guest.getByText("This invitation does not work").waitFor();
  const session = await guest.evaluate(() => localStorage.getItem("pixelroll.next.token"));
  await guest.getByRole("button", { name: "Use another account" }).click();
  await guest.waitForURL(/\/login/);
  const after = async () => (await fetch(`${API}/v1/auth/profile`, { headers: { authorization: `Bearer ${session}` } })).status;
  for (let i = 0; i < 20 && (await after()) === 200; i++) await guest.waitForTimeout(100);
  assert.equal(await after(), 401, "that session is over");
  await signIn(guest, "noor@example.com");
  await guest.getByRole("heading", { name: "Join Menon family" }).waitFor();

  await page.getByRole("button", { name: "Cancel the invitation for noor@example.com" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel invitation" }).click();
  await page.getByText("Invitation cancelled").first().waitFor();
  await guest.getByLabel("Your name").fill("Noor");
  await guest.getByRole("button", { name: "Join", exact: true }).click();
  await guest.getByText("This invitation does not work").waitFor();
  // Left behind, it does not lead whoever signs in next in this tab back to it.
  await guest.getByRole("button", { name: "Go to PixelRoll" }).click();
  await guest.waitForURL(/\/orgs\//);
  assert.deepEqual(await kept(guest), []);
});

test("saying not now leaves the invitation as good as it was", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/people`);
  const link = await invite(page);
  for (const who of [null, "usr_viewer"]) {
    const guest = await open(browser, { who });
    await guest.goto(link);
    // One who is in already has nothing to say no to.
    if (who) {
      await guest.getByText("in Menon family already").waitFor();
      assert.equal(await guest.getByRole("button", { name: "Not now" }).count(), 0);
      continue;
    }
    await guest.getByRole("button", { name: "Not now" }).click();
    await guest.waitForURL((u) => u.pathname !== "/join");
    assert.deepEqual(await kept(guest), []);
    await guest.goto(link);
    await guest.getByRole("button", { name: "Sign in or sign up" }).click();
    await signIn(guest, "later@example.com");
    await guest.getByRole("button", { name: "Not now" }).click();
    await guest.waitForURL(/\/orgs\//);
    assert.deepEqual(await kept(guest), []);
    await guest.goto(link);
    await guest.getByRole("button", { name: "Join", exact: true }).waitFor();
  }
  assert.ok((await api("/invitations")).data.invitations.some((i) => i.status === "pending"));
});

test("a member sees who is here but manages nobody; an admin cannot make an owner", async () => {
  const member = await open(browser, { who: "usr_viewer" });
  await member.goto(`${AT}/people`);
  await member.getByText("Lin Wei (you)").waitFor();
  assert.equal(await member.getByRole("button", { name: "Invite" }).count(), 0);
  assert.equal(await member.getByRole("button", { name: /^Remove/ }).count(), 0);
  const admin = await open(browser, { who: "usr_admin" });
  await admin.goto(`${AT}/people`);
  await admin.getByLabel("Role of Lin Wei").click();
  assert.deepEqual(await admin.getByRole("option").allInnerTexts(), ["Member", "Admin"]);
  await admin.keyboard.press("Escape");
  const owner = await open(browser);
  await owner.goto(`${AT}/people`);
  await owner.getByLabel("Role of Tomás Rey").click();
  await owner.getByRole("option", { name: "Owner" }).click();
  await owner.getByRole("dialog", { name: "Make Tomás Rey an owner?" }).getByRole("button", { name: "Cancel" }).click();
  assert.deepEqual((await api("/members")).data.members.find((m) => m.subjectId === "usr_admin").roles.map((r) => r.role), ["admin"]);
  assert.equal(await admin.getByRole("button", { name: "Remove Asha Menon" }).count(), 0);
});

test("whoever is removed is out at once; the last owner has no way to leave", async () => {
  const lin = await open(browser, { who: "usr_viewer" });
  await lin.goto(`${AT}/photos`);
  await lin.getByText("No photos yet").waitFor();
  // An album each way, so that there is something to end.
  const say = async (who, method, path, body) => (await (await fetch(`${API}/v1/organizations/${ORG}${path}`, { method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json" }, body: JSON.stringify(body) })).json()).data;
  const hers = await say("usr_owner", "POST", "/photos/albums", { name: "Hers" });
  await say("usr_owner", "PUT", `/photos/albums/${hers.id}/members/usr_viewer`, { role: "viewer" });
  const lins = await say("usr_viewer", "POST", "/photos/albums", { name: "Lins" });
  await say("usr_viewer", "PUT", `/photos/albums/${lins.id}/members/usr_owner`, { role: "viewer" });
  assert.equal((await api("/photos/albums", "usr_viewer")).data.length, 2);

  // Before leaving, their library is there to take along.
  await lin.goto(`${AT}/people`);
  await lin.getByRole("button", { name: "Leave" }).click();
  await lin.getByRole("link", { name: "Download your library first" }).click();
  await lin.waitForURL(/libraries\/lib_.*#download/);
  await lin.getByRole("button", { name: "Prepare the files" }).click();
  await lin.getByText("There are no photos in this library.").waitFor();

  const page = await open(browser);
  await page.goto(`${AT}/people`);
  assert.equal(await page.getByRole("button", { name: "Leave" }).count(), 0);
  await page.getByRole("button", { name: "Remove Lin Wei" }).click();
  await page.getByText(/No photo is deleted/).waitFor();
  await page.getByText("Sharing ends: 1 shared album.").waitFor();
  await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
  await page.getByText("Removed").first().waitFor();
  assert.equal((await api("/photos/timeline/buckets", "usr_viewer")).status, 404);
  assert.equal((await api("/members", "usr_viewer")).status, 404);
  await lin.reload();
  await lin.getByText("You are not in this workspace").or(lin.getByText(/Setting up|connect your storage/)).first().waitFor();

  // Let in again: their own album is still theirs, and nothing of others is.
  const { token } = await say("usr_owner", "POST", "/invitations", { role: "builder" });
  await say("usr_viewer", "POST", "/invitations/accept", { token });
  assert.deepEqual((await api("/photos/albums", "usr_viewer")).data.map((a) => [a.name, a.shared]), [["Lins", false]]);
  assert.deepEqual((await api("/photos/albums")).data.map((a) => a.name), ["Hers"]);
});

test("a full plan says so in plain words", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/people`);
  await page.getByText("Asha Menon (you)").waitFor();
  for (let n = (await api("/members")).data.members.length + (await api("/invitations")).data.invitations.filter((i) => i.status === "pending").length; n < 6; n++) await invite(page);
  await page.getByRole("button", { name: "Invite" }).click();
  await page.getByRole("button", { name: "Make link" }).click();
  await page.getByText("Your plan has no room for another person.").waitFor();
  assert.deepEqual(page.problems, []);
});

test("every way to sign out ends the session on the server too", async () => {
  const menu = (trigger) => async (page) => {
    await page.getByRole("button", { name: trigger }).click();
    await page.getByRole("menuitem", { name: "Logout" }).click();
  };
  const ways = {
    "account menu in the sidebar": [`${AT}/photos`, DESKTOP, menu(/asha@example\.com/)],
    "account menu on a phone": [`${AT}/photos`, PHONE, menu("Account menu")],
    "navigation on a phone": [`${AT}/photos`, PHONE, async (page) => {
      await page.getByRole("button", { name: /navigation|menu/i }).first().click();
      await page.getByRole("dialog").getByRole("button", { name: "Logout" }).click();
    }],
    "command palette": [`${AT}/photos`, DESKTOP, async (page) => {
      await page.keyboard.press("Control+k");
      await page.getByRole("combobox").fill("log");
      await page.getByRole("option", { name: /log ?out/i }).click();
    }],
    "onboarding": [`${CONSOLE}/onboarding`, DESKTOP, (page) => page.getByRole("button", { name: "Sign out" }).click()],
    "account page": [`${CONSOLE}/account`, DESKTOP, (page) => page.getByRole("button", { name: /sign out/i }).click()],
  };
  for (const [way, [at, viewport, leave]] of Object.entries(ways)) {
    const page = await open(browser, { viewport });
    // Somebody who has a workspace is sent on from there: their list does not come.
    if (way === "onboarding") await page.route(/\/v1\/organizations$/, () => undefined);
    await page.goto(at);
    if (way !== "onboarding") await settle(page);
    const token = await page.evaluate(() => localStorage.getItem("pixelroll.next.token"));
    const works = async () => (await fetch(`${API}/v1/auth/profile`, { headers: { authorization: `Bearer ${token}` } })).status;
    assert.equal(await works(), 200, way);
    await leave(page);
    await page.waitForURL(/\/login/);
    for (let i = 0; i < 20 && (await works()) === 200; i++) await page.waitForTimeout(100);
    assert.equal(await works(), 401, way);
    await page.context().close();
  }
});

test("signing out in one tab signs the others out", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/photos`);
  await settle(page);
  const other = await page.context().newPage();
  await other.goto(`${AT}/people`);
  await settle(other);
  await other.getByRole("button", { name: /asha@example\.com/ }).click();
  await other.getByRole("menuitem", { name: "Logout" }).click();
  await page.waitForURL(/\/login/);
});
