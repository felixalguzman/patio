# Patio interface

The live view borrows the layout of a printed score sheet. Opening a camera, reviewing footage or inspecting performance shifts the focus to a dark viewing surface.

## Live view

- Put the camera name above the image so it never covers a face or timestamp. Use Barlow Condensed 800 for names and IBM Plex Mono 500 for channels, rates and times.
- Use ink #181a29 on paper #f2f2ed. Repeat blue, orange and green in reading order. The colors help locate cameras and carry no health meaning.
- Give each preview a 15-segment meter. One segment represents one frame per second up to 15. Keep the numeric value visible above that range. Leave the meter blank until there is a sample.
- Keep recordings and pause in the header. Put diagnostics in the overflow menu and orientation controls inside the selected camera.

## Recordings and performance

Use a charcoal surface with mint for measured values and the selected time. Keep the video and timeline together on narrow screens, with the event list below.

The stepped activity chart counts matching recorder tags in 15-minute intervals. Its height is relative to the busiest interval. The strip below it shows recording coverage separately. A quiet period can still have footage.

The performance gauge counts playing previews. The input rate uses changes in the browser's total frame counter, including dropped frames. The displayed percentage uses total frames minus browser drops across currently live previews. Offscreen video can affect these counters. They cannot diagnose packet loss or measure scene-to-screen delay.

Reuse the player watchdog for sampling. Draw diagnostics only when open. Keep fonts local and avoid extra stream connections, per-frame layout changes and chart dependencies.
