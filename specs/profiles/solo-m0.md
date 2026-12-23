# The Solo profile (`SOLO_MODE`)

PixelRoll is for people, their families and groups, not for teams with projects. The platform underneath can do more; `SOLO_MODE=true` (on in every environment) hides what they have no use for. Nothing is removed: turn the flag off and the full platform is back.

**What a person has.** One workspace of their own, made when they first sign in. They cannot make a second (`membership-worker`, create-organization). They can be let into other people's workspaces.

**Hidden (404 at the edge, `apps/api-edge/src/solo-mode.ts`).** Projects and environments, metering and quotas, webhooks, integrations and their callbacks (except the storage ones), API keys.

**Open.** Members and invitations (PXC-12), since photos are for sharing. The rules, in `membership-worker`:

- Only an owner or admin invites, sees open invitations and cancels them.
- An invitation is a link: it works once, for 7 days, and can be cancelled. Only its hash is kept; the answer that makes it is the only one that tells its secret, and the edge does not store that answer. PixelRoll sends no mail about it. It can be tied to one e-mail address.
- It also ends when whoever made it is removed, or loses the role it takes.
- Wrong, malformed, used, over, cancelled, or for another address or workspace: one answer, "Invitation not found". Tries are limited to 10 a minute a person.
- Nobody gives a role above their own, or changes or removes somebody above them. The last owner stays.
- Anybody can leave. Whoever leaves or is removed has no role from that moment; the photos they added stay.
- Members see each other's names, never each other's e-mail addresses.
- Being in a workspace shows nobody's photos. Libraries, albums and timelines are shared one by one.
- An open invitation takes a place in the plan's number of people (5 on Free, the owner included).
