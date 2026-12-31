# ios: runbook

It needs a Mac with Xcode 26.1 or later. Nothing has to be installed besides.

    open PixelRoll.xcodeproj          # run it
    scripts/engine.sh                 # the engine's tests, without a phone
    scripts/simulator.sh              # builds it, makes a phone with a library, and tries everything
    scripts/simulator.sh out Photos   # only that class of UITests/, with its pictures in out/

The classes are First, Photos, Rest, Looks, Dark, Still, Measures and Together. The script also says in words what is on each picture and where, for whoever has only the log. With no class named, everything runs, all of it on a phone in the light: `Dark` and `Still` have to be named for the phone to be set for them.

`scripts/library.swift` draws the library that is tested with, so no picture is kept here. `Together` needs Node 22 and starts this repository's own server.

The project file reads its folders as they are, so a new file needs no change in it.

## On your own iPhone
With an Apple account in Xcode, a free one too, and the phone paired:

    xcrun devicectl list devices
    TEAM=ABCDE12345 PHONE=<identifier> scripts/phone.sh

It is a release build without the upload extension. It signs in to stage, PixelRoll's test server, and shows the code that stage gives, since stage sends no email. Whoever knows an address can sign in with it there, so this build has no backup and frees no space (`PIXELROLL_TRIAL`): no photo leaves the phone. `SERVER=https://…` names another server, which then has to send its codes by email. The library is the real one: deleting asks first, and favourites, albums, dates and edits are changed in Apple's Photos too. With a free account the phone opens it for 7 days.

## Which server
A debug build talks to stage; another one can be named before signing in. A release has none until `PIXELROLL_SERVER` and `PIXELROLL_WEB` are given to `xcodebuild`; it must not be stage, which gives the login code to whoever asks.

## Before it can go to anybody
A developer account; a bundle id and an app group that are the owner's; signing; and Apple's word on the upload extension, which works on a real phone only. None of it is here.

## What a simulator cannot say
How smooth it is, what a haptic feels like, whether the upload extension runs, and Live Photos. Those need a phone.
