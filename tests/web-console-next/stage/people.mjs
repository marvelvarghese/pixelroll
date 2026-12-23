#!/usr/bin/env node
// Logout and invitations on stage (PXC-12), against the real identity, membership,
// policy, photos and Immich gateway Workers.
//
//   API_URL=https://… node tests/web-console-next/stage/people.mjs [logout|encryption|links|people]
//
// Signs in the stage test user the other stage checks use (stage gives login codes
// inline), and for `people` a second one, GUEST_EMAIL. Prints no token and no
// link. Takes the guest out again. Exits 1 when a check fails.

const API = (process.env.API_URL ?? "").replace(/\/+$/, "");
const EMAIL = process.env.TEST_EMAIL ?? "ci-immich-conformance@pixelroll.test";
const GUEST = process.env.GUEST_EMAIL;
if (!API) {
  console.error("API_URL is required");
  process.exit(2);
}
let failed = 0;
const say = (ok, what, r) => {
  if (!ok) failed++;
  // Never the body: an invitation's has its secret.
  console.log(`${ok ? "✓" : "✕"} ${what} → ${r.status}${ok ? "" : ` ${r.json?.error?.code ?? ""} ${r.json?.error?.requestId ?? r.json?.meta?.requestId ?? ""}`}`);
  return r.json?.data;
};
async function call(method, path, token, body) {
  const res = await fetch(`${API}${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function signIn(email) {
  const start = await call("POST", "/v1/auth/login/start", undefined, { email });
  const code = start.json?.data?.delivery?.code;
  if (!code) throw new Error(`no login code came back (status ${start.status}): this runs on stage only`);
  const done = await call("POST", "/v1/auth/login/complete", undefined, { challengeId: start.json.data.challengeId, code });
  const token = done.json?.data?.token;
  if (!token) throw new Error(`no session (status ${done.status})`);
  return token;
}
const wants = async (status, what, method, path, token, body, check = () => true) => {
  const r = await call(method, path, token, body);
  let ok = r.status === status;
  try {
    ok &&= Boolean(check(r.json?.data, r.json?.error));
  } catch {
    ok = false;
  }
  return say(ok, what, r);
};

const groups = {
  async logout() {
    const [one, other] = [await signIn(EMAIL), await signIn(EMAIL)];
    await wants(200, "a session works", "GET", "/v1/auth/profile", one);
    await wants(200, "it signs out", "POST", "/v1/auth/logout", one);
    await wants(401, "the same session after it", "GET", "/v1/auth/profile", one);
    await wants(401, "and for workspaces", "GET", "/v1/organizations", one);
    await wants(200, "another session of the same person goes on", "GET", "/v1/auth/profile", other);
    await call("POST", "/v1/auth/logout", other);
  },
  /** Making encrypted libraries is off until people from outside have reviewed the encryption. */
  async encryption() {
    const owner = await signIn(EMAIL);
    const org = (await call("GET", "/v1/organizations", owner)).json?.data?.organizations?.[0];
    const P = `/v1/organizations/${org.id}/photos`;
    const before = await wants(200, "the switch is off", "GET", `${P}/tenants/current`, owner, undefined, (d) => d.encryptedLibraries === false);
    // Switched on, what follows would make one.
    if (before.encryptedLibraries !== false) return;
    const mine = before.libraries.find((l) => l.role === "owner");
    const encryption = { keyId: "0".repeat(16), keyCheck: "0".repeat(32), kdf: { name: "PBKDF2", hash: "SHA-256", iterations: 600_000, salt: Buffer.alloc(16).toString("base64") }, wrappedKey: Buffer.alloc(60).toString("base64") };
    const off = (_d, e) => e?.code === "feature_off";
    await wants(409, "no encrypted library is made", "POST", `${P}/libraries`, owner, { name: "stage check", encryption, recoveryKeySaved: true }, off);
    if (!mine.encryption) await wants(409, "nor one that is there encrypted", "PUT", `${P}/libraries/${mine.id}/encryption`, owner, { ...encryption, recoveryKeySaved: true }, off);
    await wants(200, "and there are as many as before", "GET", `${P}/tenants/current`, owner, undefined, (d) => JSON.stringify(d.libraries) === JSON.stringify(before.libraries));
    await call("POST", "/v1/auth/logout", owner);
  },
  async links() {
    const owner = await signIn(EMAIL);
    const org = (await call("GET", "/v1/organizations", owner)).json?.data?.organizations?.[0];
    const O = `/v1/organizations/${org.id}`;
    say(org.role === "owner", "the list of workspaces says what one is there", { status: 200 });
    await wants(200, "who is here", "GET", `${O}/members`, owner, undefined, (d) => d.members.length > 0);
    const made = await wants(201, "a link is made", "POST", `${O}/invitations`, owner, { role: "viewer" }, (d) => typeof d.token === "string" && d.invitation.email === "");
    const has = (d) => d.invitations.some((i) => i.id === made.invitation.id);
    try {
      await wants(200, "it is in the list, without its secret", "GET", `${O}/invitations`, owner, undefined, (d) => has(d) && !JSON.stringify(d).includes(made.token));
      await wants(200, "it says that this person is here already", "POST", `${O}/invitations/preview`, owner, { token: made.token }, (d) => d.alreadyMember === true);
      await wants(404, "with another secret there is nothing", "POST", `${O}/invitations/preview`, owner, { token: made.token.replace(/^./, (c) => (c === "a" ? "b" : "a")) });
    } finally {
      await wants(200, "it is cancelled", "DELETE", `${O}/invitations/${made.invitation.id}`, owner);
    }
    await wants(404, "and opens nothing after it", "POST", `${O}/invitations/preview`, owner, { token: made.token });
    await wants(404, "what is not for a single person stays closed", "GET", `${O}/projects`, owner);
    await call("POST", "/v1/auth/logout", owner);
  },
  async people() {
    if (!GUEST) throw new Error("GUEST_EMAIL is required for this");
    const owner = await signIn(EMAIL);
    const guest = await signIn(GUEST);
    const org = (await call("GET", "/v1/organizations", owner)).json?.data?.organizations?.[0];
    const O = `/v1/organizations/${org.id}`;
    const me = (await call("GET", "/v1/auth/profile", guest)).json.data.user.id;
    await wants(404, "a stranger does not see the workspace", "GET", `${O}/members`, guest);
    const made = await wants(201, "an owner makes a link", "POST", `${O}/invitations`, owner, { role: "viewer" }, (d) => typeof d.token === "string");
    let member;
    try {
      const { token } = made;
      await wants(200, "who has it sees what it leads to", "POST", `${O}/invitations/preview`, guest, { token }, (d) => d.role === "viewer" && !d.alreadyMember);
      await wants(200, "and is let in", "POST", `${O}/invitations/accept`, guest, { token });
      const again = await call("POST", `${O}/invitations/accept`, guest, { token });
      say(again.status >= 400, "once", again);
      member = (await wants(200, "a viewer sees who is here", "GET", `${O}/members`, guest, undefined, (d) => d.members.some((m) => m.subjectId === me)))?.members.find((m) => m.subjectId === me)?.id;
      await wants(200, "and opens the photos", "POST", `${O}/photos/tenants`, guest, {}, (d) => d.libraries.length > 0);
      await wants(200, "what would end can be asked", "GET", `${O}/members/${member}/sharing`, owner, undefined, (d) => Array.isArray(d.libraries));
    } finally {
      member ??= (await call("GET", `${O}/members`, owner)).json?.data?.members.find((m) => m.subjectId === me)?.id;
      if (member) await wants(200, "they are taken out, and told to photos and the gateway", "DELETE", `${O}/members/${member}`, owner);
      else if (made?.invitation) await call("DELETE", `${O}/invitations/${made.invitation.id}`, owner);
    }
    for (const p of ["/members", "/photos/tenants/current"]) {
      const r = await call("GET", O + p, guest);
      say(r.status === 404 || r.status === 403, `after it, ${p} is closed to them`, r);
    }
    await Promise.all([owner, guest].map((t) => call("POST", "/v1/auth/logout", t)));
  },
};
for (const name of process.argv[2] ? [process.argv[2]] : Object.keys(groups).filter((g) => g !== "people" || GUEST)) await groups[name]();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
