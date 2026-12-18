"""Dedicated FastAPI router for shared audio transcription and text translation."""

from __future__ import annotations

from dataclasses import dataclass
import gc
import logging
import os
from pathlib import Path
import re
import subprocess
import tempfile
import threading
import traceback

import numpy as np
from typing import Literal
from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from .decoder import find_ffmpeg_binary, load_audio_float32
from .translator import (
    _try_google_gtx_translate,
    ROMAN_HINGLISH_RE,
    ROMAN_MARATHI_RE,
    SUPPORTED_LANGUAGES,
    _EN_NEGATION_RE,
    _SOURCE_NEGATION_RE,
    _extract_bare_numbers,
    _needs_further_translation,
    _polish_english_grammar,
    clean_english_transcript,
    english_transcript_has_foreign_cues,
    clean_whisper_translation,
    detect_script,
    needs_translation_cross_check,
    reconcile_hindi_audio_translation,
    resolve_language_spec,
    sanitize_text_output,
    translate_to_clean_english,
)


ALLOWED_AUDIO_EXTS = {".mp3", ".mpeg", ".mpga", ".wav", ".m4a", ".ogg", ".webm"}
WHISPER_MODEL_SIZE = os.getenv("WHISPER_MODEL", "small")
# Neutral domain vocabulary hint used on small+ models; stripped automatically if echoed.
TRANSLATE_INITIAL_PROMPT: str | None = None
BRIEF_DOMAIN_INITIAL_PROMPT = (
    "colours, colors, layout, logo, posters, Instagram, website, budget, preview, wording, vibe"
)

logger = logging.getLogger("uvicorn.error")
_whisper_model = None
_whisper_model_size_loaded: str | None = None
_small_rescue_model = None
_model_load_lock = threading.Lock()
_mms_cache: dict[str, tuple[object, object]] = {}
_mms_load_failures: dict[str, str] = {}
_mms_cache_lock = threading.Lock()
_mms_inference_lock = threading.Lock()
_onnx_sessions: dict[str, object] = {}
_onnx_cache_lock = threading.Lock()
_ONNX_CACHE_DIR = Path(os.getenv("LOCALAPPDATA", str(Path.home()))) / "BriefReady" / ".onnx_cache"
# Exporting the 1B-parameter MMS model to ONNX committed more than 9 GB on a 16 GB Windows machine (measured),
# so the export is opt-in. A previously exported INT8 file is still used when present.
_MMS_ONNX_EXPORT_ENABLED = os.getenv("BRIEFREADY_MMS_ONNX", "0") == "1"
# Only Gujarati still needs the MMS CTC adapter; at most one adapter is ever resident.
_MMS_LANGUAGES = {"gu": "guj"}
_HINDI_NATIVE_GARBLE_RE = re.compile(r"बहर|पसन|चोटे\s+मोते|देजाए|जाएए|अज्जस")


@dataclass(frozen=True)
class _MmsRuntime:
    backend: str
    runner: object
    fallback_runner: object | None = None


def _detect_whisper_runtime() -> tuple[str, str, int]:
    """Auto-detect CUDA (float16) vs CPU (int8) and physical-core cpu_threads cleanly."""
    default_threads = max(4, (os.cpu_count() or 8) // 2)
    try:
        env_threads = int(os.getenv("WHISPER_CPU_THREADS", "0") or 0)
    except ValueError:
        env_threads = 0
    cpu_threads = env_threads if env_threads > 0 else default_threads
    env_device = (os.getenv("WHISPER_DEVICE", "") or "").strip().lower()
    if env_device == "cpu":
        return "cpu", "int8", cpu_threads
    has_cuda = False
    try:
        import ctranslate2  # type: ignore

        get_cuda_count = getattr(ctranslate2, "get_cuda_device_count", None)
        if callable(get_cuda_count) and get_cuda_count() > 0:
            has_cuda = True
    except Exception:
        has_cuda = False
    if env_device == "cuda" or has_cuda:
        return "cuda", "float16", cpu_threads
    return "cpu", "int8", cpu_threads


def _get_regional_small_model(primary_model=None):
    """Lazy-load and cache Whisper 'small' fallback ONLY when primary model tier is 'base'."""
    global _small_rescue_model
    if os.getenv("BRIEFREADY_REGIONAL_SMALL_FALLBACK", "1") == "0":
        return None
    if get_whisper_model_profile()["tier"] != "base":
        return None
    if primary_model is not None and primary_model is not _whisper_model:
        return None
    with _model_load_lock:
        if _small_rescue_model is not None:
            return _small_rescue_model
        try:
            from faster_whisper import WhisperModel
        except ImportError:
            return None
        device, compute_type, cpu_threads = _detect_whisper_runtime()
        logger.info(
            "[briefready-audio] Loading cached Whisper small regional fallback model (%s/%s)",
            device,
            compute_type,
        )
        _small_rescue_model = WhisperModel("small", device=device, compute_type=compute_type, cpu_threads=cpu_threads)
        return _small_rescue_model

router = APIRouter(prefix="/api/audio", tags=["audio"])


class TranslateRequest(BaseModel):
    text: str = Field(..., min_length=1)
    source_language: str = Field(default="auto")
    input_mode: Literal["typed", "audio"] = Field(default="typed")


def get_configured_whisper_model_name() -> str:
    return os.getenv("WHISPER_MODEL", WHISPER_MODEL_SIZE).strip() or "small"


SUPPORTED_WHISPER_MODELS: tuple[str, ...] = (
    "tiny",
    "base",
    "small",
    "medium",
    "large-v2",
    "large-v3",
    "large-v3-turbo",
    "turbo",
)


def get_whisper_model_profile(model_name: str | None = None) -> dict:
    """Return safe CPU decoding & capped retry parameters per Whisper model size."""
    name = (model_name or get_configured_whisper_model_name()).strip().lower()
    is_heavy = any(tok in name for tok in ("medium", "large", "turbo"))
    is_turbo = "turbo" in name
    is_small = "small" in name
    if is_heavy:
        return {
            "tier": "large" if ("large" in name or is_turbo) else "medium",
            "transcribe_beam_size": 1,
            "translate_beam_size": 1,
            "english_beam_size": 1,
            "max_retry_candidates": 0,
            "loop_break_vads": (False,),
            "supports_translate": not is_turbo,
        }
    if is_small:
        return {
            "tier": "small",
            "transcribe_beam_size": 1,
            "translate_beam_size": 1,
            "english_beam_size": 2,
            "max_retry_candidates": 1,
            "loop_break_vads": (False,),
            "supports_translate": True,
        }
    return {
        "tier": "base",
        "transcribe_beam_size": 5,
        "translate_beam_size": 4,
        "english_beam_size": 5,
        "max_retry_candidates": 2,
        "loop_break_vads": (False, True),
        "supports_translate": True,
    }


def get_whisper_model():
    """Lazy-load and cache faster-whisper WhisperModel (CUDA float16 or CPU int8), respecting WHISPER_MODEL env."""
    global _whisper_model, _whisper_model_size_loaded, _small_rescue_model
    model_size = get_configured_whisper_model_name()
    with _model_load_lock:
        if _whisper_model is not None and _whisper_model_size_loaded == model_size:
            return _whisper_model

        try:
            from faster_whisper import WhisperModel  # type: ignore
        except ImportError as exc:  # pragma: no cover
            raise HTTPException(
                status_code=503,
                detail="faster-whisper is not installed. Run: pip install faster-whisper",
            ) from exc

        if get_whisper_model_profile(model_size)["tier"] != "base":
            _small_rescue_model = None

        device, compute_type, cpu_threads = _detect_whisper_runtime()
        logger.info(
            "[briefready-audio] Loading faster-whisper model '%s' (device=%s, compute_type=%s, cpu_threads=%d)",
            model_size,
            device,
            compute_type,
            cpu_threads,
        )
        try:
            _whisper_model = WhisperModel(
                model_size,
                device=device,
                compute_type=compute_type,
                cpu_threads=cpu_threads,
            )
        except TypeError:
            _whisper_model = WhisperModel(model_size, device=device, compute_type=compute_type)
        except Exception as cuda_exc:
            if device == "cuda":
                logger.warning(
                    "[briefready-audio] CUDA Whisper load failed (%s); falling back to cpu/int8",
                    cuda_exc,
                )
                try:
                    _whisper_model = WhisperModel(model_size, device="cpu", compute_type="int8", cpu_threads=cpu_threads)
                except TypeError:
                    _whisper_model = WhisperModel(model_size, device="cpu", compute_type="int8")
            else:
                raise
        _whisper_model_size_loaded = model_size
        return _whisper_model


def prewarm_whisper_model() -> None:
    """Warm up WhisperModel in background on startup so first audio upload has no cold-load delay."""
    try:
        get_whisper_model()
    except Exception:
        pass


def prewarm_mms_runtime() -> None:
    """Warm only the cached MMS runtime without blocking application startup."""
    try:
        _load_mms_components("guj")
    except Exception as exc:
        logger.info("[briefready-audio] MMS startup prewarm deferred: %s", exc)


def _build_mms_onnx_artifact(model, target_lang: str):
    """Export and dynamically quantize an MMS adapter to its cached ONNX file."""
    from onnxruntime.quantization import QuantType, quantize_dynamic
    import torch

    revision = str(getattr(model.config, "_commit_hash", "local") or "local")[:12]
    _ONNX_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    quantized_path = _ONNX_CACHE_DIR / f"mms-1b-all-{target_lang}-{revision}-int8.onnx"
    temp_model_path = quantized_path.with_suffix(".tmp.onnx")
    try:
        if not quantized_path.exists():
            class _LogitsModel(torch.nn.Module):
                def __init__(self, base_model):
                    super().__init__()
                    self.base_model = base_model

                def forward(self, input_values):
                    return self.base_model(input_values).logits

            export_model = _LogitsModel(model).eval()
            sample = torch.zeros((1, 16000), dtype=torch.float32)
            with torch.inference_mode():
                torch.onnx.export(
                    export_model,
                    (sample,),
                    str(temp_model_path),
                    input_names=["input_values"],
                    output_names=["logits"],
                    dynamic_axes={
                        "input_values": {0: "batch", 1: "samples"},
                        "logits": {0: "batch", 1: "frames"},
                    },
                    opset_version=17,
                    do_constant_folding=True,
                    dynamo=False,
                )
            quantize_dynamic(
                str(temp_model_path),
                str(temp_model_path),
                weight_type=QuantType.QInt8,
            )
            os.replace(temp_model_path, quantized_path)
        return quantized_path
    except Exception:
        temp_model_path.unlink(missing_ok=True)
        raise


def _load_mms_onnx_session(model_path: Path, target_lang: str, cpu_threads: int):
    """Open and smoke-test the cached ONNX graph on CPU."""
    import onnxruntime as ort

    cached = _onnx_sessions.get(target_lang)
    if cached is not None:
        return cached
    options = ort.SessionOptions()
    options.intra_op_num_threads = cpu_threads
    session = ort.InferenceSession(
        str(model_path),
        sess_options=options,
        providers=["CPUExecutionProvider"],
    )
    test_logits = session.run(["logits"], {"input_values": np.zeros((1, 16000), dtype=np.float32)})[0]
    if test_logits.ndim != 3 or not np.isfinite(test_logits).all():
        raise RuntimeError("MMS ONNX smoke inference returned invalid logits")
    _onnx_sessions[target_lang] = session
    return session


def _load_quantized_mms_model(target_lang: str):
    """Load the existing dynamic-int8 PyTorch MMS path on demand."""
    import torch
    from transformers import Wav2Vec2ForCTC

    _, _, cpu_threads = _detect_whisper_runtime()
    torch.set_num_threads(cpu_threads)
    model = Wav2Vec2ForCTC.from_pretrained(
        "facebook/mms-1b-all",
        target_lang=target_lang,
        ignore_mismatched_sizes=True,
        low_cpu_mem_usage=True,
    )
    model.eval()
    model = torch.quantization.quantize_dynamic(model, {torch.nn.Linear}, dtype=torch.qint8, inplace=True)
    model.eval()
    return model


def _release_other_mms_runtimes(target_lang: str) -> None:
    released = False
    for cached_lang in tuple(_mms_cache):
        if cached_lang != target_lang:
            _mms_cache.pop(cached_lang, None)
            released = True
    for session_lang in tuple(_onnx_sessions):
        if session_lang != target_lang:
            _onnx_sessions.pop(session_lang, None)
            released = True
    if released:
        gc.collect()


def _load_mms_components(target_lang: str):
    """Load one language adapter with INT8 ONNX and a lazy quantized PyTorch fallback."""
    with _mms_cache_lock:
        _release_other_mms_runtimes(target_lang)
        cached = _mms_cache.get(target_lang)
        if cached is not None:
            return cached
        failure = _mms_load_failures.get(target_lang)
        if failure is not None:
            raise RuntimeError(f"Cached MMS load failure for {target_lang}: {failure}")

        try:
            import torch
            from transformers import AutoProcessor, Wav2Vec2ForCTC

            _, _, cpu_threads = _detect_whisper_runtime()
            torch.set_num_threads(cpu_threads)
            processor = AutoProcessor.from_pretrained("facebook/mms-1b-all", target_lang=target_lang)
            onnx_session = _onnx_sessions.get(target_lang)
            model = None
            if onnx_session is None and not _MMS_ONNX_EXPORT_ENABLED:
                cached_onnx = sorted(_ONNX_CACHE_DIR.glob(f"mms-1b-all-{target_lang}-*-int8.onnx"))
                if cached_onnx:
                    try:
                        onnx_session = _load_mms_onnx_session(cached_onnx[-1], target_lang, cpu_threads)
                    except Exception as exc:
                        logger.warning("[briefready-audio] cached MMS %s ONNX unusable: %s", target_lang, exc)
                        onnx_session = None
            if onnx_session is None and _MMS_ONNX_EXPORT_ENABLED:
                model = Wav2Vec2ForCTC.from_pretrained(
                    "facebook/mms-1b-all",
                    target_lang=target_lang,
                    ignore_mismatched_sizes=True,
                    low_cpu_mem_usage=True,
                )
                model.eval()
                try:
                    onnx_path = _build_mms_onnx_artifact(model, target_lang)
                    del model
                    model = None
                    gc.collect()
                    onnx_session = _load_mms_onnx_session(onnx_path, target_lang, cpu_threads)
                except Exception as exc:
                    logger.warning(
                        "[briefready-audio] MMS %s ONNX export/load failed; using quantized PyTorch: %s",
                        target_lang,
                        exc,
                    )
                    onnx_session = None
            if onnx_session is not None:
                runtime = _MmsRuntime("onnx", onnx_session)
            else:
                if model is None:
                    model = Wav2Vec2ForCTC.from_pretrained(
                        "facebook/mms-1b-all",
                        target_lang=target_lang,
                        ignore_mismatched_sizes=True,
                        low_cpu_mem_usage=True,
                    )
                model.eval()
                quantized_model = torch.quantization.quantize_dynamic(
                    model,
                    {torch.nn.Linear},
                    dtype=torch.qint8,
                    inplace=True,
                )
                quantized_model.eval()
                runtime = _MmsRuntime("torch", quantized_model)
        except Exception as exc:
            _mms_load_failures[target_lang] = str(exc)
            raise

        _mms_cache[target_lang] = (runtime, processor)
        logger.info(
            "[briefready-audio] Loaded facebook/mms-1b-all adapter target_lang=%s backend=%s",
            target_lang,
            runtime.backend,
        )
        return runtime, processor


def _vad_trim_audio(audio_array: np.ndarray) -> np.ndarray:
    """Remove non-speech sections while retaining speech padding for MMS inference."""
    from faster_whisper.vad import VadOptions, collect_chunks, get_speech_timestamps

    vad_options = VadOptions(
        min_silence_duration_ms=_VAD_PARAMETERS["min_silence_duration_ms"],
        speech_pad_ms=_VAD_PARAMETERS["speech_pad_ms"],
    )
    timestamps = get_speech_timestamps(audio_array, vad_options=vad_options, sampling_rate=16000)
    chunks, _ = collect_chunks(audio_array, timestamps, sampling_rate=16000)
    if not chunks:
        return audio_array
    trimmed = np.concatenate(chunks).astype(np.float32, copy=False)
    return trimmed if trimmed.size else audio_array


def _apply_speech_tempo_pyav(audio_array: np.ndarray) -> np.ndarray:
    import av

    graph = av.filter.Graph()
    source = graph.add_abuffer(sample_rate=16000, format="flt", layout="mono")
    tempo = graph.add("atempo", "1.15")
    sink = graph.add("abuffersink")
    source.link_to(tempo)
    tempo.link_to(sink)
    graph.configure()
    frame = av.AudioFrame.from_ndarray(
        np.ascontiguousarray(audio_array, dtype=np.float32).reshape(1, -1),
        format="flt",
        layout="mono",
    )
    frame.sample_rate = 16000
    graph.push(frame)
    graph.push(None)
    chunks = []
    while True:
        try:
            chunks.append(sink.pull().to_ndarray().reshape(-1))
        except av.error.EOFError:
            break
    return np.concatenate(chunks).astype(np.float32, copy=False) if chunks else audio_array


def _apply_speech_tempo(audio_array: np.ndarray) -> np.ndarray:
    """Speed speech 1.15x with pitch-preserving FFmpeg atempo when available."""
    if not audio_array.size:
        return audio_array
    ffmpeg_bin = find_ffmpeg_binary()
    if not ffmpeg_bin:
        try:
            return _apply_speech_tempo_pyav(audio_array)
        except Exception as exc:
            logger.warning("[briefready-audio] PyAV atempo unavailable; using original speech: %s", exc)
            return audio_array

    try:
        result = subprocess.run(
            [
                ffmpeg_bin,
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "f32le",
                "-ar",
                "16000",
                "-ac",
                "1",
                "-i",
                "pipe:0",
                "-af",
                "atempo=1.15",
                "-f",
                "f32le",
                "pipe:1",
            ],
            input=np.ascontiguousarray(audio_array, dtype="<f4").tobytes(),
            capture_output=True,
            check=True,
            timeout=60,
        )
        accelerated = np.frombuffer(result.stdout, dtype="<f4").copy()
        return accelerated if accelerated.size else audio_array
    except Exception as exc:
        try:
            accelerated = _apply_speech_tempo_pyav(audio_array)
            return accelerated if accelerated.size else audio_array
        except Exception as av_exc:
            logger.warning(
                "[briefready-audio] FFmpeg and PyAV atempo unavailable; using original speech: %s; %s",
                exc,
                av_exc,
            )
            return audio_array


# 1.15x tempo preprocessing lowered accuracy on the benchmark set (English WER and Hindi fact recall, see
# src/audio/README.md) without making requests faster, so it is opt-in only. Silence trimming stays: it is cheap
# and the Hindi/Hinglish routes did better on trimmed audio.
_SPEECH_TEMPO_ENABLED = os.getenv("BRIEFREADY_SPEECH_TEMPO", "0") == "1"


def _prepare_audio_for_inference(audio_array: np.ndarray) -> np.ndarray:
    """Trim silence at original speed; apply pitch-preserving 1.15x tempo only when BRIEFREADY_SPEECH_TEMPO=1."""
    if audio_array.size < 16000:
        return audio_array
    trimmed = _vad_trim_audio(audio_array)
    return _apply_speech_tempo(trimmed) if _SPEECH_TEMPO_ENABLED else trimmed


def _transcribe_with_mms(audio_array: np.ndarray, language: str) -> str:
    with _mms_inference_lock:
        return _transcribe_with_mms_locked(audio_array, language)


def _transcribe_with_mms_locked(audio_array: np.ndarray, language: str) -> str:
    """Transcribe VAD-trimmed 16 kHz audio with the cached MMS CTC runtime."""
    target_lang = _MMS_LANGUAGES[language]
    runtime, processor = _load_mms_components(target_lang)
    import torch

    inputs = processor(audio_array, sampling_rate=16000, return_tensors="pt")
    if runtime.backend == "onnx":
        onnx_error = None
        try:
            input_values = inputs["input_values"].detach().cpu().numpy().astype(np.float32, copy=False)
            logits = runtime.runner.run(["logits"], {"input_values": input_values})[0]
            if logits.ndim != 3 or not np.isfinite(logits).all():
                raise RuntimeError("MMS ONNX inference returned invalid logits")
            predicted_ids = np.argmax(logits, axis=-1)
        except Exception as exc:
            onnx_error = str(exc)
            logger.warning(
                "[briefready-audio] MMS %s ONNX inference failed; switching to quantized PyTorch: %s",
                target_lang,
                onnx_error,
            )
        if onnx_error is not None:
            fallback_runner = runtime.fallback_runner
            _onnx_sessions.pop(target_lang, None)
            _mms_cache.pop(target_lang, None)
            del runtime
            del inputs
            if "input_values" in locals():
                del input_values
            if "logits" in locals():
                del logits
            if "predicted_ids" in locals():
                del predicted_ids
            gc.collect()
            if fallback_runner is None:
                fallback_runner = _load_quantized_mms_model(target_lang)
            runtime = _MmsRuntime("torch", fallback_runner)
            _mms_cache[target_lang] = (runtime, processor)
            inputs = processor(audio_array, sampling_rate=16000, return_tensors="pt")
            with torch.inference_mode():
                logits = runtime.runner(**inputs).logits
            predicted_ids = torch.argmax(logits, dim=-1)
    else:
        with torch.inference_mode():
            logits = runtime.runner(**inputs).logits
        predicted_ids = torch.argmax(logits, dim=-1)
    decoded = processor.batch_decode(predicted_ids)
    return sanitize_text_output(decoded[0]) if decoded else ""


@router.get("/health")
async def audio_health() -> dict:
    """Health check for the standalone audio & translation service."""
    try:
        import faster_whisper  # noqa: F401

        has_whisper = True
    except ImportError:
        has_whisper = False

    active_model = get_configured_whisper_model_name()
    profile = get_whisper_model_profile(active_model)
    device, compute_type, cpu_threads = _detect_whisper_runtime()
    return {
        "status": "ok",
        "service": "briefready-audio",
        "faster_whisper_installed": has_whisper,
        "whisper_model": active_model,
        "model_tier": profile["tier"],
        "supports_translate": profile["supports_translate"],
        "device": device,
        "compute_type": compute_type,
        "cpu_threads": cpu_threads,
        "max_fallback_passes": profile["max_retry_candidates"],
        "supported_whisper_models": list(SUPPORTED_WHISPER_MODELS),
        "supported_languages": list(SUPPORTED_LANGUAGES.keys()),
    }


@router.get("/languages")
async def list_languages() -> dict:
    """Return configurable multi-language specs for frontend selectors."""
    return {
        "languages": [
            {
                "code": spec.code,
                "label": spec.label,
                "whisper_task": spec.whisper_task,
                "whisper_language": spec.whisper_language,
            }
            for spec in SUPPORTED_LANGUAGES.values()
        ]
    }


_UNTRANSLATED_SCRIPT_RE = re.compile(r"[\u0900-\u0D7F\u4e00-\u9fff\u3400-\u4dbf]")


@router.post("/translate")
def translate_text(payload: TranslateRequest) -> dict:
    """Translate typed or dictated client text into clean English.

    A plain def so FastAPI runs it in a worker thread: the remote translators block, and an async handler stalled
    every other request (a typed message waited behind an audio upload). When the remote translators fail, the offline
    fallback leaves source-script words in the "English"; retry once, then report failure rather than return it.
    """
    def _run() -> dict:
        return translate_to_clean_english(payload.text, source_lang=payload.source_language, input_mode=payload.input_mode)

    result = _run()
    if _UNTRANSLATED_SCRIPT_RE.search(payload.text or "") and _UNTRANSLATED_SCRIPT_RE.search(result.get("translated_text") or ""):
        result = _run()
        if _UNTRANSLATED_SCRIPT_RE.search(result.get("translated_text") or ""):
            raise HTTPException(status_code=502, detail="Translation to English failed; the text was not translated.")
    return result


_INDIC_OR_REGIONAL_LANGS = {"mr", "hi", "ta", "gu"}
_NON_ENGLISH_CANDIDATE_LANGS = _INDIC_OR_REGIONAL_LANGS | {"es", "fr", "zh"}
_LANG_PROXY_TO_CANDIDATE = {"gl": "es", "ca": "es", "pt": "es", "oc": "fr", "wa": "fr", "yue": "zh"}
_INDIC_SCRIPT_RE = r"[\u0900-\u0D7F]"
_CHINESE_SCRIPT_RE = r"[\u4e00-\u9fff\u3400-\u4dbf]"
_MR_SCRIPT_CUES = r"(?:आहे|आहोत|साठी|पण|आमच्या|माझ्या|मी|आम्ही|बनवायच[ेाी]|पाठव[ीे]न|पुढच्या|महिन्यात|करू|आणि|पाहिजे|ळ)"
_HI_SCRIPT_CUES = r"(?:है|हैं|के लिए|हमारा|हमारी|चाहिए|लेकिन|अगले|महीने|करेंगे|करना|मुझे|मैं|देंगे|नहीं)"
_PHONETIC_GARBLE_RE = (
    r"\b(?:amca|amch[aeiy]+|aamch[aeiy]+|tumca|tumch[aeiy]+|coors[a-z]*|banvay|karway|"
    r"pathv[ie]n|pudhc[a-z]*|mahin(?:ay|i)?at|mahinyat|mahit[iy]|sathi|dein|final\s+loans?)\b"
)


_SUPPORTED_WHISPER_LANGS = frozenset(
    spec.whisper_language for spec in SUPPORTED_LANGUAGES.values() if spec.whisper_language
)
# Whisper can still label speech with a language BriefReady no longer supports; route it to a retained one.
_REMOVED_WHISPER_LANGS = frozenset({"bn", "te", "ur"})


def _restrict_to_supported_language(
    top_lang: str | None, top_prob: float, all_probs: list[tuple[str, float]]
) -> tuple[str | None, float]:
    """Map a removed-language detection (Bengali/Telugu/Urdu) onto the closest retained language."""
    if top_lang not in _REMOVED_WHISPER_LANGS:
        return top_lang, top_prob
    prob_map = dict(all_probs)
    if top_lang == "ur":
        # Spoken Urdu and Hindi are the same spoken language for Whisper; Hindi is the retained route.
        return "hi", top_prob + prob_map.get("hi", 0.0)
    for cand_lang, cand_prob in sorted(all_probs, key=lambda item: item[1], reverse=True):
        if cand_lang in _SUPPORTED_WHISPER_LANGS:
            return cand_lang, cand_prob
    return "hi", top_prob


def _prefer_non_english_candidate(
    top_lang: str | None, top_prob: float, all_probs: list[tuple[str, float]]
) -> tuple[str | None, float]:
    """When English loanwords ("landing page", "logo") lower English confidence on non-English speech, prefer the candidate."""
    if top_lang == "en" and top_prob < 0.78 and all_probs:
        for cand_lang, cand_prob in all_probs:
            if cand_lang in _NON_ENGLISH_CANDIDATE_LANGS and cand_prob >= 0.14:
                return cand_lang, cand_prob
    return top_lang, top_prob


def _detect_spoken_language(model, audio_array) -> tuple[str | None, float, list[tuple[str, float]]]:
    """First-pass language detection via WhisperModel.detect_language(vad_filter=True)."""
    top_lang, top_prob, all_probs = _detect_spoken_language_raw(model, audio_array)
    top_lang, top_prob = _prefer_non_english_candidate(top_lang, top_prob, all_probs)
    top_lang, top_prob = _restrict_to_supported_language(top_lang, top_prob, all_probs)
    return top_lang, top_prob, all_probs


def _detect_spoken_language_raw(model, audio_array) -> tuple[str | None, float, list[tuple[str, float]]]:
    """Whisper's own language ranking, without any BriefReady routing preferences."""
    detect_fn = getattr(model, "detect_language", None)
    if not callable(detect_fn):
        return None, 1.0, []
    try:
        try:
            result = detect_fn(audio_array, vad_filter=True, language_detection_segments=3)
        except TypeError:
            try:
                result = detect_fn(audio_array, vad_filter=True)
            except TypeError:
                result = detect_fn(audio_array)
        if isinstance(result, tuple) and len(result) >= 2:
            top_lang = (result[0] or "").strip().lower() or None
            top_prob = float(result[1] or 0.0)
            all_probs = [
                ((c or "").strip().lower(), float(p or 0.0))
                for c, p in (result[2] if len(result) >= 3 and isinstance(result[2], (list, tuple)) else [])
            ]
            return top_lang, top_prob, all_probs
        if isinstance(result, str) and result.strip():
            return result.strip().lower(), 1.0, []
    except Exception:
        return None, 1.0, []
    return None, 1.0, []


_VAD_PARAMETERS = {"min_silence_duration_ms": 400, "speech_pad_ms": 350}


def _resolve_whisper_initial_prompt(model, *, task: str = "transcribe", language: str | None = None) -> str | None:
    """Return neutral brief domain vocabulary hint on English-outputting small+ passes without disturbing native scripts."""
    if get_whisper_model_profile()["tier"] == "base":
        return None
    if model is _whisper_model or getattr(model, "enable_domain_vocab_prompt", False):
        if task == "translate" or language in (None, "auto", "en", "hinglish"):
            return BRIEF_DOMAIN_INITIAL_PROMPT
    return TRANSLATE_INITIAL_PROMPT


def _transcribe_with_accurate_defaults(
    model,
    audio_array,
    language: str | None,
    *,
    vad_filter: bool = True,
    loop_break: bool = False,
    beam_size: int | None = None,
):
    """Run native transcription with fast, deterministic low-hallucination settings, compatible with mocks."""
    eff_beam = beam_size if (beam_size is not None and beam_size >= 1) else 1
    eff_prompt = _resolve_whisper_initial_prompt(model, task="transcribe", language=language)
    if loop_break:
        extra_kwargs: dict = {
            "repetition_penalty": 1.05,
            "no_repeat_ngram_size": 3,
            "temperature": (0.0, 0.2),
            "without_timestamps": False,
            "vad_parameters": _VAD_PARAMETERS,
        }
    else:
        extra_kwargs = {
            "temperature": 0.0,
            "without_timestamps": False,
            "vad_parameters": _VAD_PARAMETERS,
        }
    try:
        return model.transcribe(
            audio_array,
            task="transcribe",
            language=language,
            vad_filter=vad_filter,
            condition_on_previous_text=False,
            initial_prompt=eff_prompt,
            beam_size=eff_beam,
            best_of=eff_beam,
            no_speech_threshold=0.6,
            compression_ratio_threshold=2.4,
            **extra_kwargs,
        )
    except TypeError:
        fallback_kw = {"repetition_penalty": 1.05} if loop_break else {}
        try:
            return model.transcribe(
                audio_array,
                task="transcribe",
                language=language,
                vad_filter=vad_filter,
                condition_on_previous_text=False,
                initial_prompt=eff_prompt,
                **fallback_kw,
            )
        except TypeError:
            return model.transcribe(
                audio_array,
                task="transcribe",
                language=language,
                vad_filter=vad_filter,
                condition_on_previous_text=False,
                initial_prompt=eff_prompt,
            )


_PHONETIC_MARATHI_RETAIN_RE = (
    r"\b(?:kursach\w*|coorsach\w*|koorsach\w*|mahin(?:ay|i)at|meepath\w*|mipath\w*|"
    r"patamin|kharu|pizbana|landing\s+(?:piece|piz\w*)|at\s+the\s+lake)\b"
)


def _has_phonetic_marathi_or_indic_roman(text: str) -> bool:
    import re as _re

    return bool(_re.search(_PHONETIC_MARATHI_RETAIN_RE, text, flags=_re.IGNORECASE))


_REGIONAL_EXPECTED_SCRIPT_RE = {
    "mr": r"[\u0900-\u097F]",
    "ta": r"[\u0B80-\u0BFF]",
    "gu": r"[\u0A80-\u0AFF]",
}

_DIRECT_TRANSLATE_LANGUAGES = frozenset({"hi", "mr", "gu", "ta", "es", "fr", "zh"})
# Whisper transcribes these natively almost verbatim on small, and text translation of that transcript was more
# faithful than Whisper task='translate' on the real recordings (e.g. zh "fonts and pictures" vs "the image and
# the image"); the native transcript is also what the protected-source view should show.
_NATIVE_THEN_TEXT_TRANSLATE_LANGUAGES = frozenset({"es", "fr", "zh"})


def _native_script_ok(language: str, text: str) -> bool:
    script = detect_script(text, allow_extended_latin=False)
    if language == "zh":
        return script == "chinese"
    if language in ("es", "fr"):
        return script is None
    if language == "ta":
        return script in (None, "tamil")
    return True


def _needs_regional_translate_rescue(raw_text: str, detected_language: str) -> bool:
    """Rescue Indic clips when native transcribe emits zero characters in the expected native script."""
    import re as _re

    pat = _REGIONAL_EXPECTED_SCRIPT_RE.get(detected_language)
    if not pat or not raw_text.strip():
        return False
    if _has_phonetic_marathi_or_indic_roman(raw_text):
        return False
    return not bool(_re.search(pat, raw_text))


def _run_whisper_translate(
    model,
    audio_array,
    language: str | None,
    *,
    beam_size: int = 1,
    use_vad_params: bool = False,
    no_repeat_ngram_size: int = 0,
) -> tuple[str, str]:
    """Run Whisper task='translate' safely across real and mock Whisper models (blocked on turbo models)."""
    if not get_whisper_model_profile()["supports_translate"]:
        return "", ""
    extra: dict = {
        "beam_size": beam_size,
        "best_of": beam_size,
        "temperature": 0.0,
        "without_timestamps": False,
    }
    if use_vad_params or get_whisper_model_profile()["tier"] in ("small", "medium"):
        extra["vad_parameters"] = _VAD_PARAMETERS
    if no_repeat_ngram_size:
        extra["no_repeat_ngram_size"] = no_repeat_ngram_size
    eff_prompt = _resolve_whisper_initial_prompt(model, task="translate", language=language)
    try:
        tr_iter, _ = model.transcribe(
            audio_array,
            task="translate",
            language=language,
            vad_filter=True,
            condition_on_previous_text=False,
            initial_prompt=eff_prompt,
            **extra,
        )
    except TypeError:
        tr_iter, _ = model.transcribe(
            audio_array,
            task="translate",
            language=language,
            vad_filter=True,
            condition_on_previous_text=False,
            initial_prompt=eff_prompt,
        )
    tr_segs = list(tr_iter)
    tr_unsan = " ".join(s.text.strip() for s in tr_segs if s.text and s.text.strip())
    return tr_unsan, clean_whisper_translation(tr_unsan)


def _audio_translation_covers_more(audio_translation: str, text_translation: str) -> bool:
    """True when Whisper's translation of the audio says clearly more than the translation of the transcript."""
    audio_words = len(re.findall(r"[A-Za-z']+", audio_translation or ""))
    text_words = len(re.findall(r"[A-Za-z']+", text_translation or ""))
    audio_sentences = len([s for s in re.split(r"[.!?]+", audio_translation or "") if len(s.split()) >= 3])
    text_sentences = len([s for s in re.split(r"[.!?]+", text_translation or "") if len(s.split()) >= 3])
    return audio_words >= text_words * 1.3 and audio_words - text_words >= 8 and audio_sentences > text_sentences


def _should_whisper_translate_hindi_audio(
    raw_text: str,
    segments: list,
    pass1_degenerate: bool,
    detected_language: str,
) -> bool:
    """Use Whisper task='translate' on Hindi/Hinglish audio when base transcribe emits wrong script/corrupt garble."""
    import re as _re

    if not raw_text.strip():
        return False
    has_deva = bool(_re.search(r"[\u0900-\u097F]", raw_text))
    if detected_language == "en" and (has_deva or ROMAN_HINGLISH_RE.search(raw_text)):
        return True
    if detected_language != "hi":
        return False
    if _has_phonetic_marathi_or_indic_roman(raw_text):
        return False
    script = detect_script(raw_text, allow_extended_latin=False)
    # Wrong script emitted for Hindi speech (e.g., Urdu/Tamil characters) or decoder loop/noise
    if script in ("urdu_arabic", "tamil", "telugu", "bengali", "gujarati"):
        return True
    if pass1_degenerate:
        return True
    if _mean_logprob(segments) < -0.75:
        return True
    if _re.search(r"\b(?:kripp?ya|banwarna|akhha|should be needed|in both of them)\b", raw_text, _re.IGNORECASE):
        return True
    return False


def _needs_hinglish_small_translate(raw_text: str, segments: list, detected_language: str) -> bool:
    """True when base emitted Romanized/calque Hinglish with low confidence and needs cached small translate."""
    import re as _re

    if not raw_text.strip() or _has_phonetic_marathi_or_indic_roman(raw_text):
        return False
    # Allow Latin/Romanized Hinglish through (only skip when native Indic/Arabic/CJK script was already transcribed)
    if _re.search(r"[\u0900-\u0D7F\u0600-\u06FF\u4e00-\u9fff]", raw_text):
        return False
    if detected_language == "hi":
        return _mean_logprob(segments) < -0.50 or bool(
            _re.search(r"\b(?:kripp?ya|banwarna|akhha|should be needed|in both of them)\b", raw_text, _re.IGNORECASE)
        )
    if detected_language == "en" and ROMAN_HINGLISH_RE.search(raw_text):
        return True
    return False


def _mean_logprob(segments: list) -> float:
    vals = [float(getattr(s, "avg_logprob", -0.2)) for s in segments]
    return sum(vals) / len(vals) if vals else -0.2


def _is_degenerate_decode(unsanitized_text: str, sanitized_text: str) -> bool:
    """True when Whisper emitted a symbol/filler glyph (e.g. 'ॐ') or a repetitive character/token loop."""
    import re as _re

    clean = sanitized_text.strip()
    if not clean:
        return True
    raw = unsanitized_text.strip() or clean
    if "\ufffd" in raw or "\ufffd" in clean:
        return True
    # Repetitive 1-to-3 char/conjunct loop such as 'ఆర్ర్ర్ర్ర...' or 'aaaaa'
    if _re.search(r"([^\x00-\x7F]{1,3})\1{3,}|([a-zA-Z0-9])\2{4,}", raw) or _re.search(
        r"([^\x00-\x7F]{1,3})\1{3,}|([a-zA-Z0-9])\2{4,}", clean
    ):
        return True
    # Token repetition loop such as 'ॐ ॐ ॐ ...' or 'ौ ौ ौ ...' before sanitization
    raw_tokens = [t for t in raw.split() if t]
    if len(raw_tokens) >= 4 and len(set(raw_tokens)) <= 2:
        return True
    clean_tokens = [t for t in clean.split() if t]
    if len(raw_tokens) >= 20 and len(clean_tokens) <= len(raw_tokens) * 0.45:
        return True
    # Multi-word phrase repetition loop (e.g., 3-word n-gram repeated >= 4 times)
    if len(raw_tokens) >= 12:
        trigrams = [tuple(raw_tokens[i : i + 3]) for i in range(len(raw_tokens) - 2)]
        if trigrams and max(trigrams.count(tg) for tg in set(trigrams)) >= 4:
            return True
    # Single-symbol or tiny 1-2 word filler glyph ('ॐ', '।', etc.)
    if len(clean_tokens) <= 2 and (
        len(clean) <= 4 or not _re.search(r"[a-zA-Z0-9\u0900-\u0D7F\u4e00-\u9fff]{3,}", clean)
    ):
        return True
    return False


def _score_candidate(
    lang: str | None,
    raw_text: str,
    segments: list,
    unsanitized_text: str = "",
) -> float:
    if not raw_text.strip():
        return -10.0
    if _is_degenerate_decode(unsanitized_text or raw_text, raw_text):
        return -8.0
    import re as _re

    score = _mean_logprob(segments)
    no_speech = sum(float(getattr(s, "no_speech_prob", 0.0)) for s in segments) / max(len(segments), 1)
    score -= no_speech * 0.5
    garble_hits = len(_re.findall(_PHONETIC_GARBLE_RE, raw_text, flags=_re.IGNORECASE))
    score -= garble_hits * 0.6
    # Native Devanagari/Indic or Chinese script without garbled phonetics is cleaner than phonetic ASCII transliteration
    if lang in _INDIC_OR_REGIONAL_LANGS and _re.search(_INDIC_SCRIPT_RE, raw_text) and garble_hits == 0:
        score += 0.45
    elif lang == "zh" and _re.search(_CHINESE_SCRIPT_RE, raw_text):
        score += 0.45
    elif lang in ("es", "fr"):
        script_tag = detect_script(raw_text, allow_extended_latin=True)
        if (lang == "es" and script_tag == "spanish") or (lang == "fr" and script_tag == "french"):
            score += 0.45
    # Prefer coherent multi-word sentences over short fragments
    word_count = len(raw_text.split())
    if word_count >= 4:
        score += min(0.25, word_count * 0.015)
    # Penalize English false-detections containing Indic/Urdu script, and unsupported Baltic/Slavic noise diacritics
    if lang == "en" and _re.search(r"[\u0900-\u0D7F\u0600-\u06FF]", raw_text):
        score -= 2.5
    if lang and lang not in SUPPORTED_LANGUAGES and _re.search(r"[ēūāīōčļņšžćśźżřěůğş]", raw_text, _re.IGNORECASE):
        score -= 2.0
    # Penalize stray mixed-script tokens (e.g., Tamil/Arabic character bleeding into Devanagari)
    if lang in ("mr", "hi"):
        stray_mixed = len(_re.findall(r"[\u0900-\u097F]+[^\u0900-\u097F\s.,!?।]+|[^\u0900-\u097F\s.,!?।]+[\u0900-\u097F]+", raw_text))
        score -= stray_mixed * 0.35
    mr_hits = len(_re.findall(_MR_SCRIPT_CUES, raw_text))
    hi_hits = len(_re.findall(_HI_SCRIPT_CUES, raw_text))
    if lang == "mr":
        score += min(0.45, mr_hits * 0.15) - min(0.30, hi_hits * 0.10)
    elif lang == "hi":
        score += min(0.45, hi_hits * 0.15) - min(0.30, mr_hits * 0.10)
    return score


MAX_RETRY_CANDIDATES = 2


def _needs_language_candidate_retry(
    locked_lang: str | None,
    confidence: float,
    raw_text: str,
    segments: list,
    all_probs: list[tuple[str, float]],
    unsanitized_text: str = "",
) -> bool:
    import re as _re

    if not raw_text.strip():
        return False
    if _is_degenerate_decode(unsanitized_text or raw_text, raw_text):
        return True
    if confidence < 0.88:
        return True
    if locked_lang in ("ur", "sa", "ne", "pa", "sd"):
        return True
    if locked_lang == "hi" and _re.search(_MR_SCRIPT_CUES, raw_text):
        return True
    if _re.search(_PHONETIC_GARBLE_RE, raw_text, flags=_re.IGNORECASE):
        return True
    if locked_lang == "en" and (
        _re.search(r"[\u0900-\u0D7F\u0600-\u06FF]", raw_text)
        or ROMAN_HINGLISH_RE.search(raw_text)
        or ROMAN_MARATHI_RE.search(raw_text)
    ):
        return True
    if _mean_logprob(segments) < -0.42 or any(float(getattr(s, "avg_logprob", -0.2)) < -0.52 for s in segments):
        return True
    if locked_lang in ("en", "hi") and any(
        (c in _NON_ENGLISH_CANDIDATE_LANGS or c in _LANG_PROXY_TO_CANDIDATE) and p >= 0.015
        for c, p in all_probs
    ):
        return True
    return False


_needs_indic_candidate_retry = _needs_language_candidate_retry


def _english_beam_size() -> int:
    """English decodes once with a small beam: on small, beam 2 cut English WER from 4.0% to 3.5% on the benchmark
    set (beam 5 added time for one word); base keeps 5 and heavy models stay at 1."""
    default = get_whisper_model_profile()["english_beam_size"]
    try:
        return max(1, int(os.getenv("BRIEFREADY_ENGLISH_BEAM", str(default))))
    except ValueError:
        return default


def _english_decode_kwargs(model) -> dict:
    beam = _english_beam_size()
    return {
        "task": "transcribe",
        "beam_size": beam,
        "best_of": beam,
        "temperature": 0.0,
        "condition_on_previous_text": False,
        "initial_prompt": _resolve_whisper_initial_prompt(model, task="transcribe", language="en"),
        "vad_filter": True,
        "vad_parameters": _VAD_PARAMETERS,
        "no_speech_threshold": 0.6,
        "compression_ratio_threshold": 2.4,
        "without_timestamps": False,
    }


def _call_transcribe(model, audio_array, language: str | None, kwargs: dict):
    """Call model.transcribe, dropping optional kwargs that older or mock models reject."""
    try:
        return model.transcribe(audio_array, language=language, **kwargs)
    except TypeError:
        minimal = {k: kwargs[k] for k in ("task", "vad_filter", "condition_on_previous_text", "initial_prompt") if k in kwargs}
        return model.transcribe(audio_array, language=language, **minimal)


def _decode_english_segments(model, audio_array) -> list:
    """Decode English once; retry a single time with loop-breaking settings only if Whisper looped or returned nothing."""
    segments_iter, _ = _call_transcribe(model, audio_array, "en", _english_decode_kwargs(model))
    segments = list(segments_iter)
    unsanitized = " ".join(seg.text.strip() for seg in segments if seg.text and seg.text.strip())
    if _is_degenerate_decode(unsanitized, clean_english_transcript(unsanitized)):
        retry_iter, _ = _transcribe_with_accurate_defaults(model, audio_array, "en", loop_break=True, beam_size=1)
        retry_segments = list(retry_iter)
        retry_text = " ".join(seg.text.strip() for seg in retry_segments if seg.text and seg.text.strip())
        if retry_text and not _is_degenerate_decode(retry_text, clean_english_transcript(retry_text)):
            return retry_segments
    return segments


def _english_response(segments: list, filename: str, probability: float) -> dict:
    """English audio is transcribed directly: no translation service, no grammar rewrites."""
    original = " ".join(seg.text.strip() for seg in segments if seg.text and seg.text.strip())
    transcript = clean_english_transcript(original)
    logger.info(
        "[briefready-audio] file=%s english direct transcription prob=%.3f transcript=%r",
        filename,
        probability,
        transcript,
    )
    return {
        "transcript": transcript,
        "original_text": transcript,
        "original_transcript": transcript,
        "detected_language": "en",
        "translation_applied": False,
        "verification_method": "direct_transcription",
        "quality_flags": [],
    }


def _clean_english_decode(model, audio_array, filename: str):
    """English decode for audio Whisper called Hindi but whose Hindi decode was rejected; (segments, text) or None.

    If the Hindi decode looped, this is Indian-accented English. If it was merely garbled, this is Whisper's English
    rendering of the Hindi: on the real Hindi clips it kept the "don't quote anything too expensive" negation that
    Whisper task='translate' reversed on hindi.mp3. Romanized Hindi output is rejected (left to task='translate').
    """
    segments = _decode_english_segments(model, audio_array)
    text = " ".join(seg.text.strip() for seg in segments if seg.text and seg.text.strip())
    if (
        not text.strip()
        or _is_degenerate_decode(text, clean_english_transcript(text))
        or detect_script(text, allow_extended_latin=False) is not None
        or english_transcript_has_foreign_cues(text)
        or re.search(_PHONETIC_GARBLE_RE, text, flags=re.IGNORECASE)
        or _mean_logprob(segments) < -0.6
    ):
        logger.info("[briefready-audio] file=%s English decode of rejected Hindi not usable raw=%r", filename, text)
        return None
    return segments, clean_english_transcript(text)


# One Whisper pass that detects the language and translates to English at once. On the real clips (CPU, small int8)
# it took ~10 s for English, Hindi and Hinglish, against 23-28 s for the multi-pass pipeline, and kept the same facts.
# Beam 3: beam 1 turned hindi.mp3's "don't spend too much" into "I need something very expensive".
# Other languages (Marathi, Tamil, Gujarati, Spanish, French, Chinese) still take the full pipeline, which reuses this
# pass's language detection. BRIEFREADY_FAST_AUDIO=0 restores the full pipeline for every language.
_FAST_AUDIO_LANGUAGES = frozenset({"en", "hi"})
_FAST_AUDIO_BEAM = 3
# A descriptive hint: with the bare vocabulary list, hindi.mp3 lost "the budget is tight, so don't spend too much".
_FAST_AUDIO_PROMPT = "Client project brief: website, logo, Instagram posts, budget, deadline, colours, layout, pages."


def _fast_audio_enabled() -> bool:
    return os.getenv("BRIEFREADY_FAST_AUDIO", "1") != "0"


def _fast_single_pass(model, audio_array, filename: str, forced_language: str | None):
    """Returns (response_or_None, detection_or_None). Falls back (None) whenever the single pass is not trustworthy."""
    try:
        seg_iter, info = model.transcribe(
            audio_array,
            task="translate",
            language=forced_language,
            beam_size=_FAST_AUDIO_BEAM,
            best_of=_FAST_AUDIO_BEAM,
            temperature=0.0,
            vad_filter=True,
            vad_parameters=_VAD_PARAMETERS,
            condition_on_previous_text=False,
            initial_prompt=_FAST_AUDIO_PROMPT,
            no_repeat_ngram_size=3,
            without_timestamps=False,
        )
    except TypeError:
        return None, None
    lang = (getattr(info, "language", None) or "").lower() or None
    prob = float(getattr(info, "language_probability", 0.0) or 0.0)
    all_probs = [((c or "").lower(), float(p or 0.0)) for c, p in (getattr(info, "all_language_probs", None) or [])]
    detection = (lang, prob, all_probs)
    probs = dict(all_probs)
    if lang not in _FAST_AUDIO_LANGUAGES:
        return None, detection  # segments are lazy: nothing was decoded yet
    if lang == "hi" and forced_language is None and probs.get("mr", 0.0) >= 0.15:
        return None, detection  # Marathi is often ranked as Hindi; let the Marathi-aware pipeline decide
    if lang == "en" and (prob < 0.6 or any(c in ("es", "fr") and p >= 0.15 for c, p in all_probs)):
        return None, detection
    segments = list(seg_iter)
    unsanitized = " ".join(seg.text.strip() for seg in segments if seg.text and seg.text.strip())
    if lang == "en":
        transcript = clean_english_transcript(unsanitized)
    else:
        transcript = sanitize_text_output(reconcile_hindi_audio_translation(clean_whisper_translation(unsanitized), ""))
        # "yaar, ..." comes back as "Friends, ..." / "Dude, ...": a filler, not an addressee
        transcript = re.sub(r"^(?:Friends?|Dude|Bro|Buddy|Brother),\s+(\w)", lambda m: m.group(1).upper(), transcript)
    if (
        len(transcript.split()) < 3
        or _is_degenerate_decode(unsanitized, transcript)
        or detect_script(transcript, allow_extended_latin=False) is not None
        or (lang == "en" and english_transcript_has_foreign_cues(transcript))
    ):
        logger.info("[briefready-audio] file=%s single pass rejected lang=%s raw=%r", filename, lang, unsanitized)
        return None, detection
    logger.info("[briefready-audio] file=%s single pass lang=%s prob=%.3f transcript=%r", filename, lang, prob, transcript)
    return {
        "transcript": transcript,
        "original_text": transcript,
        "original_transcript": transcript,
        "detected_language": lang,
        "translation_applied": lang != "en",
        "verification_method": "whisper_single_pass",
        "quality_flags": [],
    }, detection


def _native_transcript_untranslatable(source_text: str, english_text: str, language: str | None) -> bool:
    """A native-script transcript Google cannot translate cleanly is garbled speech recognition (hinglish.mp3 came back
    half Devanagari), so the English shown for it came from elsewhere and the original must not be trusted."""
    if not source_text or source_text.strip() == (english_text or "").strip():
        return False
    script_chars = len(re.findall(_UNTRANSLATED_SCRIPT_RE, source_text))
    if script_chars < 10:
        return False
    try:
        google = _try_google_gtx_translate(source_text, language or "auto")
    except Exception:
        return False
    if not google:
        return False  # translator unreachable: no evidence either way
    if len(re.findall(_UNTRANSLATED_SCRIPT_RE, google)) >= 10:
        return True
    # Google may romanize words it cannot read ("postum gije dan avaral") instead of leaving the script. When the
    # English came from Whisper's own translation, an accurate transcript translates to largely the same content words.
    def _content(text: str) -> set[str]:
        return {w for w in re.findall(r"[a-z0-9']+", text.lower()) if len(w) >= 4 and w not in _OVERLAP_STOPWORDS}
    reference = _content(english_text)
    if len(reference) < 6:
        return False
    # real clips: Record (1).mp3 0.62 (transcript roughly right), hinglish.mp3 ~0.3 (garbled transcript)
    return len(reference & _content(google)) / len(reference) < 0.45


_OVERLAP_STOPWORDS = frozenset(
    "this that with from have will would should could they them their there then than what when your just also very "
    "into about some more much like want need make been were it's i'll don't".split()
)


def _translation_quality_flags(source_text: str, english_text: str) -> list[str]:
    """Flag a translation that lost every negation or a number of its source, instead of passing it off as checked."""
    flags: list[str] = []
    if not source_text.strip() or source_text.strip() == english_text.strip():
        return flags
    if _SOURCE_NEGATION_RE.search(source_text) and not _EN_NEGATION_RE.search(english_text):
        flags.append("negation_missing_in_translation")
    def _numbers(text: str) -> set[str]:
        return {n.replace(",", "") for n in _extract_bare_numbers(re.sub(r"(?<=\d),(?=\d{2,3}\b)", "", text))}

    if _numbers(source_text) - _numbers(english_text):
        flags.append("number_missing_in_translation")
    return flags


def _auto_english_first_pass(model, audio_array, filename: str):
    """Detect the language once; if it is English, decode English directly and return the final response.

    Returns (response_or_None, (top_lang, top_prob, all_probs)); the detection is reused by the caller so
    non-English audio never pays for a second language-detection pass.
    """
    raw_top, raw_prob, all_probs = _detect_spoken_language_raw(model, audio_array)
    contested = _prefer_non_english_candidate(raw_top, raw_prob, all_probs)[0] != "en"
    if raw_top == "en" and not (contested and raw_prob < 0.5):
        segments = _decode_english_segments(model, audio_array)
        english_text = " ".join(seg.text.strip() for seg in segments if seg.text and seg.text.strip())
        # Contested detection (e.g. en 0.62 vs es 0.31) plus a low-confidence English decode means the
        # speech is probably not English; genuine English decodes at a much higher log-probability.
        reject_reason = None
        if not english_text.strip() or _is_degenerate_decode(english_text, clean_english_transcript(english_text)):
            reject_reason = "empty or looping decode"
        elif english_transcript_has_foreign_cues(english_text):
            reject_reason = "non-English cues"
        elif contested and _mean_logprob(segments) < -0.5:
            reject_reason = "contested detection"
        elif re.search(_PHONETIC_GARBLE_RE, english_text, flags=re.IGNORECASE):
            reject_reason = "phonetic Indic garble"
        elif _mean_logprob(segments) < -0.35 and any(
            code in ("es", "fr") and prob >= 0.015 for code, prob in all_probs
        ):
            # Accented Spanish/French is sometimes detected as English; let the candidate retry compare them.
            # Hindi/Marathi candidates deliberately do not trigger this: the candidate scorer gives native Indic
            # script a bonus, so a Hindi re-decode of Indian-accented English could outscore the correct English.
            reject_reason = "low-confidence English with a Spanish/French candidate"
        if reject_reason is None:
            return _english_response(segments, filename, raw_prob), (raw_top, raw_prob, all_probs)
        logger.info(
            "[briefready-audio] file=%s english first pass rejected (%s) raw=%r",
            filename,
            reject_reason,
            english_text,
        )
    top_lang, top_prob = _prefer_non_english_candidate(raw_top, raw_prob, all_probs)
    top_lang, top_prob = _restrict_to_supported_language(top_lang, top_prob, all_probs)
    return None, (top_lang, top_prob, all_probs)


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

    spec = resolve_language_spec(language)

    tmp_path: str | None = None
    try:
        model = get_whisper_model()
        profile = get_whisper_model_profile()
        is_real_primary = model is _whisper_model
        with tempfile.NamedTemporaryFile(delete=False, suffix=ext) as tmp:
            tmp.write(audio_bytes)
            tmp_path = tmp.name

        audio_array = _prepare_audio_for_inference(load_audio_float32(tmp_path))
        if spec.code == "en":
            return _english_response(_decode_english_segments(model, audio_array), filename, 1.0)
        precomputed_detection = None
        fast_detection = None
        if is_real_primary and _fast_audio_enabled() and profile["supports_translate"] and spec.code in ("auto", "hinglish", "hi"):
            fast_result, fast_detection = _fast_single_pass(
                model, audio_array, filename, None if spec.code == "auto" else "hi"
            )
            if fast_result is not None:
                return fast_result
        if spec.code == "auto" and fast_detection and fast_detection[0] and fast_detection[0] != "en":
            # the single pass already ran Whisper's language detection; do not pay for a second one
            raw_top, raw_prob, raw_all = fast_detection
            top_lang, top_prob = _prefer_non_english_candidate(raw_top, raw_prob, raw_all)
            top_lang, top_prob = _restrict_to_supported_language(top_lang, top_prob, raw_all)
            precomputed_detection = (top_lang, top_prob, raw_all)
        elif spec.code == "auto":
            english_result, precomputed_detection = _auto_english_first_pass(model, audio_array, filename)
            if english_result is not None:
                return english_result
        # In auto/hinglish mode, detect language first and retry Indic candidates if confidence is low or garbled.
        if spec.whisper_language is not None:
            locked_lang = spec.whisper_language
            top_prob = 1.0
            all_probs: list[tuple[str, float]] = []
        elif precomputed_detection is not None:
            locked_lang, top_prob, all_probs = precomputed_detection
        else:
            locked_lang, top_prob, all_probs = _detect_spoken_language(model, audio_array)

        regional_small_rescued = False
        tr_unsan = ""
        raw_transcript = ""
        unsanitized_raw = ""
        secondary_tr: str | None = None
        segments_list = []
        detected_language = locked_lang or "unknown"
        effective_prob = top_prob
        pass1_degenerate = False
        hinglish_fast_rescued = False
        direct_indic_source = False
        direct_translation_used = False
        direct_translate_attempted = False
        native_first_used = False
        mms_native_used = False
        unreliable_native_original = ""

        if spec.code in ("auto", "hinglish") and locked_lang == "ml":
            for cand_c, cand_p in sorted(all_probs, key=lambda item: item[1], reverse=True):
                if cand_c == "ta" and cand_p >= 0.05:
                    locked_lang = cand_c
                    top_prob = cand_p
                    detected_language = locked_lang
                    effective_prob = top_prob
                    break

        mms_language = spec.code if spec.code in _MMS_LANGUAGES else None
        if spec.code == "auto" and locked_lang in _MMS_LANGUAGES:
            mms_language = locked_lang
        if mms_language:
            try:
                mms_transcript = _transcribe_with_mms(audio_array, mms_language)
            except Exception as exc:
                logger.warning("[briefready-audio] MMS %s failed; falling back to Whisper: %s", mms_language, exc)
                mms_transcript = ""
            if mms_transcript and not _is_degenerate_decode(mms_transcript, mms_transcript):
                detected_language = mms_language
                raw_transcript = mms_transcript
                unsanitized_raw = mms_transcript
                regional_small_rescued = True
                mms_native_used = True
                logger.info("[briefready-audio] MMS native transcript(%s) raw=%r", mms_language, mms_transcript)

        native_first_language = None
        if profile["tier"] == "small":
            if spec.code in ("hi", "ta"):
                native_first_language = spec.code
            elif spec.code == "auto" and locked_lang in ("hi", "ta") and top_prob >= 0.78:
                native_first_language = locked_lang
        if profile["tier"] in ("small", "medium"):
            if spec.code in _NATIVE_THEN_TEXT_TRANSLATE_LANGUAGES:
                native_first_language = spec.code
            elif spec.code == "auto" and locked_lang in _NATIVE_THEN_TEXT_TRANSLATE_LANGUAGES and top_prob >= 0.5:
                native_first_language = locked_lang
        if native_first_language and not mms_native_used:
            native_iter, native_info = _transcribe_with_accurate_defaults(
                model,
                audio_array,
                native_first_language,
                beam_size=profile["transcribe_beam_size"],
            )
            segments_list = list(native_iter)
            native_unsan = " ".join(seg.text.strip() for seg in segments_list if seg.text and seg.text.strip())
            native_raw = sanitize_text_output(native_unsan)
            pass1_degenerate = _is_degenerate_decode(native_unsan, native_raw)
            native_script = detect_script(native_raw, allow_extended_latin=False)
            wrong_native_script = (
                native_first_language == "hi"
                and native_script in ("urdu_arabic", "tamil", "telugu", "bengali", "gujarati")
            ) or (native_first_language != "hi" and not _native_script_ok(native_first_language, native_raw))
            native_garble_hits = len(_HINDI_NATIVE_GARBLE_RE.findall(native_raw)) if native_first_language == "hi" else 0
            native_prob = float(getattr(native_info, "language_probability", top_prob) or top_prob)
            effective_prob = min(top_prob, native_prob) if spec.whisper_language else native_prob
            detected_language = native_first_language
            if native_raw and not pass1_degenerate and not wrong_native_script and native_garble_hits < 2:
                raw_transcript = native_raw
                unsanitized_raw = native_unsan
                regional_small_rescued = True
                native_first_used = True
            elif (
                native_first_language == "hi"
                and (english_decode := _clean_english_decode(model, audio_array, filename)) is not None
            ):
                if pass1_degenerate and spec.code == "auto":
                    # Whisper labels Indian-accented English as Hindi (0.986 on real recordings) and the Hindi decode
                    # then loops; the English decode is the verbatim transcript and bypasses translation as usual.
                    return _english_response(english_decode[0], filename, 0.0)
                direct_translate_attempted = True
                raw_transcript = english_decode[1]
                unsanitized_raw = english_decode[1]
                # Whisper's beam-5 translation keeps more of the meaning than the English decode of Hindi audio
                # (hindi.mp3: "small changes", "again and again"); use it unless it drops a negation the decode kept.
                tr_unsan_b5, tr_clean_b5 = _run_whisper_translate(
                    model, audio_array, "hi", beam_size=5, use_vad_params=True, no_repeat_ngram_size=3
                )
                if (
                    tr_clean_b5
                    and not _is_degenerate_decode(tr_unsan_b5, tr_clean_b5)
                    and detect_script(tr_clean_b5, allow_extended_latin=False) is None
                    and len(tr_clean_b5.split()) >= 4
                    and (_EN_NEGATION_RE.search(tr_clean_b5) or not _EN_NEGATION_RE.search(english_decode[1]))
                ):
                    raw_transcript = tr_clean_b5
                    unsanitized_raw = tr_clean_b5
                regional_small_rescued = True
                direct_translation_used = True
                unreliable_native_original = native_raw
            else:
                direct_translate_attempted = True
                # Beam 1 with a repetition guard: the unguarded pass looped on garbled real Hindi (hindi.mp3) and was
                # discarded, leaving a translation of the garbled transcript.
                tr_unsan_native_fallback, tr_clean_native_fallback = _run_whisper_translate(
                    model,
                    audio_array,
                    native_first_language,
                    beam_size=1,
                    use_vad_params=True,
                    no_repeat_ngram_size=3,
                )
                if (
                    tr_clean_native_fallback
                    and not _is_degenerate_decode(tr_unsan_native_fallback, tr_clean_native_fallback)
                    and detect_script(tr_clean_native_fallback, allow_extended_latin=False) is None
                ):
                    raw_transcript = (
                        reconcile_hindi_audio_translation(tr_clean_native_fallback, native_raw)
                        if native_first_language == "hi"
                        else tr_clean_native_fallback
                    )
                    unsanitized_raw = tr_unsan_native_fallback
                    regional_small_rescued = True
                    direct_translation_used = True

        direct_translate_language = None
        direct_translate_languages = _DIRECT_TRANSLATE_LANGUAGES
        if profile["tier"] == "small":
            direct_translate_languages = direct_translate_languages - {"hi", "ta"}
        if profile["tier"] in ("small", "medium") and profile["supports_translate"]:
            if spec.code == "hinglish":
                direct_translate_language = "hi"
            elif spec.code in direct_translate_languages:
                direct_translate_language = spec.code
            elif spec.code == "auto" and locked_lang in direct_translate_languages:
                direct_translate_language = locked_lang

        if direct_translate_language and not mms_native_used and not native_first_used and not direct_translate_attempted:
            direct_translate_attempted = True
            tr_unsan_direct, tr_clean_direct = _run_whisper_translate(
                model,
                audio_array,
                direct_translate_language,
                beam_size=profile["translate_beam_size"],
                use_vad_params=True,
            )
            speech_seconds = max(len(audio_array) / 16000.0, 1.0)
            if direct_translate_language == "mr" and len((tr_clean_direct or "").split()) / speech_seconds < 0.8:
                # Whisper sometimes collapses Marathi to one short made-up sentence ("And the design of the design."
                # for 13 s of speech). A guarded beam-3 retry returned the Romanized Marathi instead, which the text
                # translator then turned into the real brief; keep whichever output is longer.
                tr_unsan_retry, tr_clean_retry = _run_whisper_translate(
                    model, audio_array, "mr", beam_size=3, use_vad_params=True, no_repeat_ngram_size=3
                )
                if (
                    tr_clean_retry
                    and not _is_degenerate_decode(tr_unsan_retry, tr_clean_retry)
                    and len(tr_clean_retry.split()) > len((tr_clean_direct or "").split())
                ):
                    logger.info(
                        "[briefready-audio] marathi short-translation retry %r -> %r", tr_clean_direct, tr_clean_retry
                    )
                    tr_unsan_direct, tr_clean_direct = tr_unsan_retry, tr_clean_retry
            if (
                tr_clean_direct
                and not _is_degenerate_decode(tr_unsan_direct, tr_clean_direct)
                and detect_script(tr_clean_direct, allow_extended_latin=False) is None
            ):
                detected_language = direct_translate_language
                raw_transcript = tr_clean_direct
                unsanitized_raw = tr_unsan_direct
                regional_small_rescued = True
                direct_translation_used = True
                logger.info(
                    "[briefready-audio] direct-translate(%s, model=%s, prob=%.3f) raw_en=%r",
                    direct_translate_language,
                    profile["tier"],
                    effective_prob,
                    tr_clean_direct,
                )

        indic_single_pass_langs = (
            ()
            if mms_native_used or native_first_used or direct_translation_used or direct_translate_attempted
            or (is_real_primary and profile["tier"] != "base")
            or not profile["supports_translate"]
            else ("ta", "gu", "ml")
        )
        if spec.code in ("auto", "hinglish") and locked_lang in indic_single_pass_langs:
            target_m = model if (is_real_primary and profile["tier"] != "base") else _get_regional_small_model(model)
            if target_m is not None:
                use_lang = locked_lang
                use_prob = top_prob
                s_all: list[tuple[str, float]] = []
                if locked_lang == "ml" or top_prob < 0.78:
                    s_lang, s_prob, s_all = _detect_spoken_language(target_m, audio_array)
                    if s_lang in _INDIC_OR_REGIONAL_LANGS:
                        use_lang = s_lang
                        use_prob = s_prob
                    else:
                        merged_probs = list(s_all) + list(all_probs)
                        for cand_c, cand_p in sorted(merged_probs, key=lambda item: item[1], reverse=True):
                            if cand_c in _INDIC_OR_REGIONAL_LANGS:
                                use_lang = cand_c
                                use_prob = cand_p
                                break
                if use_lang == "ml":
                    for cand_c, cand_p in sorted(list(s_all) + list(all_probs), key=lambda item: item[1], reverse=True):
                        if cand_c == "ta" and cand_p >= 0.05:
                            use_lang = cand_c
                            use_prob = cand_p
                            break
                tr_unsan_s, tr_clean_s = _run_whisper_translate(
                    target_m,
                    audio_array,
                    use_lang,
                    beam_size=1,
                    use_vad_params=True,
                    no_repeat_ngram_size=3,
                )
                import re as _re

                needs_native_cross_check = (
                    (
                        use_lang == "ta"
                        and bool(
                            _re.search(
                                r"\b(?:no\s+video|can\s+i\s+finish)\b",
                                tr_clean_s or "",
                                _re.IGNORECASE,
                            )
                        )
                    )
                    or (
                        use_lang in ("hi", "ta")
                        and (not tr_clean_s or len(tr_clean_s.split()) < 4)
                    )
                )
                if needs_native_cross_check:
                    nat_iter, _ = _transcribe_with_accurate_defaults(
                        target_m, audio_array, use_lang, beam_size=1
                    )
                    nat_segs = list(nat_iter)
                    nat_raw = sanitize_text_output(
                        " ".join(s.text.strip() for s in nat_segs if s.text and s.text.strip())
                    )
                    if nat_raw and not _is_degenerate_decode(nat_raw, nat_raw) and len(nat_raw.split()) >= 4:
                        detected_language = use_lang
                        effective_prob = use_prob
                        raw_transcript = nat_raw
                        unsanitized_raw = nat_raw
                        secondary_tr = tr_clean_s or None
                        direct_indic_source = True
                        regional_small_rescued = True
                        logger.info(
                            "[briefready-audio] indic-two-check(%s, prob=%.3f) nat=%r sec_en=%r",
                            use_lang,
                            use_prob,
                            nat_raw,
                            secondary_tr,
                        )
                if (
                    not regional_small_rescued
                    and tr_clean_s
                    and not _is_degenerate_decode(tr_unsan_s, tr_clean_s)
                    and detect_script(tr_clean_s, allow_extended_latin=False) is None
                    and len(tr_clean_s.split()) >= 4
                ):
                    detected_language = use_lang
                    effective_prob = use_prob
                    raw_transcript = tr_clean_s
                    unsanitized_raw = tr_unsan_s
                    regional_small_rescued = True
                    logger.info(
                        "[briefready-audio] single-pass(%s->%s, model=%s, prob=%.3f) raw_en=%r",
                        locked_lang,
                        use_lang,
                        profile["tier"] if target_m is model else "small",
                        use_prob,
                        tr_clean_s,
                    )
                elif not regional_small_rescued:
                    logger.info(
                        "[briefready-audio] single-pass(%s->%s, prob=%.3f) skipped raw=%r",
                        locked_lang,
                        use_lang,
                        use_prob,
                        tr_clean_s,
                    )

        if not regional_small_rescued:
            segments_iter, info = _transcribe_with_accurate_defaults(
                model,
                audio_array,
                locked_lang,
                beam_size=profile["transcribe_beam_size"],
            )
            segments_list = list(segments_iter)
            unsanitized_raw = " ".join(seg.text.strip() for seg in segments_list if seg.text and seg.text.strip())
            raw_transcript = sanitize_text_output(unsanitized_raw)
            detected_language = (
                locked_lang
                or (getattr(info, "language", None) or "unknown").strip().lower()
                or "unknown"
            )
            info_prob = float(getattr(info, "language_probability", top_prob) or top_prob)
            effective_prob = min(top_prob, info_prob) if locked_lang else info_prob
            pass1_degenerate = _is_degenerate_decode(unsanitized_raw, raw_transcript)

            # Even if caller locked a specific Indic language (e.g. 'mr'), recover from Whisper single-token loops ('ॐ ॐ ॐ...')
            if spec.whisper_language is not None and pass1_degenerate and detected_language in _INDIC_OR_REGIONAL_LANGS:
                lb_iter, _ = _transcribe_with_accurate_defaults(
                    model, audio_array, detected_language, vad_filter=False, loop_break=True
                )
                lb_segs = list(lb_iter)
                lb_unsan = " ".join(seg.text.strip() for seg in lb_segs if seg.text and seg.text.strip())
                lb_raw = sanitize_text_output(lb_unsan)
                if _score_candidate(detected_language, lb_raw, lb_segs, lb_unsan) > _score_candidate(
                    detected_language, raw_transcript, segments_list, unsanitized_raw
                ):
                    segments_list = lb_segs
                    unsanitized_raw = lb_unsan
                    raw_transcript = lb_raw
                    pass1_degenerate = _is_degenerate_decode(unsanitized_raw, raw_transcript)

            skip_base_retry = (
                profile["supports_translate"]
                and detected_language in _REGIONAL_EXPECTED_SCRIPT_RE
                and effective_prob >= 0.85
                and _needs_regional_translate_rescue(raw_transcript, detected_language)
                and (profile["tier"] != "base" or _get_regional_small_model(model) is not None)
            )
            retry = (
                not skip_base_retry
                and spec.code in ("auto", "hinglish")
                and (
                    (not raw_transcript.strip() or pass1_degenerate)
                    if profile["max_retry_candidates"] == 0
                    else _needs_language_candidate_retry(
                        detected_language, effective_prob, raw_transcript, segments_list, all_probs, unsanitized_raw
                    )
                )
            )
            logger.info(
                "[briefready-audio] file=%s mode=%s detect=%s eff_prob=%.3f mean_lp=%.3f top_probs=%s retry=%s raw=%r",
                filename,
                spec.code,
                detected_language,
                effective_prob,
                _mean_logprob(segments_list),
                [(c, round(p, 4)) for c, p in all_probs[:6]],
                retry,
                raw_transcript,
            )

            if retry:
                best_score = _score_candidate(detected_language, raw_transcript, segments_list, unsanitized_raw)
                best_lang = detected_language
                best_raw = raw_transcript
                prob_map = dict(all_probs)
                candidates: list[str] = []
                # Fast-path confident Hindi/Hinglish decoder loops or severe low-logprob garble straight to translate (if supported)
                if (
                    profile["supports_translate"]
                    and detected_language == "hi"
                    and effective_prob >= 0.85
                    and (pass1_degenerate or _mean_logprob(segments_list) < -1.10)
                ):
                    tr_unsan, tr_clean = _run_whisper_translate(
                        model, audio_array, "hi", beam_size=profile["translate_beam_size"], use_vad_params=True
                    )
                    if (
                        tr_clean
                        and tr_clean.strip() != raw_transcript.strip()
                        and not _is_degenerate_decode(tr_unsan, tr_clean)
                        and detect_script(tr_clean, allow_extended_latin=False) is None
                        and len(tr_clean.split()) >= 4
                    ):
                        reconciled_en = reconcile_hindi_audio_translation(tr_clean, raw_transcript)
                        logger.info("[briefready-audio] fast hindi loop task=translate rescue raw_en=%r", reconciled_en)
                        raw_transcript = reconciled_en
                        hinglish_fast_rescued = True
                if not hinglish_fast_rescued:
                    # If initial pass was empty or returned a symbol/loop glyph, retry once with loop-break settings
                    if (pass1_degenerate or not raw_transcript.strip()) and (
                        detected_language in _INDIC_OR_REGIONAL_LANGS or profile["max_retry_candidates"] == 0
                    ):
                        for lb_vad in profile["loop_break_vads"]:
                            lb_iter, _ = _transcribe_with_accurate_defaults(
                                model,
                                audio_array,
                                detected_language,
                                vad_filter=lb_vad,
                                loop_break=True,
                                beam_size=1 if profile["tier"] != "base" else None,
                            )
                            lb_segs = list(lb_iter)
                            lb_unsan = " ".join(seg.text.strip() for seg in lb_segs if seg.text and seg.text.strip())
                            lb_raw = sanitize_text_output(lb_unsan)
                            lb_score = _score_candidate(detected_language, lb_raw, lb_segs, lb_unsan)
                            logger.info(
                                "[briefready-audio] candidate lang=%s(loop_break,vad=%s) score=%.3f (best=%.3f) raw=%r",
                                detected_language,
                                lb_vad,
                                lb_score,
                                best_score,
                                lb_raw,
                            )
                            if lb_score > best_score:
                                best_score = lb_score
                                best_lang = detected_language
                                best_raw = lb_raw
                            if not lb_vad and not _is_degenerate_decode(lb_unsan, lb_raw):
                                break

                    min_cand_prob = (
                        0.08
                        if (not pass1_degenerate and detected_language in _INDIC_OR_REGIONAL_LANGS and effective_prob >= 0.45)
                        else 0.002
                    )
                    max_cands = profile["max_retry_candidates"]
                    overflow_cands: list[str] = []
                    if max_cands > 0:
                        for c, p in sorted(all_probs, key=lambda item: item[1], reverse=True):
                            mapped = c if c in _NON_ENGLISH_CANDIDATE_LANGS else _LANG_PROXY_TO_CANDIDATE.get(c)
                            if mapped and p >= min_cand_prob and mapped not in candidates and mapped not in overflow_cands:
                                if len(candidates) < max_cands:
                                    candidates.append(mapped)
                                elif len(overflow_cands) < 1:
                                    overflow_cands.append(mapped)
                        if not any(c in ("es", "fr", "zh") for c in candidates) and (
                            pass1_degenerate or detected_language not in _INDIC_OR_REGIONAL_LANGS or effective_prob < 0.45
                        ):
                            for fallback_c in sorted(("mr", "hi"), key=lambda c: prob_map.get(c, 0.0), reverse=True):
                                if fallback_c not in candidates and fallback_c not in overflow_cands:
                                    if len(candidates) < max_cands:
                                        candidates.append(fallback_c)
                                    elif len(overflow_cands) < 1:
                                        overflow_cands.append(fallback_c)

                    def _run_cand(cand_lang: str) -> None:
                        nonlocal best_score, best_lang, best_raw
                        if (cand_lang == best_lang and not best_raw) or cand_lang == detected_language:
                            return
                        c_iter, _ = _transcribe_with_accurate_defaults(
                            model,
                            audio_array,
                            cand_lang,
                            beam_size=1 if profile["tier"] != "base" else None,
                        )
                        c_segs = list(c_iter)
                        c_unsan = " ".join(seg.text.strip() for seg in c_segs if seg.text and seg.text.strip())
                        c_raw = sanitize_text_output(c_unsan)
                        c_score = _score_candidate(cand_lang, c_raw, c_segs, c_unsan)
                        if _is_degenerate_decode(c_unsan, c_raw):
                            logger.info(
                                "[briefready-audio] candidate lang=%s rejected_degenerate score=%.3f (best=%.3f) raw=%r",
                                cand_lang,
                                c_score,
                                best_score,
                                c_raw,
                            )
                            return
                        logger.info(
                            "[briefready-audio] candidate lang=%s score=%.3f (best=%.3f) raw=%r",
                            cand_lang,
                            c_score,
                            best_score,
                            c_raw,
                        )
                        if c_score > best_score:
                            best_score = c_score
                            best_lang = cand_lang
                            best_raw = c_raw

                    for cand_lang in candidates:
                        _run_cand(cand_lang)
                    # Escalate at most once when cand_1 failed to beat Pass 1 or Indic hi/mr ambiguity remains
                    if overflow_cands and (
                        best_lang == detected_language
                        or (best_lang == "hi" and "mr" in overflow_cands and prob_map.get("mr", 0.0) >= 0.08)
                    ):
                        _run_cand(overflow_cands[0])
                    detected_language = best_lang
                    raw_transcript = best_raw

        effective_source = (
            detected_language
            if spec.code in ("auto", "hinglish") and detected_language in SUPPORTED_LANGUAGES
            else spec.code
        )

        source_for_ui = unsanitized_raw if (hinglish_fast_rescued or direct_indic_source) else raw_transcript
        if unreliable_native_original:
            # Keep what Whisper heard in Hindi as the original, but say it was too garbled to translate from.
            source_for_ui = unreliable_native_original
        if direct_translation_used:
            effective_source = detected_language
        elif native_first_used or mms_native_used:
            effective_source = detected_language
        elif direct_indic_source:
            effective_source = detected_language if detected_language in SUPPORTED_LANGUAGES else "auto"
        elif regional_small_rescued or hinglish_fast_rescued:
            effective_source = "auto"
        elif (
            not direct_translation_used
            and profile["supports_translate"]
            and spec.code in ("auto", "hinglish")
            and _needs_hinglish_small_translate(raw_transcript, segments_list, detected_language)
        ):
            small_h = _get_regional_small_model(model)
            if small_h is not None:
                tr_unsan, tr_clean = _run_whisper_translate(
                    small_h, audio_array, "hi", beam_size=2, use_vad_params=True, no_repeat_ngram_size=3
                )
            else:
                tr_unsan, tr_clean = _run_whisper_translate(
                    model, audio_array, "hi", beam_size=profile["translate_beam_size"], use_vad_params=True
                )
            if (
                tr_clean
                and not _is_degenerate_decode(tr_unsan, tr_clean)
                and detect_script(tr_clean, allow_extended_latin=False) is None
                and len(tr_clean.split()) >= 4
            ):
                reconciled_en = reconcile_hindi_audio_translation(tr_clean, source_for_ui)
                logger.info(
                    "[briefready-audio] hinglish(model=%s) task=translate rescue raw_en=%r",
                    "small" if small_h is not None else profile["tier"],
                    reconciled_en,
                )
                raw_transcript = reconciled_en
                effective_source = "auto"
        elif (
            not direct_translation_used
            and profile["supports_translate"]
            and spec.code in ("auto", "hinglish")
            and _should_whisper_translate_hindi_audio(raw_transcript, segments_list, pass1_degenerate, detected_language)
        ):
            tr_unsan, tr_clean = _run_whisper_translate(
                model, audio_array, "hi", beam_size=profile["translate_beam_size"], use_vad_params=True
            )
            if (
                tr_clean
                and tr_clean.strip() != raw_transcript.strip()
                and not _is_degenerate_decode(tr_unsan, tr_clean)
                and detect_script(tr_clean, allow_extended_latin=False) is None
                and len(tr_clean.split()) >= 4
            ):
                reconciled_en = reconcile_hindi_audio_translation(tr_clean, source_for_ui)
                logger.info("[briefready-audio] hindi task=translate rescue raw_en=%r", reconciled_en)
                raw_transcript = reconciled_en
                effective_source = "auto"
        elif (
            not direct_translation_used
            and profile["supports_translate"]
            and spec.code in ("auto", "hinglish")
            and _needs_regional_translate_rescue(raw_transcript, detected_language)
        ):
            rescue_model = _get_regional_small_model(model) or model
            tr_unsan, tr_clean = _run_whisper_translate(
                rescue_model,
                audio_array,
                detected_language,
                beam_size=1 if rescue_model is not model else 2,
                no_repeat_ngram_size=3,
            )
            if (
                tr_clean
                and not _is_degenerate_decode(tr_unsan, tr_clean)
                and detect_script(tr_clean, allow_extended_latin=False) is None
                and len(tr_clean.split()) >= 4
            ):
                logger.info(
                    "[briefready-audio] regional(%s, model=%s) task=translate rescue raw_en=%r",
                    detected_language,
                    "small" if rescue_model is not model else get_configured_whisper_model_name(),
                    tr_clean,
                )
                raw_transcript = tr_clean
                effective_source = "auto"

        hindi_whisper_english = None
        if (
            native_first_used
            and detected_language == "hi"
            and profile["supports_translate"]
            and not secondary_tr
            and raw_transcript.strip() == source_for_ui.strip()
        ):
            # Whisper small often mishears Hindi words in Devanagari ("बिसन्स" for business) and a text translator then
            # translates the mistakes; Whisper's own translation works from the audio. On the real Hindi/Hinglish
            # recordings it kept 32/33 checked facts against 13/33 for Google on the Devanagari transcript.
            # Beam 5: on hindi.mp3 beam 1 dropped "small changes" and the tight-budget clause that beam 5 kept (+~2 s).
            tr_unsan_hi, tr_clean_hi = _run_whisper_translate(
                model, audio_array, "hi", beam_size=5, use_vad_params=True, no_repeat_ngram_size=3
            )
            if (
                tr_clean_hi
                and not _is_degenerate_decode(tr_unsan_hi, tr_clean_hi)
                and detect_script(tr_clean_hi, allow_extended_latin=False) is None
                and len(tr_clean_hi.split()) >= 4
            ):
                hindi_whisper_english = sanitize_text_output(reconcile_hindi_audio_translation(tr_clean_hi, source_for_ui))
        if hindi_whisper_english:
            cleaned = {
                "translated_text": hindi_whisper_english,
                "translation_applied": True,
                "verification_method": "whisper_translate",
            }
        else:
            cleaned = translate_to_clean_english(
                raw_transcript,
                source_lang=effective_source,
                input_mode="audio",
                secondary_translation=secondary_tr,
                low_confidence=(effective_prob < 0.78 or _mean_logprob(segments_list) < -0.55),
            )
        if (
            hindi_whisper_english is None
            and profile["supports_translate"]
            and not secondary_tr
            and spec.code in ("auto", "hinglish")
            and effective_source in ("hi", "mr", "ta", "gu")
            and raw_transcript.strip() == source_for_ui.strip()
            and needs_translation_cross_check(
                raw_transcript,
                cleaned["translated_text"],
                low_confidence=(effective_prob < 0.78 or _mean_logprob(segments_list) < -0.55),
            )
        ):
            tr_unsan_cc, tr_clean_cc = _run_whisper_translate(
                model,
                audio_array,
                effective_source,
                beam_size=1,
                use_vad_params=True,
                no_repeat_ngram_size=3,
            )
            if (
                tr_clean_cc
                and not _is_degenerate_decode(tr_unsan_cc, tr_clean_cc)
                and detect_script(tr_clean_cc, allow_extended_latin=False) is None
                and len(tr_clean_cc.split()) >= 4
            ):
                sec_candidate = (
                    reconcile_hindi_audio_translation(tr_clean_cc, source_for_ui)
                    if effective_source == "hi"
                    else tr_clean_cc
                )
                logger.info(
                    "[briefready-audio] check2-fallback(%s) google=%r whisper_tr=%r",
                    effective_source,
                    cleaned["translated_text"],
                    sec_candidate,
                )
                if _audio_translation_covers_more(sec_candidate, cleaned["translated_text"]):
                    # The native transcript lost part of the speech (hinglish.mp3 dropped its last two sentences);
                    # Whisper translated the audio itself, so its version is the complete one.
                    cleaned = {
                        **cleaned,
                        "translated_text": sec_candidate,
                        "translation_applied": True,
                        "verification_method": "cross_check_audio_coverage",
                    }
                elif _mean_logprob(segments_list) < -0.75:
                    cleaned = {
                        **cleaned,
                        "translated_text": sec_candidate,
                        "translation_applied": True,
                        "verification_method": "cross_check",
                    }
                else:
                    cleaned = translate_to_clean_english(
                        raw_transcript,
                        source_lang=effective_source,
                        input_mode="audio",
                        secondary_translation=sec_candidate,
                        low_confidence=True,
                    )
        if (
            native_first_used
            and effective_source in _NATIVE_THEN_TEXT_TRANSLATE_LANGUAGES
            and _needs_further_translation(cleaned["translated_text"])
        ):
            # Every text translator failed (offline or timed out): fall back to Whisper's own translation and keep
            # the native transcript as the original.
            tr_unsan_fb, tr_clean_fb = _run_whisper_translate(
                model, audio_array, effective_source, beam_size=profile["translate_beam_size"], use_vad_params=True
            )
            if tr_clean_fb and not _is_degenerate_decode(tr_unsan_fb, tr_clean_fb) and not _needs_further_translation(tr_clean_fb):
                cleaned = {**cleaned, "translated_text": tr_clean_fb, "translation_applied": True, "verification_method": "whisper_translate_fallback"}
        translation_applied = bool(
            direct_translation_used
            or cleaned["translation_applied"]
            or raw_transcript.strip() != source_for_ui.strip()
        )
        verification_method = cleaned.get("verification_method", "primary_only")
        logger.info(
            "[briefready-audio] final detected=%s source=%s verify=%s translation_applied=%s transcript=%r",
            detected_language,
            effective_source,
            verification_method,
            translation_applied,
            cleaned["translated_text"],
        )
        quality_flags = _translation_quality_flags(source_for_ui, cleaned["translated_text"])
        if unreliable_native_original or _native_transcript_untranslatable(source_for_ui, cleaned["translated_text"], detected_language):
            quality_flags.insert(0, "source_transcript_unreliable")
        if quality_flags:
            logger.info("[briefready-audio] file=%s quality_flags=%s", filename, quality_flags)
        return {
            "transcript": cleaned["translated_text"],
            "original_text": source_for_ui,
            "original_transcript": source_for_ui,
            "detected_language": detected_language,
            "translation_applied": translation_applied,
            "verification_method": verification_method,
            "quality_flags": quality_flags,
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
