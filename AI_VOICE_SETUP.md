# AI voice setup

## Status

AI voice calls do not work yet and are disabled. The USB IVR has no audio interface, so nothing can hear the caller or speak to them. A laptop microphone next to a speaker is not an accepted substitute.

What exists: AI agent setup in Telephony Settings, then AI Voice Agents. It saves the language, voice, greeting, instructions, knowledge base, rules, outcomes and time limit. Agents stay drafts, and the server refuses to publish them.

What is not built: speech recognition, the conversation engine, live speech output, campaigns, the live AI dashboard and the Windows connector. Without call audio, none of them could be tested on a real call.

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

One of these is needed:

- Documentation from Vasudha Marketing showing how to get call audio in and out of the current device.
- A 4G modem or GSM gateway that documents **both** voice call control and two-way call audio, through USB audio, PCM over serial, or SIP. Confirm before buying that voice calls work on the Vi network in India (VoLTE), that the audio interface is enabled on that exact model, and that a command manual is supplied.

One SIM carries one call at a time.

## Before any automated calling

Get consent, respect opt-outs and check the current telecom and debt collection rules. Start with single calls to your own numbers.
