# pixelroll-iphone-app: implementation plan

11 tasks. Milestones land in order; each task is one pull request. Every task has its contract in `tasks/`. The keys are proposals until they are minted in Orunbase (`orun task create --adopt <KEY>`), and this doc set is attached to its epic with `orun spec push`.

## PXJ0: the spec
This doc set.

**Done when** it is on `main`.

## PXJ1: a first form
The app as it is on its branch.

**Tasks**
- PXJ-1: The iPhone app, in a first form

**Done when** the owner uses it on an iPhone.

## PXJ2: what the owner found
The five fixes, the card from the left, Sort by, and Locked that reaches Apple's Photos.

**Tasks**
- PXJ-2: The topmost photos can be reached
- PXJ-3: All settings are there
- PXJ-4: Search is one button that grows into its box
- PXJ-5: Share opens the phone's own drawer
- PXJ-6: The card from the left
- PXJ-7: Sort by
- PXJ-8: Locked photos leave Apple's Photos too
- PXJ-9: What is only backed up can be found by place and camera
- PXJ-10: On the owner's iPhone **(needs the owner's Mac, on and unlocked, and the owner's iPhone)**

**Done when** everything in it was tried on a real iPhone, in one install.

## PXJ3: the App Store
What Apple asks for.

**Tasks**
- PXJ-11: The App Store

**Done when** anyone can install it.

## Order
PXJ-2, 4 and 6 change the same bar and wall and go one after the other. PXJ-7 is on the card of PXJ-6. PXJ-9 can go at any time. PXJ-10 ends the milestone.
