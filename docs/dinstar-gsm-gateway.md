# DINSTAR GSM gateway

Status: monitoring works. AI calls through the gateway are in test: only the Super Admin can make them, one at a time. They have been tested with a simulated gateway, not yet with a real call.

Solvance runs on the internet and cannot reach an address such as `192.168.11.1`. A small program, the connector, runs on a computer in the same network as the gateway. It reads the gateway and reports to Solvance every 10 seconds.

## Set up

1. In Solvance, open **Telephony Settings**, **GSM Gateway**, and add the gateway. Press **Create connector key** and copy the key. It is shown once.
2. In the gateway's own web page, set a user name and password for the HTTP API.
3. In the `connector` folder, copy `connector.env.example` to `connector.env` and fill in the key, the user name and the password. Git ignores this file. Never send it to anyone.
4. Start it: `node --env-file=connector.env dinstar-connector.mjs`. Keep the window open.

The connector tries again by itself when the gateway, the network or Solvance is down. After a wrong password it waits two minutes, so that the gateway does not lock the login.

## What it reads

One request from the DINSTAR HTTP API v202011: `GET /api/get_port_info` with `type,number,reg,callstate,signal`. It does not read IMEI, IMSI or ICCID, and it changes no setting of the gateway.

A report older than 45 seconds counts as unknown. Solvance then shows "Unknown" instead of old numbers.

## Calls

1. Solvance checks the number (do-not-call list, calling hours, limits) and sends the order to the connector over a secure connection that the connector keeps open.
2. The connector calls through the gateway with SIP over UDP and G.711 sound.
3. When the customer picks up, the connector joins the sound to the AI agent. Vobiz is not used.

Settings in the gateway:

- **SIP trunk 31**: the address of the computer that runs the connector, port 5060. The connector prints this address when it starts.
- **IP->Tel routing**: source SIP trunk 31, destination port 21. The gateway alone decides which SIM port makes the call.

Not built: incoming calls, manual calls from the softphone, choosing the SIM port from Solvance, several calls at once, and recordings.

## Use another computer

Solvance itself opens on any computer or phone without extra setup. Only the computer that is connected to the gateway needs the connector, and only one computer may run it at a time.

1. Install Node.js 22 or newer on the new computer.
2. Copy the `connector` folder with `connector.env` on a USB stick. It holds the key and the gateway password, so delete the copy afterwards.
3. Connect the computer to the gateway's network.
4. Stop the connector on the old computer, then open `start-connector.cmd` on the new one. It shows the address of this computer.
5. Put that address into SIP trunk 31 of the gateway. This is not needed if the new computer gets the address of the old one.
