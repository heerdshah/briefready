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
