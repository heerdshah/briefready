"""Dedicated FastAPI router for self-contained audio transcription."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, TimeoutError as FuturesTimeoutError
import os
from pathlib import Path
import re
import tempfile
import traceback

try:
    from deep_translator import GoogleTranslator  # type: ignore
except ImportError:  # pragma: no cover
    GoogleTranslator = None  # type: ignore

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import JSONResponse

from .decoder import load_audio_float32


ALLOWED_AUDIO_EXTS = {".mp3", ".wav", ".m4a", ".ogg", ".webm"}
WHISPER_MODEL_SIZE = os.getenv("WHISPER_MODEL", "base")
TRANSLATE_INITIAL_PROMPT = (
    "Client project brief in clear English: website design, Instagram creative posts, "
    "logo, mobile app, budget, charges, and delivery timeline."
)
NON_LATIN_INDIC_URDU_RE = re.compile(r"[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF\u0900-\u097F]")
HINGLISH_LEFTOVER_RE = re.compile(
    r"\b(karwani|karwana|banwana|banana|chahiye|chahie|lagega|lagenge|hoonge|honge|"
    r"karoonga|karunga|sakte|sakta|mujhe|humko|humein|chargis|kitna|kitne|kya|kaise|"
    r"jaldi|baad|dekh|lenge|kal|subah|shaam|hai|hain|liye)\b",
    re.IGNORECASE,
)
_ROMAN_TO_DEVANAGARI = {
    "karwani": "करवानी",
    "karwana": "करवाना",
    "banwana": "बनवाना",
    "banana": "बनाना",
    "chahiye": "चाहिए",
    "chahie": "चाहिए",
    "lagega": "लगेगा",
    "lagenge": "लगेंगे",
    "hoonge": "होंगे",
    "honge": "होंगे",
    "karoonga": "करूँगा",
    "karunga": "करूँगा",
    "sakte": "सकते",
    "sakta": "सकता",
    "mujhe": "मुझे",
    "humko": "हमको",
    "humein": "हमें",
    "chargis": "charges",
    "kitna": "कितना",
    "kitne": "कितने",
    "kya": "क्या",
    "kaise": "कैसे",
    "jaldi": "जल्दी",
    "baad": "बाद",
    "dekh": "देख",
    "lenge": "लेंगे",
    "kal": "कल",
    "subah": "सुबह",
    "shaam": "शाम",
    "hai": "है",
    "hain": "हैं",
    "liye": "लिए",
    "ke": "के",
    "ki": "की",
    "ka": "का",
    "aur": "और",
    "mein": "में",
    "ek": "एक",
}

_whisper_model = None

router = APIRouter(prefix="/api/audio", tags=["audio"])


def get_whisper_model():
    """Lazy-load and cache faster-whisper WhisperModel (CPU / int8)."""
    global _whisper_model
    if _whisper_model is not None:
        return _whisper_model

    try:
        from faster_whisper import WhisperModel  # type: ignore
    except ImportError as exc:  # pragma: no cover
        raise HTTPException(
            status_code=503,
            detail="faster-whisper is not installed. Run: pip install faster-whisper",
        ) from exc

    _whisper_model = WhisperModel(WHISPER_MODEL_SIZE, device="cpu", compute_type="int8")
    return _whisper_model


@router.get("/health")
async def audio_health() -> dict:
    """Health check for the standalone audio transcription service."""
    try:
        import faster_whisper  # noqa: F401

        has_whisper = True
    except ImportError:
        has_whisper = False

    return {
        "status": "ok",
        "service": "briefready-audio",
        "faster_whisper_installed": has_whisper,
        "whisper_model": WHISPER_MODEL_SIZE,
    }


def _cleanup_transcript_to_english(text: str) -> str:
    """Translate remaining Urdu/Devanagari script or leftover Hinglish markers to clean English."""
    if not text:
        return text

    has_non_latin = bool(NON_LATIN_INDIC_URDU_RE.search(text))
    has_hinglish = bool(HINGLISH_LEFTOVER_RE.search(text))
    if not has_non_latin and not has_hinglish:
        return text

    if GoogleTranslator is None:
        return text

    prepared = text
    if has_hinglish and not has_non_latin:
        prepared = re.sub(
            r"\b[a-zA-Z]+\b",
            lambda m: _ROMAN_TO_DEVANAGARI.get(m.group(0).lower(), m.group(0)),
            prepared,
        )

    try:
        translator = GoogleTranslator(source="auto", target="en")
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(translator.translate, prepared)
            translated = future.result(timeout=10.0)
        if translated and isinstance(translated, str) and translated.strip():
            return translated.strip()
    except (FuturesTimeoutError, Exception):
        pass
    return text


@router.post("/transcribe")
async def transcribe_audio(
    file: UploadFile = File(...),
    language: str = Form("auto"),
):
    """Transcribe or translate an uploaded/recorded audio file locally using faster-whisper."""
    filename = file.filename or "recording.webm"
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_AUDIO_EXTS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported audio format '{ext}'. Allowed: {', '.join(sorted(ALLOWED_AUDIO_EXTS))}",
        )

    audio_bytes = await file.read()
    if not audio_bytes:
        raise HTTPException(status_code=400, detail="Uploaded audio file is empty")

    lang_norm = (language or "auto").strip().lower()
    if lang_norm == "en":
        whisper_task = "transcribe"
        whisper_lang = "en"
    elif lang_norm == "hi":
        whisper_task = "translate"
        whisper_lang = "hi"
    else:
        # Auto / Hinglish: let Whisper translate spoken Hindi/Hinglish directly to English
        whisper_task = "translate"
        whisper_lang = None

    tmp_path: str | None = None
    try:
        model = get_whisper_model()
        with tempfile.NamedTemporaryFile(delete=False, suffix=ext) as tmp:
            tmp.write(audio_bytes)
            tmp_path = tmp.name

        audio_array = load_audio_float32(tmp_path)
        segments, info = model.transcribe(
            audio_array,
            task=whisper_task,
            language=whisper_lang,
            vad_filter=True,
            initial_prompt=TRANSLATE_INITIAL_PROMPT,
        )
        raw_transcript = " ".join(
            seg.text.strip() for seg in segments if seg.text and seg.text.strip()
        ).strip()
        final_transcript = _cleanup_transcript_to_english(raw_transcript)
        detected_language = getattr(info, "language", "unknown") or "unknown"
        return {
            "transcript": final_transcript,
            "detected_language": detected_language,
        }
    except HTTPException:
        raise
    except Exception as exc:
        traceback.print_exc()
        return JSONResponse(
            status_code=500,
            content={"detail": f"Transcription error: {str(exc)}"},
        )
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
