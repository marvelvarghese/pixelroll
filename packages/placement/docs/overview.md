# placement

Where copies of photos go (placement design §1, grand design §1.4), as pure functions: no database, no provider, no clock of its own. storage-hub-worker reads the world into it and acts on what it says; the tests make worlds up.

- `parsePolicy`, `warnings`: a policy's JSON, read or refused with every problem and where it is.
- `groupsFor`: the rule for a photo, or the connections' roles when none matches.
- `place`: where a new photo's copies go.
- `evaluate`: what an existing photo is missing, and what it has too much of. Back-fill, repair, draining and following a changed policy are all this one comparison.
- `riskOf`: which photo is helped first.

## Depended on by

- **storage-hub-worker**
- **placement-tests**
