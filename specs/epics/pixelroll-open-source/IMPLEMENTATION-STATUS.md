# pixelroll-open-source (PXO) — Implementation status

As-built ≠ intent. This file records what actually shipped, and every place the code departed from `design.md`.

| Milestone | State | PR |
|---|---|---|
| PXO0 — the spec | | |
| PXO1 — Licence, notice and attribution check | ✅ Shipped 2026-12-22 | [#33](https://github.com/marvelvarghese/pixelroll/pull/33) (`5469c98`), [#34](https://github.com/marvelvarghese/pixelroll/pull/34) |
| PXO2 — Community files | | |
| PXO3 — Self-host guide | | |

## Departures from the design
- **The repository was public before the licence landed.** Decision PXO-A asked for the licence, notices and their review before the repository went public; `marvelvarghese/pixelroll` was already public when PXO1 started (2026-12-22). PXO1 shipped as soon as possible after; the legal review itself (risk PXO-A) is still owed by the owner.
- **PXO1 as built.** `LICENSE` is the GNU AGPL v3 text (GitHub detects `AGPL-3.0`); the root `package.json` says `AGPL-3.0-only`. `NOTICE` names Immich (AGPL-3.0, tag v4.0.1, commit `276e3c4d6ad2090ae82fbd530a3cef6912ecae1a`), the trademark line, and the ported files. Nothing in the tree is ported Immich *code*: the three derived files are data extracted from Immich's OpenAPI spec and its mobile app (`packages/contracts/immich/required-fields.json`, `used-endpoints.json`, `tests/immich-conformance/schemas/immich-px4.json`). JSON has no comments, so a JSON file's header is its top-level `"$comment"`; `used-endpoints.json` became `{ "$comment", "endpoints": [...] }` to carry one. The attribution check is `tooling/attribution/check.mjs` (with tests) in `.github/workflows/attribution.yml`, on every pull request and on `main`; it also fails an unheaded file under the two derived-data directories and a code or data file that names `immich-app/immich` without a header.
- **The source link.** `@saas/contracts/source` holds the default URL; a fork sets `SOURCE_URL` (api-edge, immich-gateway-worker) and `CONSOLE_SOURCE_URL` (console). api-edge `/health` returns `source` and `license`; the console's sign-in page and app shell carry a licence and source footer; a virtual server's `/api/server/about` answers Immich's `ServerAboutResponseDto` with `sourceUrl`. Immich serves `/server/about` only to a signed-in user; the gateway answers it without a session (nothing in it is the user's, and the AGPL link should be reachable).
- **PXO1 verified.** On stage and prod, `/health` returns `"source":"https://github.com/marvelvarghese/pixelroll","license":"AGPL-3.0-only"` and the console's sign-in page shows the footer. The Immich conformance lane after #33 deployed ([run 51072739256](https://github.com/marvelvarghese/pixelroll/actions/runs/51072739256)) passed 43 of 43 checks on stage, including `/api/server/about` against its schema with the source URL. The attribution check failed on #34's first push, which added `packages/contracts/immich/attribution-demo.json` without a header ([run 51071694624](https://github.com/marvelvarghese/pixelroll/actions/runs/51071694624): `unheaded-ported`), and passed once the file was removed.
- **Owner's choice.** Making "Attribution (NOTICE and ported-file headers)" a required check is a branch-protection setting.
