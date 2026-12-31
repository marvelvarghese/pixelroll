# pixelroll-redesign: implementation plan

Milestones land in order on one branch, `orun/PXD-redesign`, and go to review when the coordinating session gives a turn. A milestone is marked ✅ when its "done when" list is true, and recorded in `IMPLEMENTATION-STATUS.md`. Contracts are in `tasks/`.

## PXD0: the spec
This doc set and the directions for the owner.

**Done when**
- the five documents and ten contracts are on the branch
- the owner has seen the directions and chosen one, and `design.md` §2 says which

## PXD1: the look
**Tasks**
- PXD-1: Tokens, fonts and mark
- PXD-2: Shared components and the app's frame

**Done when**
- every page that exists is in the new look, in both themes, and the branches of PXM, PXG and PXK build on it without a change
- fonts, icons and pictures are in NOTICE with their licences

## PXD2: the landing page
**Tasks**
- PXD-3: The page at `/`
- PXD-4: Title, preview and speed

**Done when**
- a visitor reads all of it with script switched off, and somebody signed in never sees it
- each claim on it is in the table of `design.md` §3.2

## PXD3: arriving
**Tasks**
- PXD-5: Sign-up and sign-in
- PXD-6: First steps

**Done when**
- in a browser test a new person signs up, connects storage, adds a photo and lands on home; another skips everything
- signing in with an invitation waiting still leads to it

## PXD4: home
**Tasks**
- PXD-7: Home

**Done when**
- each of the eight cases of `design.md` §5.3 has a unit test and a browser test
- signing in leads there

## PXD5: the rest
**Tasks**
- PXD-8: Settings, billing and account
- PXD-9: Share, join, authorize and error pages
- PXD-10: Accessibility, states and browser tests
- PXD-11: Services that cannot be signed in to yet say so
- PXD-12: Limits on file size are said, with what to do instead
- PXD-13: A menu of four places

**Done when**
- axe finds nothing on any page, light and dark, wide and at phone width
- every changed page was looked at by a person or agent in the same four looks

## PXD6: the photos as on the phones
The look stays The wall; what is new is how the photos behave (`design.md` §9).

**Tasks**
- PXD-14: The wall as on the phones
- PXD-15: The card from the left, and Sort by **(after PXA-15)**
- PXD-16: One bar on a phone, and search that grows out of its button
- PXD-17: A photo opens out of its place
- PXD-18: Share with the device's own drawer
- PXD-19: Settings in the same words and order as in the apps
- PXD-20: Moving to Locked says what it does

**Done when**
- whoever knows the app finds size, years, filters, order, search and sharing in the same places and under the same names
- 50,000 photos scroll as smoothly as before PXD6
- axe finds nothing, and `menu.test.mjs` counts no more presses than before

## Sequencing note
PXD-1 waits for the owner's choice. The rules of home (PXD-7), the page's structure (PXD-3) and their tests do not, and are built first. The epic merges after the console, and most likely after PXM, PXG and PXK: `main` is merged in then, and their pages are looked at too.
