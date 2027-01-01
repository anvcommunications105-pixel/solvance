# AI voice setup

## Status

| Part | Status |
|---|---|
| Talking to an AI agent in the browser, through Sarvam | Works on a local server with real Sarvam, 31 December 2026. A full Marathi conversation with an interruption was tested in the browser with synthetic customer speech, and one turn each in Hindi and English on the server. Not yet tested with a real microphone or on the live site |
| AI phone calls through Vobiz | Built. Tested with a simulated phone line and real Sarvam. A real call on 1 January 2027 worked in both directions |
| AI phone calls through Dograh | Built, switched off. Tested only with a mocked Dograh server. No real Dograh call has been made |
| AI answering or making calls on the SIM device | Blocked. The device gives the computer no call audio |

The server refuses to publish agents for the SIM device. A laptop microphone next to a speaker is not an accepted substitute.

## Talking to an agent

1. Create a key in the [Sarvam dashboard](https://indus.sarvam.ai/key-management). Never put it in chat, code or Git.
2. On this computer, add it after `SARVAM_API_KEY=` in `.env` and restart the server. For the live site, add `SARVAM_API_KEY` in Render under Environment.
3. In Solvance, open **AI Voice Agent** in the menu, under Smart Suite. Choose **Talk** on an agent, then **Start talking**.

**Preview** in the agent form plays the chosen voice. **Check AI engine** makes one real request to each Sarvam part and shows which ones work. **Test microphone** records and plays back 4 seconds. It tests the computer, not phone call audio.

You can choose which audio input the agent hears from and which output it speaks to. Talking while the agent speaks interrupts it. The conversation is not saved.

| Step | Sarvam model |
|---|---|
| Speech to text | `saaras:v4` |
| Reply | `sarvam-105b-conversations` |
| Text to speech | `bulbul:v4-flash` |

Each conversation uses Sarvam credit. `python sarvam_hello.py` makes one small call to check the key.

## Calling with an agent

1. In the softphone, select **Vobiz**. AI calls are refused while USB IVR is selected.
2. In the menu, open **AI Voice Agent**. In the dialer, choose the agent, enter the number and confirm that the person agreed to an automated call.
3. Follow the call live. **End call** hangs up.

The server needs `PUBLIC_BASE_URL` with the https address of the site, the Vobiz settings and `SARVAM_API_KEY`.

- The agent always says first that it is an automated assistant, and confirms who it is speaking to before naming the reason for the call.
- One AI call runs at a time. The do-not-call list, calling hours and wallet limits apply. Numbers on the test allow-list may be called at any hour.
- A customer who opts out is added to the do-not-call list.
- The call is not recorded. Its text and summary are saved for admins of the agency. The call audio, the customer's name and the text go to Sarvam.
- The agent cannot transfer a call to a person yet.

If a call is answered but stays silent and ends after about 10 seconds, ask Vobiz if audio streaming is enabled for the account.

## Dograh as the calling engine

Each agent uses either the built-in engine or Dograh. Built-in is the default. Dograh is off until `DOGRAH_ENABLED=true`. The requests were checked against Dograh 1.56.0.

### 1. Dograh server

1. Use [Dograh's remote server setup](https://docs.dograh.com/deployment/docker) on its own server, not on Render. On a public IP it creates a free `https://….sslip.io` address. On a server with 2 cores, enter `1` for the number of FastAPI workers (`FASTAPI_WORKERS=1`).
2. Use new passwords and keys. Do not copy the database or `.env` of a test copy.
3. In Dograh, add the Sarvam, Groq and Vobiz keys.
4. Create a **separate** Vobiz application and number for Dograh. Dograh changes the answer URL of a number that it receives calls on, so a Solvance number would stop receiving calls in Solvance. Attach no number to an inbound agent.

### 2. Dograh agent

1. In the prompt, refer to `{{customer_name}}` and `{{agency_name}}`. Solvance sends these, the greeting and its own call ID. It sends no debt details.
2. Keep the greeting free: Solvance sends one for every call, and it always says that the call is automated. A speech-to-speech ("realtime") model does not speak text greetings, so use separate speech-to-text, language and voice models.
3. Add an **HTTP API** tool named `check_identity` to the agent:
   - `POST https://<solvance address>/api/webhooks/dograh/identity`, with the bearer token from step 4
   - Parameter for the AI: `account_last4`, text, "the last 4 digits of the loan account that the customer said, as digits"
   - Preset parameters: `solvance_call_id` = `{{initial_context.solvance_call_id}}` and `workflow_run_id` = `{{initial_context.workflow_run_id}}`
   - The answer is `{"verified": true, "overdue_amount_inr": 7500}` or `{"verified": false, "tries_left": 2}`. There are 3 tries for each call. A phone number without an account in Solvance can never be verified.
4. Put these rules in the prompt:
   - Say that you are an automated assistant.
   - Do not mention a loan, debt or amount before `check_identity` answers `verified: true`. A "yes, it is me" is not enough.
   - Never say that a payment is recorded or confirmed. Say only that the information will be checked.
5. In the agent settings, turn on call disposition extraction. Use `do_not_call` for people who opt out and `paid` for people who say they have paid. Add the other outcomes of the Solvance agent with the same names, such as `PTP`.
6. To get a summary, extract a variable named `summary`.
7. Set the same maximum call length as in Solvance. A longer one could let a second call start while the first is still running.
8. Add a **Webhook** node: `POST https://<solvance address>/api/webhooks/dograh`, with a **Bearer token** credential that holds the value of `DOGRAH_WEBHOOK_SECRET`, and this payload:

```json
{
  "solvance_call_id": "{{initial_context.solvance_call_id}}",
  "workflow_run_id": "{{workflow_run_id}}",
  "call_status": "{{gathered_context.call_status}}",
  "call_disposition": "{{gathered_context.call_disposition}}",
  "duration_seconds": "{{cost_info.call_duration_seconds}}",
  "summary": "{{gathered_context.summary}}",
  "transcript_url": "{{transcript_url}}"
}
```

9. **Publish** the agent. Solvance always uses the published version, never the draft.

### 3. Solvance settings

Add these in Render under Environment. They stay on the server.

| Name | Value |
|---|---|
| `DOGRAH_ENABLED` | `false` until you are ready to test |
| `DOGRAH_BASE_URL` | The https address of the Dograh server |
| `DOGRAH_API_KEY` | An API key made in Dograh |
| `DOGRAH_TELEPHONY_CONFIG_ID` | The number of the Vobiz setup in Dograh |
| `DOGRAH_WEBHOOK_SECRET` | At least 32 random characters. In PowerShell: `[guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')` |

Then open **AI Voice Agent**, edit one test agent, choose **Dograh** as the calling engine and enter the workflow UUID.

### What to know

- Dograh calls pass the same checks as built-in calls: consent, do-not-call list, calling hours, number routing, wallet limit and one AI call at a time. The number check uses the Solvance number of the user. The customer sees the number set up in Dograh, which Solvance cannot check.
- Solvance never repeats a start request. If Dograh does not confirm a start, the phone may be ringing, so the next call stays blocked until the result arrives.
- If no result arrives within the maximum call minutes plus 10 minutes, the call is marked as unknown and the next one can start. A late result is still saved.
- There is no live text and no **End call** for Dograh calls, because Dograh 1.56.0 has no public API for them.
- When a customer says they have paid, Solvance creates a follow-up for a person. It never changes a payment. A number without an account in Solvance gets no follow-up.
- Dograh calls appear in the AI call history, not in Call Logs or the cost reports.
- The transcript is read only from `DOGRAH_BASE_URL`. If Dograh stores files on another address, such as S3, calls have no transcript.
- Dograh makes its own recordings and transcripts. Set how long it keeps them in Dograh.

### Rollback

1. Set `DOGRAH_ENABLED=false` in Render. No new Dograh call can start. Results of running calls are still accepted while the secret is set.
2. Set the agents back to **Built-in**.
3. To remove the code as well, revert the merge commit of `feature/dograh-engine`. The older version ignores the extra saved fields, so no data needs to be restored.

## The test computer

| Resource | Found |
|---|---|
| Processor | Intel Core i5-1135G7 |
| Memory | 7.8 GB |
| Graphics | NVIDIA MX450, 2 GB, plus Intel Iris Xe |
| Python | 3.15.3, with `openai-whisper` and `torch` |
| Ollama, FFmpeg, Docker | Not installed |

This is a small machine for running speech recognition, a language model and speech output together. No speed or language quality was measured, so no engine has been chosen.

## Candidates to evaluate once audio works

| Part | Candidates |
|---|---|
| Speech recognition | Faster Whisper, whisper.cpp, Vosk |
| Conversation | A small model in Ollama, or a cloud service you approve |
| Speech output | IndicF5 or another Indic voice engine |

For each one, check the licence, Marathi, Hindi and English quality on real phone audio, and the delay on this computer.

## Hardware that would unblock this

The current device has two phone sockets, TEL1 and TEL2 (RJ11). They have not been tested. Plug in an ordinary landline phone and check for a dial tone, outgoing calls, ringing and sound both ways. If that works, an FXO gateway could carry call audio between the socket and the AI. Never connect these sockets to a computer's microphone, headphone or network port: phone lines can carry high voltage.

One of these is needed:

- Documentation from Vasudha Marketing showing how to get call audio in and out of the current device.
- A 4G modem or GSM gateway that documents **both** voice call control and two-way call audio, through USB audio, PCM over serial, or SIP. Confirm before buying that voice calls work on the Vi network in India (VoLTE), that the audio interface is enabled on that exact model, and that a command manual is supplied.

One SIM carries one call at a time.

## Before any automated calling

Get consent, respect opt-outs and check the current telecom and debt collection rules. Start with single calls to your own numbers.
