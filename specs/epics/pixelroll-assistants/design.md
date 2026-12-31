# pixelroll-assistants: design

## 1. Siri
App Shortcuts for set phrases on every iPhone the app runs on, and Apple's app schema for photos where the iPhone has it. The photos on the wall are given to the phone's own list with date, place, album and favourite; the list stays on the phone.

## 2. Gemini
One AppFunction, "find photos", that answers from the app's own search with small pictures only Gemini may open. Android 16 and later. It is the app and not our server, since the photos then come from the phone.

## 3. What is never given
Locked, archived and deleted photos. A photo leaves the list the moment it is locked; if that fails, the whole list is made again. A test holds it before every release.

## 4. Switches
Both are off at first. The switch says in plain words what goes where: for Gemini, that the request goes to Google, and that a photo somebody shares with it may be kept and looked at there.

## 5. Out of scope
Deleting by voice, an MCP server for assistants, assistants on the website.
