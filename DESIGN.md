# Patio interface

The live view borrows the layout of a printed score sheet. Keep that light surface, ruled rows and typography across the grid, playback and diagnostics.

## Live view

- Put the camera name above the image so it never covers a face or timestamp. Use Barlow Condensed 800 for names and IBM Plex Mono 500 for channels, rates and times.
- Use ink #181a29 on paper #f2f2ed. Repeat blue, orange and green in reading order. The colors help locate cameras and carry no health meaning.
- Put the matching NVR tag count next to each name. Keep frame counters in the performance panel. Use one shared time scale with separate, labeled rows for the cameras.
- For three cameras, show one large view alongside two smaller views. Stack the leading view above the pair in portrait. Use three columns in short landscape windows.
- Keep recordings and pause in the header. Put diagnostics in the overflow menu and orientation controls inside the selected camera.

## Recordings and performance

Use paper with ink rules, and match each group timeline row to its camera heading. Keep the video and timeline together on narrow screens, with the event list below.

The stepped activity chart counts matching recorder tags in 15-minute intervals. Its height is relative to the busiest interval. The strip below it shows recording coverage separately. A quiet period can still have footage.

The performance gauge counts playing previews. The input rate uses changes in the browser's total frame counter, including dropped frames. The displayed percentage uses total frames minus browser drops across currently live previews. Offscreen video can affect these counters. They cannot diagnose packet loss or measure scene-to-screen delay.

Reuse the player watchdog for sampling. Draw diagnostics only when open. Keep fonts local and avoid extra stream connections, per-frame layout changes and chart dependencies.
