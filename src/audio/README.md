# BriefReady Audio Add-On (`feat/audio-only`)

Self-contained microphone recording (`MediaRecorder`) + audio file upload (`.mp3`, `.wav`, `.m4a`, `.ogg`, `.webm`) + local `faster-whisper` transcription.

## Run Standalone Audio Backend

```bash
pip install -r audio_service/requirements.txt
uvicorn audio_service.app:app --reload --port 8001
```

- Transcription route: `POST http://127.0.0.1:8001/api/audio/transcribe`
- Standalone test UI: `http://127.0.0.1:8001/audio`
- Tests: `python -m unittest audio_service/test_audio_service.py -v`

## Optional React Integration

```tsx
import { AudioCaptureWidget } from "./audio/AudioCaptureWidget";

<AudioCaptureWidget
  endpoint="http://127.0.0.1:8001/api/audio/transcribe"
  onTranscriptReady={(text) => console.log("Transcribed:", text)}
/>
```

## Languages, routing and benchmarks

Supported (`GET /api/audio/languages`): English (`en`), Hinglish (`hinglish`), Hindi (`hi`), Marathi (`mr`),
Tamil (`ta`), Gujarati (`gu`), Spanish (`es`), French (`fr`), Chinese (`zh`) and auto-detect (`auto`).
Bengali, Telugu and Urdu were removed. If Whisper labels speech as one of them in auto mode, it is routed to the
closest retained language (Urdu speech is decoded as Hindi). Typed text in those scripts is returned unchanged
(`verification_method: "unsupported_language"`) and is never sent to a translator.

### English

English audio (`language=en`, or `auto` when Whisper detects English) is decoded once with `task="transcribe"`,
`language="en"`. It never goes through Google, MyMemory or an LLM, and the text is not rewritten: only leaked prompt
text, extra whitespace and exact repeated sentences (decoder loops) are removed. `transcript` and
`original_transcript` are identical (`verification_method: "direct_transcription"`), so the protected view shows
exactly what was said. In auto mode the English result is rejected, and the normal multilingual route runs instead,
when the decode is empty or looping, is full of Romanized Hindi/Marathi, or detection was contested (English below
0.5, or English plus a low-confidence decode while another supported language is close).

Why English was wrong before:
1. Post-processing corrupted numbers and abbreviations: the sentence splitter broke `1.2 lakh` into `1. 2 lakh`, and
   the grammar polisher turned `4 p.m. to` into `4 p. M. To`. Both are fixed for every language.
2. English went through the translation dispatcher's grammar "polish" rules, which can rewrite wording.
3. 1.15x tempo preprocessing lowered accuracy (see below).
4. In auto mode any non-English probability above 1.5% triggered Hindi/Marathi re-decodes of English audio, and the
   candidate scorer gives native Indic script a bonus. This risk was found by reading the code; it did not trigger on
   the synthetic clips and has not been measured on real Indian-accented English. Accepted English decodes no longer
   take part in that retry (Spanish/French can still challenge a low-confidence English decode).

### Settings

| Env var | Default | Effect |
| --- | --- | --- |
| `WHISPER_CPU_THREADS` | half the logical cores, min 4 | CTranslate2 threads (benchmarks used 4) |
| `BRIEFREADY_ENGLISH_BEAM` | 2 on `small`, 5 on `base`, 1 on medium/large/turbo | English beam size |
| `BRIEFREADY_SPEECH_TEMPO` | `0` | `1` re-enables pitch-preserving 1.15x tempo (not recommended) |
| `BRIEFREADY_MMS_ONNX` | `0` | `1` allows exporting MMS to INT8 ONNX (needs more than 9 GB of commit) |

Models load lazily on first use. Gujarati is the only language that uses the MMS CTC model, and only one MMS adapter
is ever resident.

### Benchmark (Windows, CPU only, 4 threads, Whisper `small` int8)

Measured on 2026-12-15 through the real `/api/audio/transcribe` endpoint (no mocks).

- **English**: 24 synthetic clips (6 client briefs x 2 Windows TTS voices, clean and with 12 dB noise) with exact
  reference text. There are no human English recordings yet, so these numbers are a floor, not a field measurement.
  Auto mode, same session: before WER 5.2%, numbers 44/48, names 39/56; after WER 3.5%, numbers 48/48, names 41/56;
  negations 32/32 in both. The final `language=en` run stalled and was stopped, so `en` mode is not re-measured.
  Beam 1 vs 2 on the same audio: 4.0% vs 3.5%. 1.15x tempo vs original speed (old code): 5.2% vs 4.8%.
- **Hindi/Hinglish**: 7 real recordings, scored against 48 key facts (numbers, negations, requests) written from the
  Hindi source text. These are not human-verified reference transcripts. Before (1.15x): 38/48; original speed:
  39/48 (identical output to the new code). Pre-trimming silence helped this route, so it stays on.
- **Latency** varies with machine load by up to 40%, so only same-session comparisons are meaningful. English warm
  median for ~20 s clips, same session: old auto 9.9 s, new auto 10.2 s (cold 17.5 s vs 18.8 s, including model
  load); Hindi/Hinglish 15-43 s per clip, dominated by several Whisper passes and translator HTTP calls.
- **Memory** (peak commit): Whisper `small` process ~2.8 GB. MMS Gujarati adapter alone 8.3 GB (cold 125 s, warm
  26 s for a 29 s clip). Whisper + MMS together was stopped at 9.3 GB by a watchdog, so plan for about 11 GB.
  Exporting MMS to ONNX went past 9.2 GB on its own, which is why it is now opt-in. Without MMS, Gujarati
  transcription dropped the deadline ("before next Monday") and inverted "if time is short", so MMS stays.

### Routing changes from real recordings (second pass)

- **Indian-accented English** is detected as Hindi by Whisper (0.986 on two real recordings), and the Hindi decode then
  loops. When auto mode sees that loop, it decodes English and returns it as direct transcription with no translator
  call. Real Hindi decodes did not loop on any of the five real Hindi clips, so Hindi does not take this branch.
- **Spanish, French, Chinese** are transcribed natively and the native text is translated (Google, then the existing
  fallbacks; Whisper `translate` only if every text translator fails, so untranslated text is never returned). The
  native transcript is kept as `original_transcript`. Previously Whisper `translate` produced the English directly and
  the "original" was English. Real clips: French facts 8/9 -> 9/9, Chinese 9/11 -> 11/11, Spanish 12/12 both; about
  +1.5 to 3 s per clip for the translator call.
- **Hindi**: when the Devanagari transcript is accepted, Whisper's own translation (beam 1, no 3-gram repeats) is the
  English, and the Devanagari stays the original. On 5 real Hindi/Hinglish clips Whisper's translation kept 32/33
  checked facts against 13/33 for Google on the Devanagari text, which small often mishears. When the Devanagari is
  rejected as garbled, the Whisper translate fallback now has the same repetition guard (it used to loop and be
  discarded). Tamil keeps native transcript + Google: there Whisper's translation flipped a negation.
- **Marathi** stays on Whisper `translate`: native Marathi decodes on small are symbol loops.
- A duplicate Whisper translate pass after a failed native decode was removed.

Representative real clips (at most 2 per language), auto mode, same session, old -> new:

| Language | Clips | Mean time | Accuracy |
| --- | --- | --- | --- |
| English (user recordings) | 2 | 9.7 s -> 9.9 s | WER 13.1% -> 13.1% (identical text) |
| English, Indian accent | 1 | 19.1 s -> 20.9 s | 8/8 facts both; now labelled `en`, 0 translator calls |
| Hinglish | 1 | 19.3 s -> 23.0 s | 7/7 both |
| Hindi | 2 | 25.8 s -> 17.7 s | 8/13 -> 12/13 facts (see limitation) |
| Marathi | 2 | 10.8 s -> 11.0 s | 12/12 both |
| Tamil | 1 | 20.6 s -> 17.4 s | 4/6 both (unchanged path) |
| French | 1 | 8.3 s -> 11.4 s | 8/9 -> 9/9 |
| Spanish | 2 | 10.1 s -> 12.5 s | 12/12 both |
| Chinese | 1 | 13.6 s -> 15.3 s | 9/11 -> 11/11 |

Fact lists for non-English clips were written by the developer from the transcripts, not by a human transcriber.
Unchanged paths (Hinglish, Marathi, Tamil, English) vary by +-3 s between runs, which is load noise.
Fixed in the third pass: that `hindi.mp3` reversal (see below).

### Third pass: negation fix, flags, translator latency

- **Rejected Hindi transcripts** (garbled or looping) get one English decode. If the Hindi decode looped, that decode
  is Indian-accented English and is returned as direct transcription. Otherwise it is used as the English for the
  Hindi, the Devanagari stays the original, and `quality_flags` says `source_transcript_unreliable`. Romanized Hindi
  output falls back to Whisper `translate`. On `hindi.mp3` this turned "I need something very expensive" into "If the
  budget is a little tight, then don't tell me that it will be expensive".
- **`quality_flags`** (new response field, empty when nothing is wrong): `negation_missing_in_translation` when the
  source has a negation and the English has none, `number_missing_in_translation` when a source number is missing
  (thousand separators ignored), `source_transcript_unreliable` as above. The frontend ignores it for now.
- **Translator latency**: deep_translator's Google client returned HTTP 429 after 1.2-1.7 s on every real clip; the
  same Google engine answers through the `gtx` endpoint in 0.2-0.5 s. `gtx` is now tried first.
- **Not done**: catching Indian-accented English before the Hindi decode. Real Hindi decodes ran at 5.8-18.6 tokens/s
  and the English loops at 13.6-14.1, so a token cap would cut genuine Hindi.

Old (second pass) vs new on 19 real recordings, auto mode, same session, Whisper load 3.1 s in both:

| Language | Clips | Mean time | Accuracy | Translator calls |
| --- | --- | --- | --- | --- |
| English | 3 | 9.3 -> 8.6 s | WER 10.6% both, names+numbers 22/26 both | 0 |
| English, Indian accent | 2 | 18.4 -> 18.4 s | 14/15 facts both | 0 |
| Hinglish | 1 | 21.6 -> 19.4 s | 7/7 both | 6 -> 4 |
| Hindi | 4 | 21.3 -> 21.2 s | 25/26 both; budget negation reversed -> correct | 0 |
| Marathi | 3 | 11.3 -> 11.4 s | 12/16 both (`marathi.mp3` still fails) | 0 |
| Tamil | 2 | 17.9 -> 16.2 s | 10/12 both | 4 -> 2 |
| French | 1 | 10.3 -> 9.8 s | 9/9 both | 2 -> 1 |
| Spanish | 2 | 12.2 -> 10.3 s | 12/12 both | 4 -> 2 |
| Chinese | 1 | 15.7 -> 14.3 s | 11/11 both | 2 -> 1 |

All 18 warm clips: median 15.1 -> 14.6 s, p95 23.3 -> 21.9 s. Peak commit 2.8 GB in both. English references are the
user's own scripts for 3 real recordings; all other references are developer-written fact lists (not human
transcripts). French and Chinese have one real recording each, so their results are indicative only. Gujarati was
not re-run (MMS path unchanged apart from the translator order; Whisper + MMS needs about 11 GB on a 16 GB machine).
