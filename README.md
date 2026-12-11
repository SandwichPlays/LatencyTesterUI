# LatencyTesterUI

Browser dashboard for the Lattoll USB latency tester. View press and release latency in microseconds, inspect raw HID reports and timestamps, compare snapshots, and export captures as CSV. This repository contains the UI only.

## Run locally

Use Node.js 24 and npm:

```sh
npm ci
npm run dev
```

Open the localhost URL printed by Vite. Select **Demo Sim** to try the dashboard without a board. Choose a capture mode, use **Pause / Arm** to control sampling, and **Reset** to clear the capture. Demo values are synthetic, not hardware measurements.

## Connect a tester

Use desktop Chrome or Edge at localhost or on HTTPS. Choose **Connect WebHID (P7)** for the tester’s HID interface or **Serial (COM)** for its WCH-Link UART (921600 baud). Select the correct device in the browser’s permission prompt. On Linux, your user may also need permission to access the HID or serial device.

Save a snapshot before swapping devices, then reset the capture before measuring the next device. Snapshots are kept in memory until the page reloads. CSV exports the current rolling capture (up to 1,000 samples); the raw HID log keeps up to 100 reports. P95 and P99 use nearest rank.

**WebDFU:** The dashboard can hand off to the board’s DFU bootloader and flash a compatible `.bin`. Firmware is not included. Only flash an image built for your board.

## Verify

```sh
npm test       # protocol boundaries and statistics
npm run build  # TypeScript check and production bundle in dist/
npm run preview
```

Hardware and flashing require a physical board and are not covered by the automated tests.

## Deploy on Vercel

Import the GitHub repository and choose the **Vite** framework preset. Use `npm run build` as the build command and `dist` as the output directory. No GitHub Actions workflow is required.
