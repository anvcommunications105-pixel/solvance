# USB IVR serial protocol

What is known about the Vasudha Marketing 4G USB IVR / Auto Dialer. Anything not listed here is unknown, and Solvance does not guess it.

## Device

| Property | Value | Source |
|---|---|---|
| USB ID | VID `0483`, PID `5740`, revision `0200` | Windows device properties |
| Reported name | STM32 Virtual ComPort | Windows device properties |
| USB class | `02/02/01` (CDC-ACM serial). One interface, not a composite device | Windows device properties |
| Driver | Microsoft `usbser` | Windows device properties |
| Port and speed | COM5, 115200 baud | Tested by the owner |
| USB audio interface | None | Windows device properties |

## Messages the device sends

The owner captured these from the real device.

| Message | Meaning | Notes |
|---|---|---|
| `FREE` | The line is idle | |
| `BUSY` | The line is in use | Does **not** mean a call was answered |
| `INUM:<number>:<event id>` | Incoming call with caller number | |
| `<event id>@<field>@"yy/MM/dd,hh:mm:ss+zz"@<number>@<field>;` | Event record | See below |
| `ERROR:000` | Error | Returned to a standard AT command. Other codes are unknown |

Event record details:

- The time zone looks like quarter hours: `+22` is +05:30, which matches India.
- It is unknown which moment the timestamp marks.
- The second field (`000000000000000000`) and the last field (`M`) are undocumented. They are stored as received.
- The line ending is undocumented. The parser accepts CR, LF and `;`.

## Commands to the device

None are documented. Two web searches found product listings only, and no SDK, manual or command list. No vendor software was found installed on the test computer. The device answered `ERROR:000` to a standard AT command, so AT support must not be assumed.

Solvance therefore opens the port for reading only and never writes to it.

## What to ask the manufacturer

1. The full serial command list, with responses and error codes, for: dial, answer, reject, hang up, DTMF, SIM status, signal strength and network registration.
2. How the device reports that a call was answered, and by which side it was ended.
3. The meaning of every field in the event record.
4. The line ending and any delay needed between commands.
5. How to get call audio in and out: USB audio, PCM over a serial port, or an analog jack. Include sample rate and format.
6. Whether recordings are stored on the device, and how to read them.
7. Written permission to integrate, plus any SDK or licence terms.

The code is in `shared/usb-ivr/protocol.ts`.
