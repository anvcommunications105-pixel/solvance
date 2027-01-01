# Implementation status

USB IVR (physical SIM) and AI voice, 1 January 2027. See also [HARDWARE_TEST_REPORT.md](HARDWARE_TEST_REPORT.md), [AI_VOICE_SETUP.md](AI_VOICE_SETUP.md), [DEPLOYMENT_GUIDE.md](DEPLOYMENT_GUIDE.md) and [docs/usb-ivr-protocol.md](docs/usb-ivr-protocol.md).

## Built and covered by automated tests

- Serial message parser
- Incoming call records: customer match, no duplicates, end of call, wrap-up, history
- Device registration, assignment to agents and teams, deactivation, activity log
- One user at a time per device; agencies cannot see each other's devices, calls or customers
- Provider choice per user. While USB IVR is selected, every Vobiz call route is refused
- AI agent drafts, choice of 14 Sarvam voices with preview, and a real check of each AI part
- Connecting to the USB device again after a page reload. Not yet confirmed with the real device
- Talking to an AI agent in the browser through Sarvam, with interruption. Tested with real Sarvam on a local server, using synthetic customer speech. Real microphone pending
- AI phone calls through Vobiz, one at a time: live text, interruption, end call, summary. Tested with a simulated phone line and real Sarvam in Marathi. A real call in Marathi worked in both directions on 1 January 2027
- Dograh as an optional calling engine for each agent, switched off by default. Tested only with a mocked Dograh server. Real call and live server pending

## Tested with the real device on the live site

- Connecting from the browser, live status, incoming call popup with caller number

## Built, but not yet confirmed with the real device

- End of call, wrap-up and the saved row in Call Logs
- Customer details for a known caller
- Unplug and reconnect

## Blocked

| Feature | Blocker |
|---|---|
| Dial, answer, reject, hang up, SIM status, signal strength | The manufacturer has not documented any command |
| Two-way audio, recording, AI calls on the SIM device | The device has no USB audio interface |

## Not built

Windows connector, AI campaigns, live AI dashboard, human takeover.

## Acceptance criteria

| Criterion | Result |
|---|---|
| USB connectivity | PASS with the real device on the live site |
| Incoming caller number detected | PASS with a real call on the live site |
| Incoming call answered | BLOCKED: no command |
| Outgoing call placed | BLOCKED: no command |
| Manual two-way audio | BLOCKED: no audio interface |
| AI hears the caller | SIM device: BLOCKED, no audio interface. Vobiz: PASS on a real call |
| Caller hears the AI | SIM device: BLOCKED, no audio interface. Vobiz: PASS on a real call |
| Marathi, Hindi and English conversation | On calls: BLOCKED, no audio interface. In the browser: PASS on a local server with real Sarvam and synthetic customer speech |
| Call interruption | On calls: BLOCKED, no audio interface. In the browser: PASS on a local server with real Sarvam and synthetic customer speech |
| Hang-up | BLOCKED: no command |
| Human takeover | BLOCKED: no audio interface |
| Call history saved | PASS with simulated device messages in tests. Real call pending |
| Vobiz still works | PASS in existing automated tests. No live call was made |
| Security and permission checks | PASS for the new features. See known issues |
| No accidental paid fallback | PASS in automated tests |

## Known issues that existed before this work

- Live update messages (Socket.IO) have no login check and send Vobiz call details to every connected client. USB call data is never sent this way.
- Vobiz call control routes do not check who owns the call.
- Recordings of calls are stored in the Git repository under `server/data/recordings/`.
