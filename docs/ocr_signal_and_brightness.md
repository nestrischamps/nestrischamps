# OCR Signal Quality & Brightness Calibration

Video capture brightness varies widely depending on how the NES video signal reaches your capture card. Setting the Brightness slider to match your hardware prevents both dark, unreadable captures and clipped, washed-out colors.

## Why Capture Brightness Varies

Analog composite video is designed around a 75-ohm load.

- **Passive Y-cable splitters** wire a CRT TV and a capture card in parallel (37.5 ohms combined). That drops the signal voltage roughly in half, making the captured video noticeably darker on both the TV and the capture card.
- **Powered active splitters (distribution amplifiers)**, buffered **TV video-out** ports, **direct connections** without a splitter, and **AV-to-HDMI converters** keep each output properly terminated, so whites stay at normal full-range levels.

## When Brightness Is Wrong

- **Too low** (e.g. a passive Y-splitter left near `1.00`): digits and board colors sit in a narrow dark range, causing missed digits and wrong block color reads.
- **Too high** (e.g. an active splitter or HDMI capture left at `1.75`): whites and lighter colors clip to `255`, washing out piece colors and making grey background bricks look white.

## Typical Brightness Values

| Setup | Typical Brightness |
| --- | --- |
| Powered active splitter / distribution amplifier | `1.00` – `1.15` |
| TV video-out pass-through | `1.00` – `1.15` |
| AV-to-HDMI converter / HDMI capture | `1.00` – `1.15` |
| Direct composite connection (no splitter) | `1.00` – `1.15` |
| Window / screen capture | `1.00` |
| Passive Y-cable splitter | `1.50` – `1.90` |

## How Auto-Brightness Works

When you calibrate in the setup wizard or click `Auto` next to Brightness on the calibration tab, NESTrisChamps samples the raw, unfiltered `score` box:

- It uses the 95th percentile luma (white digit strokes, ignoring isolated noise spikes) and the 15th percentile luma (black background).
- It picks the lowest `0.05` step between `1.00` and `2.50` that brings white digits up near `235` without clipping.
- While the calibration tab is open, NESTrisChamps checks the score box and warns if Brightness is clipping an already bright signal, if the capture looks too dark, or if the black level is elevated (washed out).

![Brightness controls with Auto button and signal warning](../public/docs/ocr_brightness_controls.webp)

If the black background looks grey even at `Brightness = 1.00` (common with limited-range `16–235` capture devices), bump **Contrast** slightly (`1.05` – `1.20`) or switch the capture card to full RGB range in OBS / device settings.
