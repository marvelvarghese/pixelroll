# pixelroll-editing: implementation plan

12 tasks. Milestones land in order; each task is one pull request. Every task has its contract in `tasks/`. The keys are proposals until they are minted in Orunbase (`orun task create --adopt <KEY>`), and this doc set is attached to its epic with `orun spec push`.

## PXE0: the spec
This doc set.

**Done when** it is on `main`.

## PXE1: nothing is lost
The format, and originals that can always be had back.

**Tasks**
- PXE-1: One way to write down an edit
- PXE-2: The library keeps the original and its edit
- PXE-3: Android: an edit can be taken back **(goes on after the Android app's new pages (PXN-18))**
- PXE-4: iPhone: nothing is lost in an edit

**Done when** an edit made on one phone is opened again on the other and taken back.

## PXE2: the everyday tools
Auto, sliders, free crop, turning, and pasting an edit.

**Tasks**
- PXE-5: Android: the everyday tools
- PXE-6: iPhone: the everyday tools
- PXE-7: Copy an edit onto other photos
- PXE-8: The everyday tools in the browser **(after PXE-2)**

**Done when** the same edit looks the same on both phones and in the browser.

## PXE3: more
Perspective, drawing, only the person, spots.

**Tasks**
- PXE-9: Perspective and drawing **(later)**
- PXE-10: Editing only the person, or what is behind **(later)**
- PXE-11: A brush for spots **(later)**

**Done when** each is behind More, and the first screen has not grown.

## PXE4: an eraser that fills in
Larger things taken out.

**Tasks**
- PXE-12: An eraser that fills in **(waits)**

**Done when** a model with clear rights does it on the phone.

## Order
PXE-1, then PXE-2 and the two of the phones side by side. PXE-8 needs PXE-2.
