# Hardware test report

Date: 31 December 2026. Device: Vasudha Marketing 4G USB IVR on COM5, Vi SIM.

## Real hardware

| Check | Result | Evidence |
|---|---|---|
| Windows detects the device | PASS | `USB Serial Device (COM5)`, VID 0483, PID 5740, status OK |
| Audio interface exposed over USB | FAIL | Only one interface, class 02/02/01 (serial). No USB audio class |
| Serial messages, incoming number, FREE and BUSY | PASS (owner's test) | Captured by the owner in a terminal program before this work |
| Read the port from this computer during development | BLOCKED | `Access is denied`: another program had COM5 open. PuTTY was running |
| Solvance connects to the real device | PASS | Owner's screenshot of the live site, 31 Dec 2026 9:17 pm: status Available, `FREE` received |
| Solvance shows a real incoming call and caller number | PASS | Owner's screenshot of the live site: incoming call popup with the caller's number |
| Call ends, wrap-up opens, one row in Call Logs | PENDING | Not yet confirmed by the owner |
| Known customer shown for a real caller | PENDING | The test caller was not a customer |
| Unplug and reconnect | PENDING | |
| Answer, reject, hang up, dial | BLOCKED | No documented command |
| Two-way audio, recording, AI conversation | BLOCKED | No audio interface |

The sound devices on the computer (Realtek, Intel, EShare, NVIDIA) belong to the laptop or its software. None belongs to the USB IVR.

## Simulated

These used the parser with sample messages, not the device: byte-by-byte input, several messages together, incomplete messages, repeated events, retries, incoming call through to wrap-up, disconnect during a call.

## How to run the pending real test

1. Close PuTTY and any other program that uses COM5.
2. Open Solvance in Chrome or Edge on the computer with the device.
3. As an admin, open Telephony Settings, then USB IVR Diagnostics. Register the device and assign an agent.
4. Open the softphone and choose **USB IVR**, then **Connect device**. Pick the device in the browser window.
5. Call the SIM from another phone. Check that the popup shows the right number.
6. End the call. Check that the status returns to Available and the call is in Call Logs once.
7. Unplug the device, plug it back in, and check that it reconnects.
8. Use **Export log** in USB IVR Diagnostics and attach the file to this report.
