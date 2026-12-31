# Implementation status

USB IVR (physical SIM) and AI voice, 31 December 2026. See also [HARDWARE_TEST_REPORT.md](HARDWARE_TEST_REPORT.md), [AI_VOICE_SETUP.md](AI_VOICE_SETUP.md), [DEPLOYMENT_GUIDE.md](DEPLOYMENT_GUIDE.md) and [docs/usb-ivr-protocol.md](docs/usb-ivr-protocol.md).

## Built and covered by automated tests

- Serial message parser
- Incoming call records: customer match, no duplicates, end of call, wrap-up, history
- Device registration, assignment to agents and teams, deactivation, activity log
- One user at a time per device; agencies cannot see each other's devices, calls or customers
- Provider choice per user. While USB IVR is selected, every Vobiz call route is refused
- AI agent drafts

## Built, but not tested with the real device

- Connecting from Chrome or Edge, live events, unplug and reconnect
- Incoming call popup, USB softphone panel and diagnostics (checked with simulated calls only)

## Blocked

| Feature | Blocker |
|---|---|
| Dial, answer, reject, hang up, SIM status, signal strength | The manufacturer has not documented any command |
| Two-way audio, recording, AI calls | The device has no USB audio interface |

## Not built

Windows connector, speech recognition, conversation engine, live speech, AI test chat, AI campaigns, live AI dashboard, human takeover.

## Acceptance criteria

| Criterion | Result |
|---|---|
| USB connectivity | PASS in Windows. Not tested in Solvance |
| Incoming caller number detected | PASS in the owner's terminal test. Not tested in Solvance |
| Incoming call answered | BLOCKED: no command |
| Outgoing call placed | BLOCKED: no command |
| Manual two-way audio | BLOCKED: no audio interface |
| AI hears the caller | BLOCKED: no audio interface |
| Caller hears the AI | BLOCKED: no audio interface |
| Marathi, Hindi and English conversation | BLOCKED: no audio interface |
| Call interruption | BLOCKED: no audio interface |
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
