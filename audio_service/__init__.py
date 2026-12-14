"""Self-contained BriefReady audio capture & local Whisper transcription package."""

from .decoder import load_audio_float32
from .router import router

__all__ = ["load_audio_float32", "router"]
