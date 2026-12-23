# placement: architecture

- `types.ts`: a connection as placement sees it; the high-water mark (90%).
- `rank.ts`: the five strategies. Each gives the same order for the same photo and numbers, so any Worker computes it without a table. Weighted rendezvous is the default: a connection that comes or goes changes only its own share.
- `policy.ts`: rules, matching, and roles as the rule of last resort. `domainKey` is what would be lost together; `placeKey` is the very folder, so that two connections to one folder count as one copy.
- `plan.ts`: `place` and `evaluate`.

Rules it keeps, each with a test:

- **Never less than one copy.** No rule can ask for it, and no copy is called `extra` unless every copy the rule wants is somewhere else. With only spares left, one copy stays.
- **An outage is not a loss.** A copy on a connection that does not answer still counts.
- **A copy elsewhere will do** only while nothing the rule names can take the file. It is made good when there is room.
- **Nearly full comes later, full not at all.** Spares take what nothing in the group can.
- **It ends.** 3,000 made-up worlds are followed until nothing is left to do.
