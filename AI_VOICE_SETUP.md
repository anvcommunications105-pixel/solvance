# AI voice setup

## Status

| Part | Status |
|---|---|
| Talking to an AI agent in the browser, through Sarvam | Works on a local server with real Sarvam, 31 December 2026. A full Marathi conversation with an interruption was tested in the browser with synthetic customer speech, and one turn each in Hindi and English on the server. Not yet tested with a real microphone or on the live site |
| AI phone calls through Vobiz | Built. Tested with a simulated phone line and real Sarvam. A real call on 1 January 2027 worked in both directions |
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
| Reply | `openai/gpt-oss-120b` from Groq if `GROQ_API_KEY` is set, otherwise `sarvam-105b-conversations` |
| Text to speech | `bulbul:v3` |

Each conversation uses Sarvam credit. `python sarvam_hello.py` makes one small call to check the key.

## Calling with an agent

1. In the softphone, select **Vobiz**. AI calls are refused while USB IVR is selected.
2. In the menu, open **AI Voice Agent**. In the dialer, choose the agent, enter the number and confirm that the person agreed to an automated call.
3. Follow the call live. **End call** hangs up.

Admins and managers can also call from any page: open the softphone and choose the **AI Agent** tab. Minimising the softphone does not end the call.

The server needs `PUBLIC_BASE_URL` with the https address of the site, the Vobiz settings and `SARVAM_API_KEY`.

- The agent always says first that it is an automated assistant, and confirms who it is speaking to before naming the reason for the call.
- One AI call runs at a time. The do-not-call list, calling hours and wallet limits apply. Numbers on the test allow-list may be called at any hour.
- A customer who opts out is added to the do-not-call list.
- The call is not recorded. Its text and summary are saved for admins of the agency. The call audio, the customer's name and the text go to Sarvam.
- The agent cannot transfer a call to a person yet.

If a call is answered but stays silent and ends after about 10 seconds, ask Vobiz if audio streaming is enabled for the account.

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
