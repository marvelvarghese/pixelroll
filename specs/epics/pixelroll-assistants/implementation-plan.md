# pixelroll-assistants: implementation plan

3 tasks. Milestones land in order; each task is one pull request. Every task has its contract in `tasks/`. The keys are proposals until they are minted in Orunbase (`orun task create --adopt <KEY>`), and this doc set is attached to its epic with `orun spec push`.

## PXV0: the spec
This doc set.

**Done when** it is on `main`.

## PXV1: Siri
Set phrases, and Apple's own list of photo actions.

**Tasks**
- PXV-1: Siri finds photos in PixelRoll **(after PXJ-8 and PXJ-9)**

**Done when** photos show in the answer on a real iPhone, and a locked one never does.

## PXV2: Gemini
One action of the Android app.

**Tasks**
- PXV-2: Gemini finds photos in PixelRoll **(waits)**

**Done when** Google has accepted PixelRoll and testers see photos in the answer.

## PXV3: by voice
Acts that can be taken back.

**Tasks**
- PXV-3: Doing things by voice **(later)**

**Done when** an album is made by asking, and can be taken back.

## Order
PXV-1 after PXJ-8 and PXJ-9, so that nothing locked can be found and what is only backed up can.
