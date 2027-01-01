# Deployment guide

Production is a Docker web service on Render at https://solvance1.onrender.com. It deploys from the `main` branch.

## This release

- **Settings:** no new environment variables are required. Existing ones, including the Vobiz credentials, are unchanged.
- **Data:** saved data gets two optional sections, `usbIvr` and `aiAgents`. Older data loads without them. There is no SQL migration.
- **Default:** every user stays on Vobiz until they choose USB IVR, and only users with an assigned device can choose it.
- **Simulation:** off in production. `USB_IVR_SIMULATION=true` turns it on for admins. Leave it unset.
- **Browser:** USB needs Chrome or Edge on a desktop computer, over HTTPS. Render never talks to the COM port; the agent's browser does.

## Before merging to `main`

1. `npx tsc -b`, `npx eslint src server shared`, `npx vitest run`
2. `docker build -t solvance .`

Run the tests on a computer that is not busy. Some older tests have a 5-second limit and fail under heavy load.

## After deploying

1. In Render, check that the live commit is the one you merged.
2. Open `/api/health` and check `status: ok` and `dbConnected: true`. Storage, database host and row counts are in `/api/health/details`, for a signed-in Super Admin only.
3. Sign in, open the softphone and check that Vobiz still registers.
4. Open Telephony Settings, then USB IVR Diagnostics.

## Rollback

In Render, open the service, then Events, and choose Rollback on the previous deploy (`feeda5e`). Then revert the merge so the next deploy does not bring it back:

```
git revert -m 1 <merge commit>
git push origin main
```

The older version ignores the two new data sections. It drops them the next time it saves, so registered USB devices and AI agent drafts would have to be entered again. Customer and call data is not affected.
