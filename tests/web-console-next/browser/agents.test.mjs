// Computers at home, end to end in a browser (PXG-3): pairing, a folder as
// storage, a machine that is away, and revoking. The agents are in memory; the
// real one is in tests/photos-worker/e2e/agent.mjs.
//   SCENE=demo PHOTOS=12
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { AT, PHONE, act, chromium, faults, open, settle } from "./lib.mjs";

let browser;
before(async () => (browser = await chromium.launch()));
after(() => browser.close());
const shot = async (page, name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
const wrong = {};
const look = async (page, name) => {
  await settle(page);
  const found = [...(await faults(page)), ...page.problems.splice(0)];
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  if (wide > 0) found.push(`${wide}px wider than the window`);
  if (found.length) wrong[name] = found;
  await shot(page, name);
};

test("a computer is paired with a code, and says what is left to do", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/storage`);
  await page.getByRole("link", { name: "Agents" }).click();
  await page.getByText("No computers paired yet").waitFor();
  await look(page, "agents-empty");
  await page.getByRole("button", { name: "Pair a computer" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Get a code" }).click();
  await dialog.getByText("Enter a name.").waitFor();
  await dialog.getByLabel("What do you call this computer?").fill("NAS in the hall");
  await look(page, "agents-pair");
  await dialog.getByRole("button", { name: "Get a code" }).click();
  await dialog.getByText(/^pixelroll-agent pair --server http/).waitFor();
  const code = await dialog.getByTestId("pairing-code").innerText();
  assert.match(code, /^[0-9A-Z]{5}-[0-9A-Z]{5}$/);
  await look(page, "agents-code");
  assert.equal(await act("agent", { code }), 201);
  await dialog.getByRole("heading", { name: "NAS in the hall is paired" }).waitFor();
  await look(page, "agents-paired");
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.getByText("Not started yet").waitFor();
  assert.equal(await page.getByText(code).count(), 0, "the code is nowhere any more");
});

test("a folder there becomes storage, and waits while the computer is off", async () => {
  await act("agent", { name: "Attic PC", ml: "true" });
  const page = await open(browser);
  await page.goto(`${AT}/storage/new`);
  await page.getByRole("link", { name: "Folder at home" }).click();
  await page.getByRole("heading", { name: "Connect a folder at home" }).waitFor();
  const go = page.getByRole("button", { name: "Connect this folder" });
  assert.equal(await go.isDisabled(), true);
  await page.getByLabel("nas on Attic PC").check();
  await look(page, "agents-folder");
  await page.getByLabel("as a spare").check();
  await go.click();
  await page.getByRole("heading", { level: 1, name: "Attic PC" }).waitFor();
  await page.getByText("Healthy").first().waitFor();
  // The same folder is no second copy.
  await page.goto(`${AT}/storage/new?with=home-agent`);
  await page.getByLabel("nas on Attic PC").check();
  await page.getByRole("button", { name: "Connect this folder" }).click();
  await page.getByText(/already uses that very folder/).waitFor();

  await act("agent", { name: "Attic PC", what: "leave" });
  await page.goto(`${AT}/storage/agents`);
  await page.getByText("Not connected", { exact: true }).waitFor();
  await look(page, "agents-list");
  await page.goto(`${AT}/storage/new?with=home-agent`);
  await page.getByText("Attic PC is not connected now.").waitFor();
  assert.equal(await page.getByLabel("nas on Attic PC").isDisabled(), true);
  await act("agent", { name: "Attic PC", what: "come" });
  await page.waitForFunction(() => !document.querySelector("input[name=home-folder]")?.disabled, null, { timeout: 15_000 });
});

test("while another computer is off, a person says whether this is another place", async () => {
  await act("agent", { name: "Guest PC" });
  await act("agent", { name: "Attic PC", what: "leave" });
  const page = await open(browser);
  await page.goto(`${AT}/storage/new?with=home-agent`);
  await page.getByLabel("nas on Guest PC").check();
  await page.getByLabel("as a spare").check();
  await page.getByRole("button", { name: "Connect this folder" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/^Attic PC does not answer right now/).waitFor();
  await look(page, "agents-another-place");
  await dialog.getByRole("button", { name: "Not sure" }).click();
  assert.match(page.url(), /storage\/new/);
  await page.getByRole("button", { name: "Connect this folder" }).click();
  await dialog.getByRole("button", { name: "It is another place" }).click();
  await page.getByRole("heading", { level: 1, name: "Guest PC" }).waitFor();
  await act("agent", { name: "Attic PC", what: "come" });
});

test("a model at home is reached through a computer that has one", async () => {
  await act("agent", { name: "Plain PC" });
  const page = await open(browser);
  await page.goto(`${AT}/ai`);
  await page.getByLabel("Provider").click();
  await page.getByRole("option", { name: /Immich machine learning at home/ }).click();
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await page.getByText("Choose the computer that runs the server.").waitFor();
  await page.getByLabel("Home agent").click();
  assert.equal(await page.getByRole("option", { name: "Plain PC · no server set there" }).getAttribute("aria-disabled"), "true");
  await page.getByRole("option", { name: "Attic PC" }).click();
  await look(page, "agents-ai");
});

test("a computer is renamed, and revoked after saying what that does; another takes its folder over", async () => {
  const page = await open(browser);
  await page.goto(`${AT}/storage/agents`);
  await page.getByRole("button", { name: "Rename Attic PC" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Cellar PC");
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByRole("button", { name: "Revoke Cellar PC" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/The files of “Attic PC” stay on the computer/).waitFor();
  await look(page, "agents-revoke");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Cancel");
  await dialog.getByRole("button", { name: "Revoke" }).click();
  await page.getByText("Cellar PC was revoked.").first().waitFor();
  await page.getByRole("button", { name: "Revoke Cellar PC" }).waitFor({ state: "detached" });

  await page.goto(`${AT}/storage`);
  await page.getByRole("link", { name: "Attic PC" }).click();
  await page.getByRole("button", { name: "Check now" }).click();
  await page.getByText("The agent for Attic PC was revoked").waitFor();
  await look(page, "agents-reconnect");
  await page.getByLabel("nas on Plain PC").check();
  // The other storage at home is off: only a person can say that this is not its folder.
  await act("agent", { name: "Guest PC", what: "leave" });
  await page.getByRole("button", { name: "Reconnect" }).click();
  await dialog.getByText(/^Guest PC does not answer right now/).waitFor();
  await look(page, "agents-reconnect-another-place");
  await dialog.getByRole("button", { name: "Not sure" }).click();
  await dialog.waitFor({ state: "detached" });
  await look(page, "agents-reconnect-not-sure");
  assert.equal(await page.getByLabel("nas on Plain PC").isChecked(), true);
  await page.getByRole("button", { name: "Reconnect" }).click();
  await dialog.getByRole("button", { name: "It is another place" }).click();
  assert.equal(await page.getByLabel("Where it is").inputValue(), "");
  await page.getByText("Attic PC is connected again.").first().waitFor();
  assert.equal(await page.getByText(/no longer accepts its credentials/).count(), 0);
  await act("agent", { name: "Guest PC", what: "come" });
});

test("a member sees the computers and changes nothing, on a dark phone too", async () => {
  const page = await open(browser, { who: "usr_viewer", viewport: PHONE, theme: "dark" });
  await page.goto(`${AT}/storage/agents`);
  await page.getByText("Plain PC").first().waitFor();
  for (const name of [/Pair a computer/, /Rename/, /Revoke/]) assert.equal(await page.getByRole("button", { name }).count(), 0);
  await look(page, "agents-viewer");
  const mine = await open(browser, { viewport: PHONE, theme: "dark" });
  await mine.goto(`${AT}/storage/agents`);
  await mine.getByRole("button", { name: "Pair a computer" }).click();
  await mine.getByLabel("What do you call this computer?").fill("Phone test");
  await mine.getByRole("button", { name: "Get a code" }).click();
  await mine.getByTestId("pairing-code").waitFor();
  await look(mine, "agents-code-phone");
  assert.deepEqual(wrong, {});
});
