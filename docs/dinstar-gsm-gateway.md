# DINSTAR GSM gateway

Status: monitoring only. Calls through the gateway are not built yet.

Solvance runs on the internet and cannot reach an address such as `192.168.11.1`. A small program, the connector, runs on a computer in the same network as the gateway. It reads the gateway and reports to Solvance every 10 seconds.

## Set up

1. In Solvance, open **Telephony Settings**, **GSM Gateway**, and add the gateway. Press **Create connector key** and copy the key. It is shown once.
2. In the gateway's own web page, set a user name and password for the HTTP API.
3. In the `connector` folder, copy `connector.env.example` to `connector.env` and fill in the key, the user name and the password. Git ignores this file. Never send it to anyone.
4. Start it: `node --env-file=connector.env dinstar-connector.mjs`. Keep the window open.

The connector tries again by itself when the gateway, the network or Solvance is down. After a wrong password it waits two minutes, so that the gateway does not lock the login.

## What it reads

One request from the DINSTAR HTTP API v202011: `GET /api/get_port_info` with `type,number,reg,callstate,signal`. It does not read IMEI, IMSI or ICCID, and it changes nothing on the gateway.

A report older than 45 seconds counts as unknown. Solvance then shows "Unknown" instead of old numbers.

## Before calls can work

- The SIP trunk of the gateway must hold the address of the computer that runs the connector.
- The gateway's `IP->Tel` and `Tel->IP` routes must point to the right SIM ports.
- The call audio must be connected to the AI agent and tested with one approved real call.
