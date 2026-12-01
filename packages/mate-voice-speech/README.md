# @repo/mate-voice-speech

ElevenLabs speech for mate's voice calls, with no transport attached. Scribe
v2 realtime hears PCM s16le mono at 48 kHz, and multi-stream text-to-speech
speaks PCM s16le mono at 24 kHz. `apps/mate-voice` wraps it for Discord, with
Opus in and the 48 kHz stereo player out. `apps/mate` uses it for browser
calls on its web port. `src/index.ts` exports the sessions, the URL builders,
the message schemas and the clause splitter.
