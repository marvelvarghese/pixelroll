# Large videos from your phone

The Immich app sends each file in one piece. Cloudflare, where PixelRoll runs, refuses a piece over 100 MB, so the app cannot back up a long video. Photos and shorter videos are not affected. The web page and `pixelroll photos upload` take files as large as your storage does: 2 GB on most WebDAV servers, far more on Nextcloud and elsewhere. An encrypted library takes files of up to 95 MB.

Another app can bring the large ones:

1. **Turn on camera upload** in OneDrive, Dropbox or Nextcloud on the phone, with videos included. Two settings matter:
   - Keep the original format, if the app offers to convert.
   - If you do not want your photos there as well, choose videos only.
2. **Connect that storage** in PixelRoll with access to read all of it. The folder is outside PixelRoll's own.
3. **Add the folder as a camera folder** for your library, such as `Pictures/Camera Roll` (OneDrive), `Camera Uploads` (Dropbox) or `InstantUpload/Camera` (Nextcloud). You need to be an owner or admin of the workspace.

PixelRoll looks for new files in it every ten minutes. OneDrive and Dropbox tell it about them within a quarter of an hour, Nextcloud once a day unless you refresh its files. A video over 95 MB becomes a photo in your library, with as many copies as your other photos. The app then shows it as backed up.

PixelRoll only reads the camera folder. Once a video is in your library you can delete it there.

## A picture and a smaller copy

A video over 100 MB is too large for PixelRoll to work on. It shows an icon and plays from its original. With a [home agent](home-agent.md) and ffmpeg on a computer of yours, it gets a real picture and a copy that plays everywhere.
