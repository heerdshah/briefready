"""Standalone verification tests for BriefReady audio_service."""

from __future__ import annotations

import io
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import wave

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from audio_service.app import app  # noqa: E402
from audio_service.decoder import load_audio_float32  # noqa: E402


def _asgi_request(
    method: str,
    path: str,
    raw_body: bytes = b"",
    headers: list[tuple[bytes, bytes]] | None = None,
) -> SimpleNamespace:
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": path,
        "raw_path": path.encode("ascii"),
        "query_string": b"",
        "headers": headers or [],
        "client": ("127.0.0.1", 0),
        "server": ("test", 80),
    }
    sent = False
    messages: list[dict] = []

    async def receive() -> dict:
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": raw_body, "more_body": False}
        return {"type": "http.disconnect"}

    async def send(msg: dict) -> None:
        messages.append(msg)

    coro = app(scope, receive, send)
    while True:
        try:
            coro.send(None)
        except StopIteration:
            break

    status_code = next(m["status"] for m in messages if m["type"] == "http.response.start")
    body_bytes = b"".join(m.get("body", b"") for m in messages if m["type"] == "http.response.body")
    text = body_bytes.decode("utf-8")
    return SimpleNamespace(status_code=status_code, text=text, json=lambda: json.loads(text))


def _asgi_upload(path: str, filename: str, content: bytes, language: str = "auto") -> SimpleNamespace:
    boundary = "----BriefReadyAudioBoundary"
    body = (
        (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="language"\r\n\r\n'
            f"{language}\r\n"
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'
            f"Content-Type: audio/webm\r\n\r\n"
        ).encode("utf-8")
        + content
        + f"\r\n--{boundary}--\r\n".encode("utf-8")
    )
    headers = [
        (b"content-type", f"multipart/form-data; boundary={boundary}".encode("ascii")),
        (b"content-length", str(len(body)).encode("ascii")),
    ]
    return _asgi_request("POST", path, raw_body=body, headers=headers)


class AudioServiceTests(unittest.TestCase):
    def test_health_and_recorder_page(self) -> None:
        health = _asgi_request("GET", "/api/audio/health")
        self.assertEqual(health.status_code, 200)
        self.assertEqual(health.json()["status"], "ok")

        page = _asgi_request("GET", "/audio")
        self.assertEqual(page.status_code, 200)
        self.assertIn("MediaRecorder", page.text)
        self.assertIn("/api/audio/transcribe", page.text)

    def test_wav_decode_and_transcribe_endpoint(self) -> None:
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(2)
            wf.setsampwidth(2)
            wf.setframerate(44100)
            samples = (np.sin(np.linspace(0, 40, 4410 * 2)) * 12000).astype("<i2")
            wf.writeframes(samples.tobytes())
        wav_bytes = buf.getvalue()

        calls: list[tuple[object, object, object, object]] = []

        class _FakeWhisper:
            def transcribe(
                self,
                audio_input,
                task: str = "transcribe",
                language=None,
                vad_filter: bool = True,
                initial_prompt: str = "",
            ):
                calls.append((audio_input, task, language, initial_prompt))
                return (
                    [SimpleNamespace(text="Need an ecommerce website by Friday.")],
                    SimpleNamespace(language=language or "hi"),
                )

        with patch("audio_service.router.get_whisper_model", return_value=_FakeWhisper()):
            res = _asgi_upload("/api/audio/transcribe", "sample.wav", wav_bytes, language="auto")
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.json()["transcript"], "Need an ecommerce website by Friday.")
            arr, task_auto, lang_auto, prompt = calls[0]
            self.assertEqual(task_auto, "translate")
            self.assertIsNone(lang_auto)
            self.assertIn("English", prompt)
            self.assertIsInstance(arr, np.ndarray)
            self.assertEqual(arr.dtype, np.float32)
            self.assertEqual(arr.ndim, 1)
            self.assertAlmostEqual(len(arr), 1600, delta=20)

            res_en = _asgi_upload("/api/audio/transcribe", "sample.wav", wav_bytes, language="en")
            self.assertEqual(res_en.status_code, 200)
            self.assertEqual(calls[1][1], "transcribe")
            self.assertEqual(calls[1][2], "en")

            res_hi = _asgi_upload("/api/audio/transcribe", "sample.wav", wav_bytes, language="hi")
            self.assertEqual(res_hi.status_code, 200)
            self.assertEqual(calls[2][1], "translate")
            self.assertEqual(calls[2][2], "hi")

        # Safety net: Urdu script or leftover Hinglish gets translated to English via GoogleTranslator
        class _UrduWhisper:
            def transcribe(self, audio_input, task="translate", language=None, vad_filter: bool = True, initial_prompt: str = ""):
                return (
                    [SimpleNamespace(text="مجھے انٹرنشپ کے لیے ایک پروفیشنل ریزیوم بنوانا ہے۔")],
                    SimpleNamespace(language="ur"),
                )

        class _LeftoverHinglishWhisper:
            def transcribe(self, audio_input, task="translate", language=None, vad_filter: bool = True, initial_prompt: str = ""):
                return (
                    [SimpleNamespace(text="Hai mujhe instagram page ke liye 5 creative post design karwani hai chargis kya hoonge")],
                    SimpleNamespace(language="hi"),
                )

        class _FakeGoogleTranslator:
            def __init__(self, source: str = "auto", target: str = "en") -> None:
                assert source == "auto"
                assert target == "en"

            def translate(self, text: str) -> str:
                if "مجھے" in text:
                    return "I want to get a professional resume made for internships."
                return "Hi, I need 5 creative post designs for my Instagram page. What will the charges be?"

        with (
            patch("audio_service.router.get_whisper_model", return_value=_UrduWhisper()),
            patch("audio_service.router.GoogleTranslator", _FakeGoogleTranslator),
        ):
            res_urdu = _asgi_upload("/api/audio/transcribe", "urdu.wav", wav_bytes, language="hi")
            self.assertEqual(res_urdu.status_code, 200)
            self.assertEqual(
                res_urdu.json()["transcript"],
                "I want to get a professional resume made for internships.",
            )

        with (
            patch("audio_service.router.get_whisper_model", return_value=_LeftoverHinglishWhisper()),
            patch("audio_service.router.GoogleTranslator", _FakeGoogleTranslator),
        ):
            res_hinglish = _asgi_upload("/api/audio/transcribe", "hinglish.wav", wav_bytes, language="auto")
            self.assertEqual(res_hinglish.status_code, 200)
            self.assertEqual(
                res_hinglish.json()["transcript"],
                "Hi, I need 5 creative post designs for my Instagram page. What will the charges be?",
            )

    def test_validation_and_error_handling(self) -> None:
        bad_ext = _asgi_upload("/api/audio/transcribe", "notes.txt", b"not audio")
        self.assertEqual(bad_ext.status_code, 400)

        empty_file = _asgi_upload("/api/audio/transcribe", "empty.wav", b"")
        self.assertEqual(empty_file.status_code, 400)

        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(16000)
            wf.writeframes(np.zeros(1600, dtype="<i2").tobytes())

        class _FailingWhisper:
            def transcribe(self, audio_input, task="translate", language=None, vad_filter: bool = True, initial_prompt: str = ""):
                raise RuntimeError("simulated model error")

        with (
            patch("audio_service.router.get_whisper_model", return_value=_FailingWhisper()),
            patch("audio_service.router.traceback.print_exc") as mock_tb,
        ):
            err = _asgi_upload("/api/audio/transcribe", "ok.wav", buf.getvalue())
            self.assertEqual(err.status_code, 500)
            self.assertEqual(err.json()["detail"], "Transcription error: simulated model error")
            mock_tb.assert_called_once()

    def test_pyav_fallback_without_metadata_errors(self) -> None:
        with patch("audio_service.decoder.find_ffmpeg_binary", return_value=None):
            with tempfile.NamedTemporaryFile(delete=False, suffix=".ogg") as tmp_ogg:
                tmp_path = tmp_ogg.name
            try:
                import av  # type: ignore

                with av.open(tmp_path, mode="w") as container:
                    stream = container.add_stream("libopus", rate=48000)
                    frame = av.AudioFrame(format="s16", layout="mono", samples=960)
                    frame.sample_rate = 48000
                    frame.planes[0].update(bytes(960 * 2))
                    for pkt in stream.encode(frame):
                        container.mux(pkt)
                    for pkt in stream.encode(None):
                        container.mux(pkt)

                arr = load_audio_float32(tmp_path)
                self.assertIsInstance(arr, np.ndarray)
                self.assertEqual(arr.dtype, np.float32)
                self.assertEqual(arr.ndim, 1)
                self.assertGreater(arr.size, 0)
            finally:
                Path(tmp_path).unlink(missing_ok=True)


if __name__ == "__main__":
    unittest.main()
