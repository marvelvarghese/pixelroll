# pixelroll-on-the-phone: implementation plan

11 tasks. Milestones land in order; each task is one pull request. Every task has its contract in `tasks/`. The keys are proposals until they are minted in Orunbase (`orun task create --adopt <KEY>`), and this doc set is attached to its epic with `orun spec push`.

## PXF0: the spec
This doc set.

**Done when** it is on `main`.

## PXF1: cleanup and trips
What needs no model.

**Tasks**
- PXF-1: Cleanup on the iPhone
- PXF-2: Cleanup on Android
- PXF-3: Trips on the iPhone
- PXF-4: Trips on Android **(after PXN-25)**
- PXF-5: Cleanup and trips on the website **(after PXF-1 and PXF-3, whose rules it takes)**

**Done when** a library of samples gives the same answer on both phones and nothing is offered that should not be.

## PXF2: search by what is in a photo
A trial, then both apps.

**Tasks**
- PXF-6: The trial of the search model **(needs the owner's Mac, on and unlocked, and the owner's iPhone)**
- PXF-7: Search by what is in a photo, iPhone **(after PXF-6 says yes)**
- PXF-8: Search by what is in a photo, Android **(after PXF-6 says yes, and after PXN-25)**

**Done when** the test set finds what it should in both apps without a connection.

## PXF3: people
Names, given by hand or by voice.

**Tasks**
- PXF-9: People by name, iPhone **(waits)**
- PXF-10: People by name, Android **(waits)**
- PXF-11: Naming by voice **(waits)**

**Done when** the lawyer has answered, and faces never left the phone.

## Order
PXF-1 and PXF-3 first: they need nothing but what the iPhone app knows already. Android follows PXN-25. PXF-6 needs real phones and decides PXF-7 and PXF-8.
