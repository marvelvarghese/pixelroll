# pixelroll-editing: design

## 1. The format
`PhotoEdit`: a version, `adjust` (named sliders from -100 to 100, or 0 to 100 where less than nothing makes no sense), `look` (a name and a strength), `crop` (a rectangle in shares of the turned picture, quarter turns, a mirror, and degrees for the horizon). What is missing is nothing: 0, no look, no crop. A name a reader does not know is kept and not applied, and the photo's page says that the edit was made with a newer version.

The order in which it is applied is fixed: turn, mirror, straighten, crop, light, colour, look, sharpness and noise, vignette.

What each number does is a function of one colour, written down once in `packages/contracts/src/photo-edits.ts`, and the same for a point of the crop and for the vignette. `packages/contracts/photo-edits/samples.json` is made from it, and is what the iPhone app, the Android app and the website are tested with. The names of the sliders are brightness, contrast, highlights, shadows, black point, saturation, vibrance, warmth, tint, sharpness, noise and vignette; a look is a set of them with a name. Sharpness and noise are left to each device's own graphics.

## 2. Where it is kept
| | The original | The settings | The edited picture |
|---|---|---|---|
| iPhone | Apple's library | Apple's library, as adjustment data | Apple's library |
| Android | the phone's gallery, untouched | the app's database, and the library | one file PixelRoll made, replaced by the next edit |
| The library | its copies, as they are | beside the photo | a file of its own, made from it, that can be made again |

Copies are counted for the original only. Deleting a photo deletes all three.

## 3. The page
The tools stay one tap away under the photo, the photo stays large, and a slider that was changed is marked. Everything that is not used every day is behind More.

## 4. Privacy
Edits are made on the phone or in the browser. No picture is sent to a service to be edited.

## 5. Out of scope
RAW development, layers, presets for sale, editing videos beyond what the phones do, pictures made from words.
