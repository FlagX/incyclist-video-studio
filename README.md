# Incyclist Video Studio

Creates video routes for [Incyclist](https://incyclist.com) from GoPro footage and the GPX recording of a bike computer.
For every video you get **XML (`<gpx-import>`) + MP4 + GPX + preview image**. The user interface is available in German and English.

## Using it

1. **Load** – choose the folder of the camera (`*.MP4`, `*.LRV`, `*.THM`; subfolders are searched as well) and the GPX file (activity exported
   from Garmin Connect). Split GoPro recordings (`GH010042`, `GH020042`, …) are joined. LRV files are used as fast preview, THM files are ignored.
2. **Reference point** – which picture belongs to which place? This is matched automatically by the best information there is:
   the GPS of the camera → its motion sensor → the motion in the picture (stops are matched with the speed) → its clock.
   The buttons *Stop 1, 2, …* show whether it is right: the bike must be standing there. If not, go to a place in the recording that you
   recognise, press *Match this picture* and click the same place on the map or in the speed curve. One point is enough for all recordings.
   If the GPS of the camera fits to the ride, this step is optional and *Next* goes directly to the videos.
3. **Videos** – parts of the ride that are exported. One video per recording is suggested, or on request videos of about 30 minutes, split at a stop if
   possible. To make your own, go to a place in the recording and press *Start video here*, then *End video here*, as often as you like. A right-click in the
   picture, on the map or in the timeline does the same. They can also be created from a recording, from start and end time, or from one stop to another. A suggestion that you have not touched is not exported any more once you make your own video of the same part.
   Open one to refine it. Map, timeline and clock then show only this video:
   - **Start/end** – type, use the current picture, or drag the edges in the timeline.
   - **Stops** – one click removes or keeps a stop: in the list, in the timeline, on the map or in the picture. The list can be filtered by recording, time,
     duration and state. If the position changes at a cut, a *cut marker* is written to the XML (automatically from 3 m on, or as you choose).
   - **Tasks** – checklist of the problems that were found automatically (gradient spikes, jumps in speed, too slow, GPS gaps, missing cut markers).
     Accept the recommended solution, choose another one, or dismiss it. The same with a right-click on the mark in the timeline. If a solution was not
     enough, the task stays open and says so.
   - **Track** – mark the start and end of a climb where you see it in the video, and the profile is moved to fit. Select a range in the timeline to smooth it,
     limit the gradient or make the speed change evenly.
   - **Details** – title, country (detected), description, segments, preview image (384×216, from the film or an imported JPG, PNG or WebP) and *Next-Video*.
   - **Export** – plays the result without the cuts, with elevation profile, gradient and speed, and exports it. There are presets for the video format
     (H.264 or H.265, resolution, frame rate, quality or bitrate, software or graphics card). Your own can be saved and used for new projects.
     Before it starts you see the estimated size and the free space.

Every change is saved automatically. If you begin something else, the last five unfinished projects are offered on the start screen.

Import the exported folder in Incyclist.

Keys: `Space` play, `←`/`→` 1 s (`Shift` 10 s, `Alt` 1 frame), `I`/`O` start/end of the selection, `X` cut out, `S` new video, `Ctrl/Cmd+Z` undo.

The installers are not signed. macOS: after the first attempt to open the app, allow it in *System Settings → Privacy & Security*.
Windows: *More info → Run anyway*. Linux: make the AppImage executable.

Recordings and videos never leave the computer. The map loads tiles from OpenStreetMap, and the terrain model (only if selected) from the AWS Terrain Tiles.

## Good to know

- Export has no sound: Incyclist changes the playback speed all the time.
- Output is H.264 with 24–30 fps unless you choose something else, always with one key frame per second and no B-frames.
- H.265 files are smaller, but not every device can play them. Try a short video in Incyclist first.
- Incyclist calculates distances and speeds from the exported GPX file, so that file contains the cleaned positions, one point per second of the video,
  and its time is the time within the video. Keep it next to the XML.
- At a cut marker (`<cut time="…"/>`) Incyclist closes the gap in the distance. Without a marker it would show a very high speed there.
- Colours: amber needs a decision, grey marks are stops that are cut out, violet is uphill and teal downhill.
- Stops, cuts and corrections belong to the time of the ride. After a new reference point the automatic stops are searched again, your own changes stay.
- For HEVC recordings (GoPro Hero 6 and later, depending on the resolution) a small preview copy is created first. If the `.LRV` files of the camera are next
  to the recordings, they are used instead.

## Development

```
npm install
npm run testdata   # simulated ride with known truth: videos + bad GPX, in testdata/
npm run dev
npm test           # includes a complete export that is loaded with the parser of incyclist-services
npm run build && node test/ui.mjs && node test/ui-videos.mjs && node test/ui-gps.mjs   # drive the real app
npm run dist       # installer for this computer; .github/workflows/build.yml builds all of them
```

`src/core` has the calculations without any dependency on Electron or the DOM, `src/main` files, ffmpeg and export, `src/renderer` the React user interface.
Optional: put the samples of [gpmf-parser](https://github.com/gopro/gpmf-parser/tree/main/samples) into `testdata/gopro` to test with real GoPro files.

License: GPL-3.0-or-later. The installers contain [ffmpeg](https://ffmpeg.org) (GPL).
