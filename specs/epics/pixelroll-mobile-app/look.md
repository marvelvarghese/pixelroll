# pixelroll-mobile-app: the look of both phone apps

For `apps/android` (PXN) and `apps/ios` (PXJ). `design.md` says how the Android app works; this says how both look, move and what they are called. The website takes from it what fits a browser (PXD, `design.md` §9).

Design of 24 December 2026, second version: one design for both phones, with the look and ease of iPhone Photos and the picking and sharing of Google Photos. It was drawn as a working page first; this text says every movement and every rule of it.

## 1. Rules

1. It is a photos app first. The first screen is the person's photos, full width, with nothing in front of them.
2. Storage, backup, import, people, AI and servers live in Settings, behind the account picture. The one sign of backup outside Settings is the ring around that picture, and a line in a photo's details.
3. Every movement follows the finger, can be caught halfway, and ends on a spring that starts with the finger's speed. No movement blocks touch.
4. Things come from where they were touched and go back there. A tile becomes the photo; a cover becomes the album.
5. Going somewhere is silent. A haptic marks a choice, a limit or a result.
6. One design for both phones: the same bar, wall, zoom, menus, sheets, switches and springs. Only what the system itself decides stays its own: the back gesture on Android, the share menu, the keyboard, permission questions, and the phone's settings for text, dark mode and vibration.
7. Nothing needs an account until backup, sharing or a second device.
8. The phone's own database is what the app shows and changes. No screen waits for a server, and there is no sign for being offline.

## 2. Platforms

| | iPhone | Android |
|---|---|---|
| Oldest system | iOS 26.1 proposed (glass bars, background upload). Not decided | Android 10, as today |
| Language | Swift | Kotlin, the app in `apps/android` |
| Wall and viewer | UIKit: collection view with an own layout, own gesture code | Compose: one own layout for the wall, own gesture code |
| Other screens | SwiftUI | Compose, with own components. Material 3 only underneath, for text fields and accessibility |
| Local data | SQLite with the same tables as Android's Room database | Room, as today |
| Library | PhotoKit | MediaStore |
| Upload | `PHBackgroundResourceUploadExtension` | WorkManager, as today |

Start Android from the existing app. Keep its backup engine, database, sign-in, R2 connection and tests. Move search and the changes to photos from the server to the local database (section 11). Replace the wall's order and pinch, the viewer's gestures, the bar, the menus and the way screens open. Section 18 lists what Android needs for this.

## 3. Screens

The same on both phones.

| Screen | What is on it |
|---|---|
| Bar | Floating glass bar: Photos, Albums, Sharing; round Search button beside it. It changes only for Search and while picking |
| Card from the left | Years, Months, All; Favourites, Videos; Sort by. Pinned over Photos (20.6) |
| Photos | Newest at the bottom on iPhone and at the top on Android at first (20.8), in one piece or in sections by date (off at first), floating date and place top left; view menu, Select and account top right |
| Photo | Glass buttons: back, date and place, more; strip of photos; Share, Favourite, Details, Edit, Delete |
| Details | Sheet from below: description, date, camera, place, albums, where the copies are |
| Albums | On this day card, Favourites, Videos, On this phone, Archive, albums two across, Tidy up, Locked (20.7) |
| Sharing | Shared albums with the last thing that happened, family, links |
| Search | The round button stretches into a field at the bottom, and the keyboard comes up with it |
| Editor | Black. Adjust: light, contrast, colour, warmth. Looks. Crop: four shapes and horizon |
| Tidy up | One card at a time: right keeps, left deletes. One question at the end |
| Settings | A sheet from the account picture, with its own pages |
| First open | Photos fall into place, one button, then the system's question for access |

View menu: Larger, Smaller; Sections by date, Favourites larger.

## 4. The wall

- Columns: 1, 3, 5, 9 on both phones. Gap 4, and 2 at seven columns or more. No rounding, no border.
- Sort by decides the end where the newest is (20.8), and the wall opens there. Without sections by date there are no names between the photos. A switch in Settings, Photos turns it round. The floating date names the day up to five columns and the month at nine; with sections, the section.
- Favourites larger: a favourite takes two by two between three and six columns, only where the photos after it close the holes beside it.
- A picture is asked for at the size it is drawn, a neighbouring size first if it is already in memory. A tile is never empty: a very small preview from the local database is drawn first.
- Year handle: shows while scrolling, at the edge. Dragging jumps by share of the wall; the month rides beside it; one haptic per month.
- The wall begins below the buttons at the top, at every size and however many photos there are, so the first row can be seen and pressed. Photos still pass under the buttons while scrolling.
- With less than one row at the start, the empty places are at the old end, so the newest row is full.

### Pinch between sizes

1. When two fingers land, take the photo nearest to the middle between them. This is the anchor.
2. Let `s` be the distance of the fingers divided by the distance at the start. Lay out the present size A and the next size B in that direction. `R` is the anchor's width in B divided by its width in A.
3. Progress `p = clamp(log(s) / log(R), 0, 1)`.
4. Draw A scaled by `s` and B scaled by `s / R`, both around the anchor. The anchor's centre moves on a straight line from its place in A to its place in B by `p`, plus the movement of the fingers.
5. Fade B in over A, so the anchor looks like one photo all the way.
6. At `p = 1`, B becomes A, `s` starts again at 1, one haptic, and the pinch goes on to the next size without lifting.
7. On release, go on if `p` is past 0.28, because a pinch that far was meant. Otherwise go back. Spring: Wall sizes.
8. At the largest size, going on opens the anchor in the viewer under the same fingers. At the smallest, `s` gives way at 0.35 of the movement.

Two snapshots are not enough: both layouts must hold live cells, for the part of the wall on the screen plus 60 points.

### Sections by date

The same on both phones. Off at first: the wall is one piece, as section 4 opens with. The switch is in the view menu and in Settings, Photos, and stays as the person leaves it on that phone.

- With it on, each section starts on a new row under its name. One and three across: a section is a day, with its places at the right. Five across: a month, with the number of photos. Nine across: a year, with the number of photos.
- The order follows Newest at the bottom. On: oldest section first, and the wall opens on the newest day at its end. Off: today first, right under the buttons at the top.
- The name scrolls with the photos. The floating date at the top left names the section that is under it, so it takes the place of a name that has gone past.
- Switching: the photos slide apart or close up in one movement (spring: Making room) and the names fade in between. The photos on screen stay on screen.
- Pinch: as below, with the sections of both sizes laid out in full. Names belong to their layer: they grow and fade with it, so days turn into months and months into years.
- Picking: a circle comes up beside each name. A tap on the name or circle picks the whole section, another tap lets it go. Press and hold on a name starts picking with that section. The circle is filled when every photo of the section is picked, also when they were picked one by one.
- Favourites larger works inside a section and never reaches into the next.
- Albums and search results have no sections.
- A photo that comes in opens its section if there is none yet; when the last one goes, the name goes with it.
- Android: this is close to the layout the app has now, so its grouping by day can be used again. Screen reader: names are headings.

### Picking and sharing

The same on both phones.

- Press and hold a photo for 430 ms: picking starts with that photo. The same finger can draw on, in any direction, without lifting.
- Select at the top starts picking too. Then tap photos, or slide sideways over them.
- A run goes from the first photo to the one under the finger, in the order of the wall. Coming back lets them go again. Near an edge, the wall scrolls.
- The tile steps back to 88 per cent and a tick springs in. One haptic for each photo that joins or leaves.
- With sections by date on, see above for picking by name. Top left shows the count. A tap on it opens: The whole day (the days of the photos already picked), Everything, Nothing. Top right: Done.
- The bar at the bottom changes to: Share (large, petrol, with its name), Add to album, Favourite, Delete, More. More holds Copy a link, Archive, Move to Locked.
- Share opens the phone's own share drawer at once, for one photo or many. PixelRoll adds two rows to it: Make a PixelRoll link (password, end date) and Add to a shared album. After sharing, picking ends.
- Press and hold a photo while picking: it comes up large and goes back when the finger lifts. Its tick does not change.
- Move to Locked asks once first (20.7). Archive, Locked and Delete can be undone from the message at the bottom.
- There is no menu on press and hold. Copy and Edit are on the photo's own page.
- Screen reader: each photo has the actions Pick and Look closer.

## 5. The viewer

- Open: the tile's square grows into the whole photo while its crop opens; the page colour comes up behind, black once the buttons are hidden. Spring: Zoom. The tile is hidden until the photo is back.
- Fit first. Double tap zooms to 2.4 times, or to the point where the photo fills the screen if that is more, at the tapped point; double tap again goes back.
- Pinch: from 1 to 6 times. The point under the fingers stays under them. Past the ends it gives way and springs back. One haptic when passing fills the screen, true size, and the most.
- Tap, tap and slide: zooms with one finger. Down is closer.
- Pan runs on after a flick and stops softly at the edges. At an edge, further movement turns the page.
- Pages: 20 between photos. Turn at half the width or 500 per second.
- Pull down at fit: the photo follows the finger and shrinks, the wall shows behind it. Let go past 96 or faster than 650 per second to close; otherwise it comes back. One haptic when passing 96 on the way down. The wall scrolls beforehand so the tile is in view.
- Android's back gesture: the photo leaves the edge with the finger, shrinks, and lands in its tile. Turning a page starts further than 24 dp from the edge.
- Pull up at fit: details.
- One tap hides and shows the buttons.
- Running along the strip changes the photo directly; one haptic for each.
- Videos start by themselves without sound, as Settings allow. Live photos play on press and hold.

## 6. Springs

| Name | iPhone: response, damping | Android: damping, stiffness | Used for |
|---|---|---|---|
| Zoom | 0.42, 0.86 | 0.86, 224 | Photo and album from their tile, and back |
| Pages | 0.42, 0.94 | 0.94, 224 | Settings pages, turning photos, letting go |
| Sheets | 0.42, 0.90 | 0.90, 224 | Share, add to album, details |
| Wall sizes | 0.38, 0.95 | 0.95, 273 | What is left of a pinch |
| Making room | 0.46, 0.88 | 0.88, 187 | Photos coming, going, changing size |
| Menus | 0.32, 0.76 | 0.76, 386 | Menus, messages, small pops |

The two columns are the same springs: stiffness = (2π / response)². Always pass the finger's speed into the spring. With reduced motion on, replace flying and scaling by a short cross-fade; following the finger stays.

## 7. Haptics

iPhone names are SwiftUI `SensoryFeedback`. In UIKit code use the matching feedback generator and prepare it when the touch begins. Android names are Compose `HapticFeedbackType`.

| When | How it moves on both | iPhone haptic | Android haptic |
|---|---|---|---|
| Pinch passes a size of the wall | The wall grows from the photo between your fingers; the next size fades in around it | .selection | SegmentTick |
| Open a photo | The tile itself grows into the photo; its crop opens as it flies | None | None |
| Zoom reaches a stop: fills the screen, true size, the most | Follows the fingers, then gives way softly past the end | .alignment | SegmentTick |
| Double tap | Zooms to where you tapped, and back; tap, tap and slide zooms with one finger | None | None |
| Pull a photo down past the point of letting go | The photo follows and shrinks, the wall shows behind it; let go and it lands in its place. Android: The back gesture from either edge does it too | .impact(flexibility: .soft) | GestureThresholdActivate |
| Run along the strip of photos | The strip slides, the photo changes with it | .selection | SegmentFrequentTick |
| Make a favourite | The heart fills and springs | .impact(weight: .medium) | ToggleOn |
| Press and hold | The photo is picked and steps back; keep the finger down and draw over more. Share waits at the bottom | .impact(weight: .medium) | LongPress |
| Sections by date, on or off | The photos slide apart and the names of the days fade in between; off, they close up again | .selection | SegmentTick |
| Tap a day’s name while picking | Its photos step back one after the other; press and hold on the name starts picking with that day | .impact(weight: .light) | ToggleOn |
| Press and hold a photo while picking | It comes up large for a closer look, and goes back when you let go | None | None |
| Each photo picked under the finger | The tile steps back, a tick pops in | .selection | SegmentFrequentTick |
| Delete | Tiles shrink away, the wall closes the gap in one movement; Undo waits at the bottom. Android: The phone’s own question comes first until PixelRoll may manage photos | .impact(flexibility: .rigid) | Confirm |
| Undo | The wall opens and the photos come back | .success | Confirm |
| Run through the years, at each month | A handle at the edge; the month rides beside it | .selection | SegmentFrequentTick |
| Change tab or open a page | The glass lens slides over; pages cross-fade | None | None |
| Open an album, and go back | The cover grows into the page; swipe from the edge or pull down to put it back. Android: The back gesture from either edge puts it back as well | None | None |
| Go back past the point of letting go | The page follows the finger as a card. Android: The system’s back gesture, from either edge | None | GestureThresholdActivate |
| Open search | The round button stretches into the field, the tabs fold into one | None | None |
| Turn the dial while editing | The ruler runs under the pointer and rests at zero | .selection, .alignment at zero | SegmentFrequentTick, SegmentTick at zero |
| Choose a look or a crop | The photo changes at once; a tighter crop comes closer | .selection | SegmentTick |
| Tidy up: a card passes the line | The card tilts and shows what will happen; the next one comes up | .impact(weight: .light) | GestureThresholdActivate |
| A switch | The knob slides over | The system switch’s own | ToggleOn, ToggleOff |
| Saved, sent or freed | The tick draws itself | .success | Confirm |

Never two haptics within 40 ms. Follow the phone's own setting, plus the switch in Settings, Photos.

## 8. Look

White or black page. One accent: petrol.

| Use | Light | Dark |
|---|---|---|
| Page | #ffffff | #000000 |
| Words | #042a2f | #eef6f5 |
| Second words | #435f65 | #a1b9ba |
| Petrol | #00575f | #93e3e7 |
| On petrol | #ffffff | #002a2e |
| Fields | #eaf1f0 | #121f21 |
| Pressed, pill | #dfebe9 | #1e3134 |
| Hairline | #d6e0e0 | #273c3f |
| Safe | #0a6140 | #85e0b2 |
| Delete | #a31414 | #ffb0a3 |

- Type: Mona Sans. Headings at width 112 to 118, weight 700. Text at normal width. Follow the phone's text size.
- Words on a photo always sit on a plate.
- Bars, floating buttons and menus are glass. iPhone: the system's own. Android: an own blur, section 18.
- Icons: the drawings in `Look.kt`, line of 2 on a field of 24. The new ones are in `Icons.swift`.
- Touch targets: 44 points on iPhone, 48 dp on Android.

## 9. In step with the phone's library

- iPhone: read and write through PhotoKit. Favourites, hiding, albums and edits are change requests. Deleting shows Apple's own question every time, so the app asks nothing before it, and deletes in one request for the whole pick.
- Android: `createFavoriteRequest` and `createTrashRequest` from Android 11. Offer the media management permission once, after the second deletion, so the question stops coming. On Android 10, ask for each file.
- Listen for changes on both, and animate them: Making room.
- Edits: iPhone as an adjustment on the original. Android as a new file next to the old one, linked in the local database.
- A photo that is both on the phone and backed up is one photo on the wall.
- Part access on either phone: show what was shared, and one row that offers the rest.

## 10. Backup

- iPhone: the upload extension needs full access to the library and can only be tried on a real phone, not in the Simulator. The system decides when it runs. A limited number of uploads may wait at once, so fill the list again each time it wakes.
- Long videos continue where they stopped if the server speaks the IETF resumable upload draft: it answers `OPTIONS` with `Upload-Limit` and sends the 104 response. PixelRoll's plan for its server (features list, D7) already names this draft. Check the version that iOS sends before building.
- Android: the engine that exists.
- The ring on the account picture: grey when off, moving while uploading, full when safe, a dot when it needs the person.
- Free up space: only photos with a checked copy on storage. Show how many and how much, then the system's question.

## 11. Without a connection

The app works from its local database and the files on the phone. It never checks for a connection before it shows or changes something.

- **On the phone alone:** wall, viewer, zoom, videos, details, picking, favourites, albums, archive, delete and undo, search, editor, Tidy up, On this day, the phone's own share menu.
- **Search** runs on a local full-text table: name, description, date, camera, kind, album, place. Place names come from a list of cities inside the app, so no lookup is sent.
- **Changes** are written locally at once, with an entry in a `pending` table (what, which photos, when, tries). One worker sends the entries in order when there is a network, and removes each when the server has it. Undo before that removes both. For the same field the later change wins; a photo deleted for good elsewhere stays deleted.
- **Pictures kept on the phone:** a tiny preview in the database and a wall-size picture for every photo; a screen-size picture for every photo that Free up space removed and for the ones looked at last. Free up space counts what is really won after these copies. How much room they may take is still to be measured.
- **Full size not here** (only on storage, or in iCloud with optimised storage): show the best copy at once and swap in the full size when it arrives, without a jump. Only when someone zooms past what the copy holds, or shares or exports the original, a small line on the photo says "Full size comes when you're connected". A video that is not on the phone shows its still picture and the same line after Play.
- **Waits and goes on by itself:** backup, changes for other devices, shared albums both ways. The Backup page says what it waits for; no other page does.
- **Needs a connection right then:** signing in, connecting storage, making a link, import, an AI service. The button's own page says "This needs a connection", and keeps what was typed.
- The pictures of the wall never come from the network while a finger is down.

Test it: flight mode from a cold start, through every screen above, then the network back, and compare the phone's database with the server's.

## 12. States

First open; access refused; part access; no photos; loading a large library for the first time (the wall fills from the newest); full size not here yet; backup off, waiting, stopped by a full storage; album empty; nothing found; link ended. Each has one line and at most one button.

## 13. Limits to meet

Measured on a four-year-old phone of each kind with 20,000 photos and 1,000 videos.

| What | Limit |
|---|---|
| Cold start to photos on screen | 1 second |
| Pinch, scroll and opening | No more than 1 dropped frame in 200 |
| Touch to first movement | 2 frames |
| Year handle, end to end | No empty tiles for longer than 150 ms |
| Memory while scrolling | 250 MB |

These are targets, not measurements.

## 14. Access for everyone

- Each photo speaks its kind, date and place, and "favourite" or "video, 31 seconds".
- Everything a gesture does also has a button or an action for the screen reader: larger, smaller, pick, delete, close.
- Text up to the largest size without cut words. Contrast 4.5 to 1 or more.

## 15. What exists, and what is new

"In the app" is in the Android app in a first form. "On the server" works on the web and has no phone screen yet.

**Looking**

- Phone and library in one wall, by day: In the app
- Pinch for size: In the app
- A handle through the years: In the app
- Works without a connection: In the app
- Search, favourites and delete without a connection: New
- Changes catch up by themselves: New
- Zoom, swipe, videos: In the app
- Favourites, archive, trash: In the app
- Pick many by drawing: In the app
- Details: camera, place, copies: On the server
- On this day: On the server
- Live and motion photos: On the server
- Stacks of similar shots: On the server
- Locked photos: On the server
- One pinch from a year to a pixel: New
- Favourites larger on the wall: New
- Sections by date, on or off: New
- Pick a whole day at once: New
- A closer look while picking: New
- Tidy up, one card at a time: New

**Albums and people**

- Albums: In the app
- Shared albums, comments, likes: On the server
- Links with a password and an end: On the server
- Your partner’s photos among yours: On the server

**Finding**

- Name, date, place, camera, kind: In the app
- Tags, and photos in no album: On the server

**Changing**

- Date, place, description: On the server
- Light, colour, looks, crop, horizon: New

**Backup, in Settings**

- By itself, with the app closed: In the app
- Long videos go on where they stopped: In the app
- Folders, Wi-Fi only, while charging: In the app
- Back up now, and what is waiting: In the app
- Free up space, checked first: On the server

**Storage and the rest, in Settings**

- Connect Cloudflare R2 step by step: In the app
- Storage list and how full it is: In the app
- Signed-in phones, delete account: In the app
- B2, S3, WebDAV and others: On the server
- People and invitations: On the server
- Import, computers at home: On the server
- Libraries, rules for copies: On the server
- AI services, Immich servers: On the server
- Use it before making an account: New

## 16. Order of work

1. The hard movements, alone: pinch, opening, zoom, pull down. On real phones, beside the phone's own app. Stop here until it feels right.
2. Photos without an account: library, viewer, picking, delete and undo, albums, search.
3. Settings: sign-in, storage, backup. Android's engine moves across; iPhone's extension.
4. Together: shared albums, comments, links, family, On this day. Reporting and blocking before it goes to the stores.
5. Editor, then Tidy up.

Each step: on both phones, in light and dark, with the largest text, with the screen reader, with reduced motion.

## 17. Still to decide

- The oldest iPhone system.
- Whether deleting a photo also deletes its backed-up copy, or asks.
- The code's licence for the App Store, and the word "Pixel" in the name. Both are on the repo's own open list.
- Whether people who come from another app on Android are asked once if they want sections by date.

## 18. The iPhone feel on Android

What has to be built, because Material does it another way:

| Part | How |
|---|---|
| Glass | Blur what is behind the bar, the floating buttons and the menus, tint it with the page colour at about 72 per cent, add a thin light edge. Blur works from Android 12. On Android 10 and 11 use the page colour at 94 per cent, without blur. The Haze library does this and has the same limits. Leave out Apple's light bending |
| Bar | Own component: three tabs with a sliding lens, and the Search button that stretches into the field. It floats above the system's gesture bar; with three-button navigation it sits above the buttons |
| End of a list | Turn off Android's stretch. An own overscroll effect gives way and springs back, with the Pages spring |
| Scrolling | An own fling that slows as on iPhone: speed times 0.998 for each millisecond |
| Menus, sheets, switches | Own components on the springs in section 6. A menu grows from its button |
| Touch feedback | No ripple. A pressed control shrinks a little and shows its pressed colour |

What stays Android's own:

- **Back gesture.** From either edge, on every layer: photo, album, sheet, menu, selection, then the Photos tab, then out of the app. Use `PredictiveBackHandler`, so the page follows the finger, and read which edge it came from. Older systems that report no progress play the same movement after the finger lifts. No screen may need its own edge swipe.
- **Years handle.** It lies where the back gesture starts. Reserve only the handle's own rectangle with system gesture exclusion, and only while it shows. Android limits how much of an edge an app may reserve, so never the whole edge.
- **Share menu, keyboard, permission and photo questions:** the system's.
- **Deleting.** The app's own question looks as on iPhone. Until the person lets PixelRoll manage photos, Android shows its own question instead. Never show both.

What cannot match:

- **Haptics.** The names in section 7 are requests; the phone's motor decides. Where the phone has no fine control, leave out the light ticks (`SegmentTick`, `SegmentFrequentTick`) and keep only press and hold, delete, undo and done.
- **Smoothness of the blur.** Measure it on a cheap phone while pinching. If frames drop, hold the blur still during the movement, and use the solid bar below that.

Try on real phones: a Pixel, a Samsung and a cheap one, beside an iPhone.

## 19. What comes from which app

| From iPhone Photos | From Google Photos | Left out, and why |
|---|---|---|
| The wall, its pinch and its order | Press and hold to pick, and draw on | iPhone's menu on press and hold: it stands in the way of picking |
| Strip, pull down, few buttons | Share while picking, the first and largest button | One long page for everything: albums end up too far down |
| Photos and albums on their own tabs | Sections by date, as a switch, and a whole day at once | AI answers before search results: slower and less exact for many people. Plain results come first; search by content is off until a service is connected |
| Slide to pick after Select | Free up space, with a plain word on what stays | Editing tools behind suggestions, and offers to order prints |
| | Editing tools one tap away | No way to pick everything in the iPhone's library |

## 20. Next build: fixes and additions after trying it on an iPhone (29 December 2026)

Tasks: PXJ-2 to PXJ-10 and PXN-19 to PXN-26. iPhone files are in `apps/ios/App`, Android files in `apps/android/app/src/main/kotlin/app/pixelroll/android`.

### 20.1 The topmost photos can be reached

- **Cause, read in the code:** with the newest at the bottom, no sections and more photos than fit the screen, the wall starts at 0, under the status bar and the buttons, and cannot be scrolled lower. iPhone: `WallView.plan`, `p.top`. Android: `wall/Plan.kt`, `up`.
- **Change, iPhone:** `p.top = header != nil ? headerHeight + 4 : room.top`, always.
- **Change, Android:** take `up` and `Room.tall` out again, so that `top` holds for every wall.
- **Keep:** opening at the newest, the zoom-out limit (counted without this space), the smallest photos going on under the bottom bar, and a tap on the status bar going to the first photo.
- **Check:** at 1, 3, 5, 9 and 15 across, go to the very top: the first photo lies wholly below the buttons and opens when pressed. Pinch there both ways without a jump. Same on Android; the unit test "many go on under it" turns round.

### 20.2 All settings are there

Compared with the website's settings (`settingsPlaces`, Account). The iPhone hides Backup, Free up space and Storage when nobody is signed in, and always on the test version.

| Setting on the website | iPhone today | Next build |
|---|---|---|
| Storage: list, how full, health | Hidden | Shown |
| Add storage | Hidden, R2 only | Shown, R2 first. Others open the website |
| One storage: limit, used as, new key, check, remove, days that deleted photos stay | Missing | New page |
| Rules for copies | Missing | New page, simple choices; the full editor opens the website |
| People and invitations | Missing | New page: list, invite, role, remove |
| Import | Missing | Row; opens the website, as files and Google's sign-in live there |
| Libraries | Missing | New page: list, download, who sees it |
| AI | Missing | Row with its state; connecting a model opens the website |
| Apps (Immich servers, command line) | Missing | Row; opens the website |
| Notifications: security, invitations, billing, product, support emails | Missing | New page with switches |
| Plan | Missing | Shows the plan. Nothing is sold in the app |
| Workspace name, address, ID | Missing | One page, to read and copy |
| Profile name | Shown, cannot be changed | Can be changed |
| Security activity | Missing | New page |
| Light or dark | Follows the phone | As the phone, light or dark |
| Phones signed in, sign out, delete account | There | Stay |

- Left out on purpose: Config (switches for developers).
- **Order:** Backup, Free up space, Storage / People, Import / Photos, Notifications, Appearance / More (Libraries, rules for copies, AI, Apps, Plan, Workspace) / Account, About.
- **Not signed in:** Backup, Free up space, Storage and People show too, each with "Sign in first", and lead to sign-in.
- **Test version (`Servers.trial`):** the pages show. Turning on backup, freeing space, adding storage, a new key and connecting an AI model stay off, and the page says: "This test version sends no photos and takes no storage keys. Its server gives a sign-in code to whoever asks." Rows that open the website say "Not in this test version". `Backup` keeps its own two guards, so no page can start it.
- **Android** shows Backup and Storage already and gets the missing pages with the same names and order.
- **Built on Android (PXN-26), and where it departs:** native are Photos, Notifications, Appearance, Libraries (a list), Plan, Workspace, Account with the name, and About. People, Import, Rules for copies, AI, Apps, Security activity and the page of one storage are rows that open the website and say so; there is one place to change them, and the app adds no second set of rules. On a server of one's own the app does not know the website's address, and the row says that it is there.
- **Check:** signed out, signed in, and as the test version: every row above is there and opens; on the test version no upload, key or connection call leaves the phone.

### 20.3 Search always has its box

- **Cause, likely:** an earlier build used the system's search field, which lives in the tab bar. Far up in the photos that build hid the tab bar. Its test opened Search only from the newest photos, where the field was there. Not reproduced.
- **Now:** the newer version has its own field in `MainBar` (`Times.swift`), in the one bar at the bottom.
- **Change, iPhone:** opening Search sets the focus once, so the keyboard comes without a second tap. Going back lets it go.
- **Check:** `test15_search_from_everywhere`: from the newest photos, far up, Months and Years (reached through the card), the field is wholly on the screen, can be pressed, is not under the keyboard, takes typing and finds photos, and closing leads back to the same place.

### 20.4 The search button grows into the box

One piece of glass from start to end, both ways, on the Zoom spring.

- **iPhone, today:** the glass is one piece and its neighbour keeps a distance of 10, but the magnifier of the button fades out while another one fades in with the field. **Change:** one magnifier that stays in the glass; only the words and the close button fade. The bar's rise with the keyboard runs in the same movement: no switch of place at 100 points of safe area.
- **Android, today:** from the tabs it is one movement. From Years, Months and All the growing field slides over the names. **Change:** those names leave the bar (20.6), so the tabs are all it has to draw together.
- **Check:** film it on the simulator and the emulator from All, Months and Years, open and close, with the keyboard. In no frame do two pieces overlap, are there two magnifiers, or does the right edge of the search glass move. Turned round halfway, it goes back from where it is.

### 20.5 Share opens the phone's own drawer

- **iPhone:** Share on a photo, and Share while picking, present `UIActivityViewController` at once. Today both open PixelRoll's own `SharePage` first, and the drawer is one more tap away.
- **What it gets:** the files as `UIActivityItemProvider`, so the drawer comes up before a large original is ready; `LPLinkMetadata` for the small picture and the count at its top. Live Photos go as Live Photos.
- **PixelRoll's own rows** (`applicationActivities`): **Make a PixelRoll link**, which opens today's page with only password, end date and Copy link; and **Add to a shared album**, which replaces the row of albums in `SharePage`.
- **When the link row shows:** signed in, and every chosen photo is backed up. Otherwise it is left out, so also on the test version. "Copy a link" under More follows the same rule.
- **iPad:** the drawer needs the button it came from as its anchor.
- **Android:** opens its own drawer at once already (`Intent.createChooser` in `ui/Acts.kt`). New there: the same two rows, as chooser actions from Android 14, and under More before that.
- **Check:** one photo, a video, a Live Photo and twenty photos; cancel keeps the picking, sharing ends it; without a connection a photo that is only in storage says "Full size comes when you're connected"; no temporary file stays behind.

### 20.6 The card from the left

- **What it is:** a small glass card, 196 wide, pinned 10 from the left at thumb height, over Photos only. It replaces Years, Months and All in the bar at the bottom.
- **Three groups:** how far back (**Years, Months, All**, one lit); which photos (**Favourites, Videos**, each on or off; both on means favourite videos; none on means everything, so there is no second "All"); **Sort by** (20.8).
- **Choosing:** Years, Months and All close the card. The other two groups keep it open, so the change is seen behind it. Favourites and Videos also hold in Years and Months, and the second line of the date says which are on.
- **Movement:** the card follows the finger from the first point. The photos shrink to 0.915, move 22 to the right, get round corners and dim by a fifth; date, buttons and bar fade to under half. Let go past halfway, or fast, and it opens on the Menu spring with the finger's speed; otherwise it goes back. One haptic at halfway: `.impact(flexibility: .soft)`, Android `GestureThresholdActivate`. It can be caught at any time. With reduced motion it fades, and the photos stay where they are.
- **Closes with:** a tap on the photos, a drag to the left, Android's Back, VoiceOver's escape.
- **iPhone, the drag:** to the right, starting within 150 of the left side, on Photos, with nothing open and not while picking. Mostly sideways (more than up or down) in the first 10 points, or it is a scroll.
- **Android, the drag:** the same, but starting 24 to 150 from the side. The first 24 belong to the system's Back gesture; its width is a setting of the phone, so read it from `WindowInsets.systemGestures`. Do not reserve the edge with system gesture exclusion.
- **Without the drag:** the date at the top left is a button for the same card, with a short upright line on its left end as the hint, named "Years, months and filters" for screen readers. The first time somebody scrolls far from the newest photos, the card looks out by 24 points once and goes back.
- **Years and Months:** one card for each, in the order of Sort by. A year opens its months, a month opens its photos. The Photos tab leads back to All.
- **Out:** `MainBar`'s `.reach` turn and `WallState.away` (`Times.swift`), the same in `wall/Bars.kt`, and All photos, Favourites and Videos in the view menu. Tests that press `reach.*` in the bar press the card's instead.
- **Suggestion, not decided:** Sections by date would fit on it too. Size stays with the pinch.
- **Check:** open, half open and back, thrown, caught while closing; from the date; on Android with the Back gesture at its narrowest and widest, and with three buttons; no scroll starts it, and it starts no scroll; each filter alone, both, and with nothing to show; largest text; light and dark; landscape and tablet.

### 20.7 Locked, on both phones

One folder in Albums. Archive is already the place for photos that should only be out of the way; Locked is for private ones. A third, "Hidden", would be hard to tell from these two, so none is planned.

**Both**

- Opens with the phone's own lock: Face ID, Touch ID or passcode; `BiometricPrompt` with `BIOMETRIC_STRONG or DEVICE_CREDENTIAL`. A phone without any lock is told to set one first, and locks nothing.
- Locks again when the app leaves the screen, and is covered in the list of open apps. Android: `FLAG_SECURE` while it shows, so no screenshots.
- Locked photos show in no wall, album, search, memory, widget, notification or share suggestion. The server already leaves them out of links and other people's view.
- **Move to Locked asks once**, on a sheet with one switch for the phone's own app. The last choice stays.
- **No photo is lost** is the rule above all others: PixelRoll never holds the only copy.
- The backed-up copy lies in the person's own storage, where whoever can open that storage can open it, unless the library is encrypted. The sheet's help says so.

**iPhone**

- **Today, read in the code:** `Model.move` only marks the photo in PixelRoll's database. It still shows in Apple's Photos. `Phone.read()` fetches without hidden photos, and `store.seen(all: true)` forgets what is no longer there. So hiding a photo without more would also make it vanish from PixelRoll's Locked.
- **What Apple allows:** an app may set `PHAssetChangeRequest.isHidden`. The photo leaves the library, albums and widget and goes to the Hidden album, locked by default since iOS 16, and with iCloud Photos on the person's other devices too. While that lock is on, no app gets hidden photos, whatever it asks for; only Apple's picker shows them.
- **Change:** with the switch on, first make sure PixelRoll can still show the photo: it is backed up and checked, or an own copy is made in the app's protected files (`completeUnlessOpen`, left out of iCloud backup) until it is. Then hide it. Keep its row with a mark "hidden by us", so that `seen` does not forget it.
- **Taking it out of Locked:** try `isHidden = false` with the stored asset. Whether iOS lets an app do that while the album is locked is not known: try it on a real iPhone before anything else. If not, the photo comes back in PixelRoll at once, and one line says "Unhide it in the Photos app to see it there too".
- **If PixelRoll is removed:** the originals are in Apple's Hidden album. Only PixelRoll's own second copies go.
- **Never:** take the original out of Photos and keep it in the app.

**Android**

- **Before PXN-24:** no Locked page; the server's `locked` was not used.
- **What Android allows:** there is no way to mark a photo as hidden for other apps, and none to put it into another app's locked folder. An app can move it into its own files, and Android deletes those with the app.
- **Change:** the page, the action in the bar's More and in the viewer, and `locked` in the local database next to `archive`.
- **With the switch on:** when the copy in storage is checked, by the same rule and code as Free up space (`backup/Free.kt`), Android's own question takes the file off the phone. A small preview and a screen-size picture are fetched into the app's picture store, which Android may empty; full size and videos come from storage.
- **Not backed up:** it is locked in PixelRoll only and stays in the gallery. The folder says "Other photo apps still show 3 of these. Back them up to take them off the gallery."
- **Taking it out of Locked:** back into the gallery with its date and place, after the file is there and checked.
- **If PixelRoll is removed:** what was in the gallery still is; the rest is in the person's storage, and comes back after signing in again.
- **Not signed in, or the test version:** the switch is off and says why.
- **Check, both:** lock one, twenty, a video, a Live Photo; without a connection; end the app in the middle of each step and see that at least one good copy exists; remove the app and count; unlock again; a second phone on the same account.

### 20.8 Sort by

- **Name:** "Sort by" in Settings, Photos, and on the card (20.6): **Newest at the bottom** or **Newest at the top**. It replaces "Newest at the bottom" with its switch.
- **At first:** bottom on iPhone, top on Android.
- **Android:** `Prefs.newestLast` gets the default `false`. A choice somebody made is stored, so it stays. The view menu's own row goes, as the card has it. iPhone: no change of default (`Model.swift`).
- **It turns round:** the wall, Years, Months, and where the app opens. Albums keep their own order. The Photos tab goes to the newest, wherever that is.
- **Changing it** leads to the newest photo, on the Flip spring; with more than a screen in between, a short fade.
- **Check:** both ways on both phones, with sections on and off, at every size; new photos arriving while the wall is open; an update over an app where nothing was chosen, and one where bottom was chosen.
