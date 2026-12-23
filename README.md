# Incyclist Video Studio

Creates video routes for [Incyclist](https://incyclist.com) from GoPro footage and the GPX recording of a bike computer.
For every segment you get three files: **XML + MP4 + preview image**. The user interface is available in German and English.

## Using it

1. **Files** – choose the GPX file (activity exported from Garmin Connect) and all videos of the ride. Split GoPro recordings
   (`GH010042`, `GH020042`, …) are joined.
2. **Sync** – happens automatically, by the best information there is:
   the GPS of the camera → its motion sensor → the motion in the picture (stops are matched with the speed) → its clock.
   To check it, go to a distinctive place in the video, press *Show this picture on the map* and click that place.
   Do this before you edit cuts by hand: cuts belong to the time of the ride, not to the video.
3. **Track** – GPS errors, distances and elevation are cleaned up automatically. Sliders control the smoothing, a terrain model can
   be used for the elevation. Single places can be corrected on the map or by selecting a range in the timeline.
4. **Cuts** – stops are suggested. Time without video is left out by itself.
5. **Segments** – every segment becomes a video, chained by *Next-Video*. A new segment is suggested wherever the camera was off while riding on.
6. **Export** – import the resulting folder in Incyclist.

Keys: `Space` play, `←`/`→` 1 s (`Shift` 10 s, `Alt` 1 frame), `I`/`O` start/end of the selection, `X` cut out, `S` new segment, `Ctrl/Cmd+Z` undo.

The installers are not signed. macOS: after the first attempt to open the app, allow it in *System Settings → Privacy & Security*.
Windows: *More info → Run anyway*. Linux: make the AppImage executable.

Videos never leave the computer. The map loads tiles from OpenStreetMap, and the terrain model (only if selected) from the AWS Terrain Tiles.

## Good to know

- Export has no sound: Incyclist changes the playback speed all the time.
- Output is H.264 with 24–30 fps, one key frame per second and no B-frames.
- Where a part is cut out, the elevation continues at the height where the previous part ended, so that there is no wall in the profile.
- The XML is the `<kwt>` format of Incyclist, because it contains distance, elevation, position and video frame explicitly.
  With the `<gpx-import>` format Incyclist would calculate the distances from the GPS points again.
- For HEVC videos (GoPro Hero 6 and later, depending on the resolution) a small preview copy is created first. If the `.LRV` files of the camera are next
  to the videos, they are used instead.

## Development

```
npm install
npm run testdata   # simulated ride with known truth: videos + bad GPX, in testdata/
npm run dev
npm test           # includes a complete export that is loaded with the parser of incyclist-services
npm run build && node test/ui.mjs   # drives the real app
npm run dist       # installer for this computer; .github/workflows/build.yml builds all of them
```

`src/core` has the calculations without any dependency on Electron or the DOM, `src/main` files, ffmpeg and export, `src/renderer` the React user interface.
Optional: put the samples of [gpmf-parser](https://github.com/gopro/gpmf-parser/tree/main/samples) into `testdata/gopro` to test with real GoPro files.

License: GPL-3.0-or-later. The installers contain [ffmpeg](https://ffmpeg.org) (GPL).
