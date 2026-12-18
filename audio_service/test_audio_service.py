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

    # a real event loop: sync endpoints (/translate) run in FastAPI's worker threadpool, which needs one
    import asyncio

    asyncio.run(app(scope, receive, send))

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


SUPPORTED_LANGUAGE_CODES = {"auto", "en", "hinglish", "hi", "mr", "ta", "gu", "es", "fr", "zh"}


class AudioServiceTests(unittest.TestCase):
    def setUp(self) -> None:
        from audio_service import translator as _tr

        _tr._REMOTE_CACHE.clear()  # remote-translator answers are cached per process; tests mock them per test
        # these tests exercise the full multi-pass pipeline; the single-pass route has FastSinglePassTests
        env = patch.dict("os.environ", {"BRIEFREADY_FAST_AUDIO": "0"})
        env.start()
        self.addCleanup(env.stop)

    def test_health_and_recorder_page(self) -> None:
        health = _asgi_request("GET", "/api/audio/health")
        self.assertEqual(health.status_code, 200)
        self.assertEqual(health.json()["status"], "ok")

        langs = _asgi_request("GET", "/api/audio/languages")
        self.assertEqual(langs.status_code, 200)
        codes = {item["code"] for item in langs.json()["languages"]}
        self.assertEqual(codes, {"auto", "en", "hinglish", "hi", "mr", "ta", "gu", "es", "fr", "zh"})
        self.assertFalse({"bn", "te", "ur"} & codes)

        page = _asgi_request("GET", "/audio")
        self.assertEqual(page.status_code, 200)
        self.assertIn("MediaRecorder", page.text)
        self.assertIn("/api/audio/transcribe", page.text)

        spa = _asgi_request("GET", "/")
        self.assertEqual(spa.status_code, 200)
        self.assertIn("<div id=\"root\"></div>", spa.text)

        fav = _asgi_request("GET", "/favicon.svg")
        self.assertEqual(fav.status_code, 200)

    def test_wav_decode_and_transcribe_endpoint(self) -> None:
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(2)
            wf.setsampwidth(2)
            wf.setframerate(44100)
            samples = (np.sin(np.linspace(0, 40, 4410 * 2)) * 12000).astype("<i2")
            wf.writeframes(samples.tobytes())
        wav_bytes = buf.getvalue()

        calls: list[tuple[object, object, object, object, object]] = []

        class _FakeWhisper:
            def transcribe(
                self,
                audio_input,
                task: str = "transcribe",
                language=None,
                vad_filter: bool = True,
                condition_on_previous_text: bool = True,
                initial_prompt: str | None = "",
            ):
                calls.append((audio_input, task, language, condition_on_previous_text, initial_prompt))
                return (
                    [SimpleNamespace(text="Need an ecommerce website by Friday.")],
                    SimpleNamespace(language=language or "hi"),
                )

        with patch("audio_service.router.get_whisper_model", return_value=_FakeWhisper()):
            res = _asgi_upload("/api/audio/transcribe", "sample.wav", wav_bytes, language="auto")
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.json()["transcript"], "Need an ecommerce website by Friday.")
            arr, task_auto, lang_auto, cond_prev, prompt = calls[0]
            self.assertEqual(task_auto, "transcribe")
            self.assertIsNone(lang_auto)
            self.assertIs(cond_prev, False)
            self.assertFalse(prompt)
            self.assertEqual(res.json()["original_text"], "Need an ecommerce website by Friday.")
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
            self.assertEqual(calls[2][1], "transcribe")
            self.assertEqual(calls[2][2], "hi")

            res_mr = _asgi_upload("/api/audio/transcribe", "sample.wav", wav_bytes, language="mr")
            self.assertEqual(res_mr.status_code, 200)
            self.assertEqual(calls[-1][1], "translate")
            self.assertEqual(calls[-1][2], "mr")

        # Safety net: Urdu script or leftover Hinglish gets translated to English via translator.GoogleTranslator
        class _UrduWhisper:
            def transcribe(
                self,
                audio_input,
                task="translate",
                language=None,
                vad_filter: bool = True,
                condition_on_previous_text: bool = False,
                initial_prompt=None,
            ):
                return (
                    [SimpleNamespace(text="مجھے انٹرنشپ کے لیے ایک پروفیشنل ریزیوم بنوانا ہے۔")],
                    SimpleNamespace(language="ur"),
                )

        class _LeftoverHinglishWhisper:
            def transcribe(
                self,
                audio_input,
                task="translate",
                language=None,
                vad_filter: bool = True,
                condition_on_previous_text: bool = False,
                initial_prompt=None,
            ):
                return (
                    [SimpleNamespace(text="Hai mujhe instagram page ke liye 5 creative post design karwani hai chargis kya hoonge")],
                    SimpleNamespace(language="hi"),
                )

        class _FakeGoogleTranslator:
            def __init__(self, source: str = "auto", target: str = "en") -> None:
                self.source = source
                assert target == "en"

            def translate(self, text: str) -> str:
                if "مجھے" in text:
                    return "I want to get a professional resume made for internships."
                if "இணையதளம்" in text:
                    return "I need a website."
                return (
                    "Hi, I need 5 creative post designs for my Instagram page. "
                    + (text[text.find("999001999") : text.find("999001999") + 9] if "999001999" in text else "What will the charges be?")
                )

        with (
            patch("audio_service.router.get_whisper_model", return_value=_UrduWhisper()),
            patch("audio_service.translator.GoogleTranslator", _FakeGoogleTranslator),
        ):
            res_urdu = _asgi_upload("/api/audio/transcribe", "urdu.wav", wav_bytes, language="hi")
            self.assertEqual(res_urdu.status_code, 200)
            self.assertEqual(
                res_urdu.json()["transcript"],
                "I want to get a professional resume made for internships.",
            )

        with (
            patch("audio_service.router.get_whisper_model", return_value=_LeftoverHinglishWhisper()),
            patch("audio_service.translator.GoogleTranslator", _FakeGoogleTranslator),
        ):
            res_hinglish = _asgi_upload("/api/audio/transcribe", "hinglish.wav", wav_bytes, language="auto")
            self.assertEqual(res_hinglish.status_code, 200)
            self.assertEqual(
                res_hinglish.json()["transcript"],
                "Hi, I need 5 creative post designs for my Instagram page. What will the charges be?",
            )

    def test_shared_text_translate_endpoint(self) -> None:
        class _FakeGoogleTranslator:
            def __init__(self, source: str = "auto", target: str = "en") -> None:
                self.source = source
                assert target == "en"

            def translate(self, text: str) -> str:
                if "இணையதளம்" in text:
                    return "I need a website."
                return "I need a modern website quickly, budget is " + text[text.find("999001999") : text.find("999001999") + 9]

        with patch("audio_service.translator.GoogleTranslator", _FakeGoogleTranslator):
            # Typed Hinglish with masked PII preserves [PRICE_1] and original_text
            hinglish_payload = json.dumps({
                "text": "Bhai ekdum modern website chahiye, jaldi chahiye, budget [PRICE_1] hai.",
                "source_language": "auto",
            }).encode("utf-8")
            res = _asgi_request(
                "POST",
                "/api/audio/translate",
                raw_body=hinglish_payload,
                headers=[(b"content-type", b"application/json")],
            )
            self.assertEqual(res.status_code, 200)
            body = res.json()
            self.assertTrue(body["translation_applied"])
            self.assertEqual(body["detected_script"], "roman_hinglish")
            self.assertIn("[PRICE_1]", body["translated_text"])
            self.assertIn("Bhai ekdum modern website chahiye", body["original_text"])

            # Tamil script test
            ta_payload = json.dumps({
                "text": "எனக்கு ஒரு இணையதளம் வேண்டும்",
                "source_language": "ta",
            }).encode("utf-8")
            res_ta = _asgi_request(
                "POST",
                "/api/audio/translate",
                raw_body=ta_payload,
                headers=[(b"content-type", b"application/json")],
            )
            self.assertEqual(res_ta.status_code, 200)
            self.assertEqual(res_ta.json()["detected_script"], "tamil")
            self.assertEqual(res_ta.json()["translated_text"], "I need a website.")

            # Pure English skips translation
            en_payload = json.dumps({
                "text": "Build an ecommerce website under 5 pages.",
                "source_language": "en",
            }).encode("utf-8")
            res_en = _asgi_request(
                "POST",
                "/api/audio/translate",
                raw_body=en_payload,
                headers=[(b"content-type", b"application/json")],
            )
            self.assertEqual(res_en.status_code, 200)
            self.assertFalse(res_en.json()["translation_applied"])

    def test_typed_hindi_hinglish_english_and_mixed_translation(self) -> None:
        calls: list[tuple[str, str]] = []

        class _RecordingGoogle:
            def __init__(self, source="auto", target="en"):
                self.source = source

            def translate(self, text: str) -> str:
                calls.append((self.source, text))
                if "Instagram posts" in text and "तुमने" in text:
                    return "The Instagram posts you sent are generally good. They just feel a little too formal. Our brand is fun and relatable. Keep the colours the same."
                if "मुझे एक वेबसाइट" in text:
                    return "I need a website, but do not add flashy animations."
                if "Instagram" in text and "15k" in text:
                    return "Keep the Instagram posts the same. The budget is 15k; do not add animations."
                raise AssertionError(f"Unexpected translation input: {text}")

        def request(text: str, source_language: str = "auto") -> dict:
            body = json.dumps({"text": text, "source_language": source_language, "input_mode": "typed"}, ensure_ascii=False).encode("utf-8")
            response = _asgi_request(
                "POST",
                "/api/audio/translate",
                raw_body=body,
                headers=[(b"content-type", b"application/json")],
            )
            self.assertEqual(response.status_code, 200)
            return response.json()

        hinglish_text = "Yaar, jo Instagram posts tumne bheje the na, overall achhe hain. Bas thode zyada formal lag rahe hain. Hamara brand thoda fun aur relatable hai. Aur colours same rakhna."
        hindi_text = "मुझे एक वेबसाइट चाहिए, लेकिन flashy animations मत जोड़ना।"
        mixed_text = "Yaar, keep the Instagram posts same. Budget 15k hi rakhna, animations mat add karna."
        english_text = "Please keep the colours the same and do not add animations."

        with (
            patch("audio_service.translator.GoogleTranslator", _RecordingGoogle),
            patch("audio_service.translator._try_llm_translate", return_value=None),
            patch("audio_service.translator._try_llm_verify_translation", return_value=None),
            patch("audio_service.translator._try_mymemory_translate", return_value=None),
            patch("audio_service.translator._try_google_gtx_translate", return_value=None),
        ):
            hinglish = request(hinglish_text)
            hindi = request(hindi_text, "hi")
            mixed = request(mixed_text)
            english = request(english_text)

        self.assertEqual(hinglish["detected_script"], "roman_hinglish")
        self.assertEqual(hinglish["translated_text"], "The Instagram posts you sent are generally good. They just feel a little too formal. Our brand is fun and relatable. Keep the colours the same.")
        self.assertEqual(hinglish["original_text"], hinglish_text)
        self.assertEqual(hindi["detected_script"], "devanagari")
        self.assertEqual(hindi["translated_text"], "I need a website, but do not add flashy animations.")
        self.assertEqual(hindi["original_text"], hindi_text)
        self.assertEqual(mixed["detected_script"], "roman_hinglish")
        self.assertIn("Instagram", calls[2][1])
        self.assertIn("15k", calls[2][1])
        self.assertIn("मत", calls[2][1])
        self.assertIn("do not add animations", mixed["translated_text"])
        self.assertFalse(english["translation_applied"])
        self.assertEqual(english["translated_text"], english_text)
        self.assertEqual(len(calls), 3)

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
            def transcribe(
                self,
                audio_input,
                task="translate",
                language=None,
                vad_filter: bool = True,
                condition_on_previous_text: bool = False,
                initial_prompt=None,
            ):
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

    def test_youtube_hinglish_clean_translation(self) -> None:
        from audio_service.translator import SUPPORTED_LANGUAGES, translate_to_clean_english

        for lang_code in ("auto", "en", "hinglish", "hi", "mr", "ta", "gu"):
            self.assertIn(lang_code, SUPPORTED_LANGUAGES)
        for removed_code in ("te", "bn", "ur"):
            self.assertNotIn(removed_code, SUPPORTED_LANGUAGES)

        sample = (
            "Mujhe apne YouTube channel ke liye videos edit karwani hain. "
            "Thode smooth transitions, subtitles aur engaging effects chahiye. "
            "Main raw footage provide kar dunga. Per video kitna charge karoge?"
        )

        # 1) Offline / rate-limited GoogleTranslator falls back cleanly to grammar-aware English
        class _BrokenTranslator:
            def __init__(self, source: str = "auto", target: str = "en") -> None:
                pass

            def translate(self, text: str) -> str:
                raise ConnectionError("offline")

        with patch("audio_service.translator.GoogleTranslator", _BrokenTranslator):
            res_offline = translate_to_clean_english(sample, source_lang="auto")

        self.assertTrue(res_offline["translation_applied"])
        self.assertEqual(res_offline["original_text"], sample)
        self.assertEqual(res_offline["detected_script"], "roman_hinglish")
        en = res_offline["translated_text"].lower()
        self.assertIn("youtube channel", en)
        self.assertIn("smooth transitions", en)
        self.assertIn("subtitles", en)
        self.assertIn("raw footage", en)
        self.assertIn("charge", en)
        for leftover in ("karwani", "chahiye", "dunga", "kitna", "karoge", "mujhe"):
            self.assertNotIn(leftover, en)

        # 2) Online path passes Devanagari-transliterated Hinglish + preserved English nouns to GoogleTranslator
        captured_sources: list[tuple[str, str]] = []

        class _RecordingTranslator:
            def __init__(self, source: str = "auto", target: str = "en") -> None:
                self.source = source

            def translate(self, text: str) -> str:
                captured_sources.append((self.source, text))
                return (
                    "I want to get videos edited for my YouTube channel. "
                    "I need smooth transitions, subtitles, and engaging effects. "
                    "I will provide the raw footage. How much will you charge per video?"
                )

        with patch("audio_service.translator.GoogleTranslator", _RecordingTranslator):
            res_online = translate_to_clean_english(sample, source_lang="hinglish")

        self.assertEqual(res_online["original_text"], sample)
        self.assertTrue(res_online["translation_applied"])
        self.assertIn("I will provide the raw footage.", res_online["translated_text"])
        self.assertTrue(captured_sources)
        self.assertEqual(captured_sources[0][0], "hi")
        self.assertIn("YouTube channel", captured_sources[0][1])

        # 3) Portfolio Hinglish prompt (with "banwani hai", "main bhej dunga", "Budget around 15k hai, par pehle ... kal shaam ko")
        portfolio_sample = (
            "Mujhe ek 5-page portfolio website banwani hai, clean and modern look. "
            "Figma design main bhej dunga. "
            "Budget around [PRICE_1] hai, par pehle ek sample call kar lete hain kal shaam ko."
        )
        with patch("audio_service.translator.GoogleTranslator", _BrokenTranslator):
            res_port = translate_to_clean_english(portfolio_sample, source_lang="auto")
        self.assertTrue(res_port["translation_applied"])
        port_en = res_port["translated_text"]
        self.assertIn("5-page portfolio website built", port_en)
        self.assertIn("I will send the Figma design", port_en)
        self.assertIn("budget is around [price_1]", port_en.lower())
        self.assertIn("tomorrow evening", port_en.lower())
        for leftover in ("mujhe", "banwani", "bhej", "dunga", "pehle", "lete", "shaam", "kal"):
            self.assertNotIn(leftover, port_en.lower())
        self.assertNotIn("with a i need", port_en.lower())

        # 4) Devanagari restaurant prompt: falls back to MyMemory when Google rate-limits, and offline glossary when both fail
        devanagari_sample = (
            "हमें अपने रेस्टोरेंट के लिए एक सिंपल मेन्यू और टेबल बुकिंग पेज चाहिए। "
            "फोटो हम देंगे, लेकिन अभी कोई पेमेंट एडवांस नहीं करेंगे जब तक डेमो न दिखे।"
        )

        class _FakeMyMemory:
            def __init__(self, source: str = "hi-IN", target: str = "en-US") -> None:
                pass

            def translate(self, text: str) -> str:
                return (
                    "We need a simple menu and table booking page for our restaurant. "
                    "We will provide the photos, but we will not make any advance payment until we see the demo."
                )

        class _BrokenMyMemory:
            def __init__(self, source: str = "hi-IN", target: str = "en-US") -> None:
                pass

            def translate(self, text: str) -> str:
                raise ConnectionError("offline")

        with (
            patch("audio_service.translator.GoogleTranslator", _BrokenTranslator),
            patch("audio_service.translator.MyMemoryTranslator", _FakeMyMemory),
        ):
            res_dev_mm = translate_to_clean_english(devanagari_sample, source_lang="auto")
        self.assertTrue(res_dev_mm["translation_applied"])
        self.assertEqual(res_dev_mm["detected_script"], "devanagari")
        self.assertEqual(res_dev_mm["original_text"], devanagari_sample)
        self.assertIn("table booking page", res_dev_mm["translated_text"].lower())
        self.assertNotRegex(res_dev_mm["translated_text"], r"[\u0900-\u097F]")

        with (
            patch("audio_service.translator.GoogleTranslator", _BrokenTranslator),
            patch("audio_service.translator.MyMemoryTranslator", _BrokenMyMemory),
        ):
            res_dev_offline = translate_to_clean_english(devanagari_sample, source_lang="auto")
        self.assertTrue(res_dev_offline["translation_applied"])
        self.assertNotRegex(res_dev_offline["translated_text"], r"[\u0900-\u097F]")
        dev_low = res_dev_offline["translated_text"].lower()
        self.assertIn("restaurant", dev_low)
        self.assertIn("table booking page", dev_low)
        self.assertIn("photos", dev_low)
        self.assertIn("demo", dev_low)

    # offline: these cases fake deep_translator, so the live gtx endpoint must not answer first
    @patch("audio_service.translator._try_google_gtx_translate", new=lambda *a, **k: None)
    def test_anti_prompt_bleed_dedup_and_multilingual_suite(self) -> None:
        from audio_service.translator import sanitize_text_output, translate_to_clean_english

        # 1) Prompt-bleed, deduplication (consecutive + non-consecutive), and cut-off trailing fragment cleanup
        dirty = (
            "Client project brief in clear English: website design, Instagram creative posts, "
            "logo, mobile app, budget, charges, and delivery timeline. "
            "I need a a simple website, simple website for my restaurant. "
            "I need a simple website for my restaurant."
        )
        cleaned_str = sanitize_text_output(dirty)
        self.assertNotIn("Instagram creative posts", cleaned_str)
        self.assertEqual(cleaned_str, "I need a simple website for my restaurant.")

        cutoff = (
            "Our coaching class is creating a landing page. "
            "I will send the course details, and final launch will be next month. "
            "Our coaching class is creating a landing page. "
            "Our coaching"
        )
        self.assertEqual(
            sanitize_text_output(cutoff),
            "Our coaching class is creating a landing page. I will send the course details, and final launch will be next month.",
        )
        # Valid unpunctuated trailing requirements/dates MUST be kept
        self.assertEqual(
            sanitize_text_output("I need a website. Delivery by Friday"),
            "I need a website. Delivery by Friday",
        )

        # Also verify router /api/audio/transcribe enforces sanitizer + condition_on_previous_text=False across languages
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(16000)
            wf.writeframes(np.zeros(1600, dtype="<i2").tobytes())
        wav_bytes = buf.getvalue()

        seen_calls: list[dict] = []

        class _BleedWhisper:
            def transcribe(
                self,
                audio_input,
                task="translate",
                language=None,
                vad_filter: bool = True,
                condition_on_previous_text: bool = True,
                initial_prompt="non-empty",
            ):
                seen_calls.append(
                    {
                        "task": task,
                        "language": language,
                        "condition_on_previous_text": condition_on_previous_text,
                        "initial_prompt": initial_prompt,
                    }
                )
                return (
                    [
                        SimpleNamespace(
                            text="Client project brief in clear English: website design, Instagram creative posts, logo, mobile app, budget, charges, and delivery timeline. I want a landing page page. I want a landing page."
                        )
                    ],
                    SimpleNamespace(language=language or "mr"),
                )

        with (
            patch("audio_service.router.get_whisper_model", return_value=_BleedWhisper()),
            patch("audio_service.router._transcribe_with_mms", return_value=""),
        ):
            for lang in ("mr", "ta", "gu", "es"):
                first_call_index = len(seen_calls)
                r = _asgi_upload("/api/audio/transcribe", "clip.wav", wav_bytes, language=lang)
                self.assertEqual(r.status_code, 200)
                self.assertEqual(r.json()["transcript"], "I want a landing page.")
                expected_task = "transcribe" if lang in ("ta", "es") else "translate"
                self.assertEqual(seen_calls[first_call_index]["task"], expected_task)
        for call in seen_calls:
            self.assertIn(call["task"], ("translate", "transcribe"))
            self.assertIs(call["condition_on_previous_text"], False)
            self.assertFalse(call["initial_prompt"])

        # 2) Multi-language translation suite: Marathi, Hindi, Hinglish, Tamil, Gujarati, Spanish, and genuine English
        sample_translations = {
            "mr": ("मला एक वेबसाइट बनवायची आहे.", "I want to build a website.", "devanagari"),
            "hi": ("हमें एक रेस्टोरेंट वेबसाइट चाहिए।", "We need a restaurant website.", "devanagari"),
            "ta": ("எனக்கு ஒரு உணவக இணையதளம் வேண்டும்.", "I need a restaurant website.", "tamil"),
            "gu": ("મારે એક વેબસાઇટ જોઈએ છે.", "I need a website.", "gujarati"),
            "es": ("Necesito una página web moderna para mi restaurante.", "I need a modern website for my restaurant.", "spanish"),
        }

        captured_locales: list[str] = []

        class _MultiMyMemory:
            def __init__(self, source: str = "hi-IN", target: str = "en-US") -> None:
                captured_locales.append(source)
                self.source = source

            def translate(self, text: str) -> str:
                for _code, (src_text, en_text, _script) in sample_translations.items():
                    if src_text in text:
                        return en_text
                return "I need a website."

        class _FailGoogle:
            def __init__(self, source: str = "auto", target: str = "en") -> None:
                pass

            def translate(self, text: str) -> str:
                raise RuntimeError("429")

        with (
            patch("audio_service.translator.GoogleTranslator", _FailGoogle),
            patch("audio_service.translator.MyMemoryTranslator", _MultiMyMemory),
        ):
            for lang_code, (src_text, expected_en, expected_script) in sample_translations.items():
                res = translate_to_clean_english(src_text, source_lang="auto" if lang_code == "es" else lang_code)
                self.assertTrue(res["translation_applied"], f"Failed to translate {lang_code}")
                self.assertEqual(res["detected_script"], expected_script)
                self.assertEqual(res["translated_text"], expected_en)
                self.assertEqual(res["original_text"], src_text)

            # Spanish via explicit source_lang="es"
            res_es = translate_to_clean_english(sample_translations["es"][0], source_lang="es", input_mode="audio")
            self.assertEqual(res_es["translated_text"], sample_translations["es"][1])

            # Marathi coaching-class landing page & course details (both online and offline fallback)
            marathi_coaching = "मला कोचिंग क्लाससाठी एक लँडिंग पेज बनवायचे आहे, कोर्सची माहिती मी देईन."
            res_coaching_mr = translate_to_clean_english(marathi_coaching, source_lang="mr", input_mode="audio")
            self.assertTrue(res_coaching_mr["translation_applied"])
            self.assertNotRegex(res_coaching_mr["translated_text"], r"[\u0900-\u097F]")

            # Universal translation: in auto mode, typed non-English (e.g. Spanish, Romanized Marathi) ALSO translates to English
            res_typed_es = translate_to_clean_english(sample_translations["es"][0], source_lang="auto", input_mode="typed")
            self.assertTrue(res_typed_es["translation_applied"])
            self.assertEqual(res_typed_es["translated_text"], sample_translations["es"][1])
            self.assertEqual(res_typed_es["original_text"], sample_translations["es"][0])

            # Genuine English is never distorted even if dropdown says "en" or "mr"
            eng = "I need a 5-page portfolio website with a clean layout by Friday."
            res_eng_en = translate_to_clean_english(eng, source_lang="en")
            self.assertFalse(res_eng_en["translation_applied"])
            self.assertEqual(res_eng_en["translated_text"], eng)
            res_eng_mr = translate_to_clean_english(eng, source_lang="mr")
            self.assertFalse(res_eng_mr["translation_applied"])
            self.assertEqual(res_eng_mr["translated_text"], eng)

        # Offline Marathi Romanized coaching class fallback check
        res_mr_offline = translate_to_clean_english(
            "Mala coaching class sathi ek landing page banvaycha ahe, course details mi dein.",
            source_lang="mr",
            input_mode="audio",
        )
        mr_low = res_mr_offline["translated_text"].lower()
        self.assertIn("landing page", mr_low)
        self.assertIn("coaching class", mr_low)
        self.assertIn("i will provide course details", mr_low)

        # Verify consecutive uploads use fresh direct English translations without stale state.
        class _TwoStepMarathiWhisper:
            def __init__(self) -> None:
                self.tasks: list[str] = []

            def transcribe(
                self,
                audio_input,
                task="transcribe",
                language=None,
                vad_filter: bool = True,
                condition_on_previous_text: bool = False,
                initial_prompt=None,
            ):
                self.tasks.append(task)
                assert condition_on_previous_text is False
                if task == "translate":
                    if language == "mr":
                        return (
                            [SimpleNamespace(text="I want to create a landing page for my coaching class. I will provide the course details.")],
                            SimpleNamespace(language="mr"),
                        )
                    return (
                        [SimpleNamespace(text="We need a simple menu and table booking page for our restaurant.")],
                        SimpleNamespace(language="hi"),
                    )
                if language == "mr":
                    return (
                        [SimpleNamespace(text="मला कोचिंग क्लाससाठी एक लँडिंग पेज बनवायचे आहे, कोर्सची माहिती मी देईन.")],
                        SimpleNamespace(language="mr"),
                    )
                return (
                    [SimpleNamespace(text="हमें अपने रेस्टोरेंट के लिए एक सिंपल मेन्यू और टेबल बुकिंग पेज चाहिए।")],
                    SimpleNamespace(language="hi"),
                )

        class _CoachMyMemory:
            def __init__(self, source: str = "hi-IN", target: str = "en-US") -> None:
                pass

            def translate(self, text: str) -> str:
                if "कोचिंग" in text:
                    return "I want to create a landing page for my coaching class. I will provide the course details."
                return "We need a simple menu and table booking page for our restaurant."

        with (
            patch("audio_service.router.get_whisper_model", return_value=_TwoStepMarathiWhisper()),
            patch("audio_service.translator.GoogleTranslator", _FailGoogle),
            patch("audio_service.translator.MyMemoryTranslator", _CoachMyMemory),
        ):
            fresh_mock = _TwoStepMarathiWhisper()
            with patch("audio_service.router.get_whisper_model", return_value=fresh_mock):
                r1 = _asgi_upload("/api/audio/transcribe", "rest.wav", wav_bytes, language="hi")
            self.assertEqual(r1.status_code, 200)
            j1 = r1.json()
            self.assertEqual(j1["original_text"], "हमें अपने रेस्टोरेंट के लिए एक सिंपल मेन्यू और टेबल बुकिंग पेज चाहिए।")

            with patch("audio_service.router.get_whisper_model", return_value=fresh_mock):
                r2 = _asgi_upload("/api/audio/transcribe", "coach.wav", wav_bytes, language="mr")
            self.assertEqual(r2.status_code, 200)
            j2 = r2.json()
            self.assertEqual(j2["original_text"], "I want to create a landing page for my coaching class. I will provide the course details.")
            self.assertEqual(
                j2["transcript"],
                "I want to create a landing page for my coaching class. I will provide the course details.",
            )
            self.assertNotIn("रेस्टोरेंट", j2["original_text"])
            self.assertNotIn("रेस्टोरेंट", j2["transcript"])
            self.assertNotRegex(j2["transcript"], r"[\u0900-\u097F]")
            # Hindi: native transcript plus Whisper translation; Marathi: Whisper translation only.
            self.assertEqual(fresh_mock.tasks, ["transcribe", "translate", "translate"])

        # Verify every retained regional locale is used and Spanish mapped to "es-ES"
        for expected_loc in ("mr-IN", "hi-IN", "ta-IN", "gu-IN", "es-ES"):
            self.assertIn(expected_loc, captured_locales)

        # Marathi coaching-class full sentence offline fallback (zero fabricated admission/fees text)
        class _BrokenMyMemoryLocal:
            def __init__(self, *a, **kw) -> None:
                pass

            def translate(self, text: str) -> str:
                raise ConnectionError("offline")

        mr_full = (
            "आमच्या कोचिंग क्लाससाठी एक लँडिंग पेज बनवायचे आहे. "
            "कोर्सची माहिती मी पाठवीन, पण फायनल लॉन्च पुढच्या महिन्यात करू."
        )
        with (
            patch("audio_service.translator.GoogleTranslator", _FailGoogle),
            patch("audio_service.translator.MyMemoryTranslator", _BrokenMyMemoryLocal),
        ):
            res_mr_full = translate_to_clean_english(mr_full, source_lang="mr", input_mode="audio")
        self.assertTrue(res_mr_full["translation_applied"])
        low_mr_full = res_mr_full["translated_text"].lower()
        self.assertIn("landing page", low_mr_full)
        self.assertIn("coaching class", low_mr_full)
        self.assertIn("course details", low_mr_full)
        self.assertIn("next month", low_mr_full)
        self.assertNotIn("admission", low_mr_full)
        self.assertNotIn("believe", low_mr_full)
        self.assertNotRegex(res_mr_full["translated_text"], r"[\u0900-\u097F]")

        # Two-step auto language detection -> language-locked transcription -> translation (without manual language selection)
        auto_calls: list[dict] = []

        class _AutoDetectMarathiWhisper:
            def detect_language(self, audio_input, vad_filter: bool = False, language_detection_segments: int = 1):
                auto_calls.append({"detect_vad": vad_filter, "segments": language_detection_segments})
                return ("en", 0.46, [("en", 0.46), ("mr", 0.42), ("hi", 0.08)])

            def transcribe(
                self,
                audio_input,
                task="transcribe",
                language=None,
                vad_filter: bool = True,
                condition_on_previous_text: bool = False,
                initial_prompt=None,
                **kwargs,
            ):
                auto_calls.append({"task": task, "language": language, "cond_prev": condition_on_previous_text})
                if language == "mr":
                    return (
                        [SimpleNamespace(text=mr_full)],
                        SimpleNamespace(language="mr"),
                    )
                return (
                    [SimpleNamespace(text="garbled phonetic english")],
                    SimpleNamespace(language="en"),
                )

        with (
            patch("audio_service.router.get_whisper_model", return_value=_AutoDetectMarathiWhisper()),
            patch("audio_service.translator.GoogleTranslator", _FailGoogle),
            patch("audio_service.translator.MyMemoryTranslator", _BrokenMyMemoryLocal),
        ):
            res_auto_mr = _asgi_upload("/api/audio/transcribe", "coach_auto.wav", wav_bytes, language="auto")
        self.assertEqual(res_auto_mr.status_code, 200)
        body_auto = res_auto_mr.json()
        self.assertEqual(body_auto["detected_language"], "mr")
        self.assertEqual(body_auto["original_text"], mr_full)
        self.assertIn("landing page", body_auto["transcript"].lower())
        self.assertIn("coaching class", body_auto["transcript"].lower())
        self.assertTrue(auto_calls[0]["detect_vad"])
        self.assertEqual(auto_calls[1]["language"], "mr")
        self.assertIs(auto_calls[1]["cond_prev"], False)

        # Low-confidence/garbled initial "en" auto guess ("Amca ... final loans") retries Indic candidates ("mr", "hi") and recovers Marathi cleanly
        garble_calls: list[str] = []

        class _GarbledAutoWhisper:
            def detect_language(self, audio_input, vad_filter: bool = False, language_detection_segments: int = 1):
                return ("en", 0.68, [("en", 0.68), ("hi", 0.14), ("mr", 0.12)])

            def transcribe(
                self,
                audio_input,
                task="transcribe",
                language=None,
                vad_filter: bool = True,
                condition_on_previous_text: bool = False,
                initial_prompt=None,
                **kwargs,
            ):
                garble_calls.append(language or "none")
                if language == "mr":
                    return (
                        [SimpleNamespace(text=mr_full, avg_logprob=-0.22, no_speech_prob=0.02)],
                        SimpleNamespace(language="mr", language_probability=0.92),
                    )
                if language == "hi":
                    return (
                        [SimpleNamespace(text="अमचा कोचिंग क्लास", avg_logprob=-0.65, no_speech_prob=0.10)],
                        SimpleNamespace(language="hi", language_probability=0.55),
                    )
                return (
                    [SimpleNamespace(text="Amca coaching class is creating a landing page. Trust the information. When the final loans are paid.", avg_logprob=-0.72, no_speech_prob=0.05)],
                    SimpleNamespace(language="en", language_probability=0.68),
                )

        import os as _os_cand
        with (
            patch.dict(_os_cand.environ, {"WHISPER_MODEL": "small"}),
            patch("audio_service.router.get_whisper_model", return_value=_GarbledAutoWhisper()),
            patch("audio_service.translator.GoogleTranslator", _FailGoogle),
            patch("audio_service.translator.MyMemoryTranslator", _BrokenMyMemoryLocal),
        ):
            res_recover = _asgi_upload("/api/audio/transcribe", "amca_auto.wav", wav_bytes, language="auto")
        self.assertEqual(res_recover.status_code, 200)
        rec = res_recover.json()
        self.assertEqual(rec["detected_language"], "mr")
        self.assertEqual(rec["original_text"], mr_full)
        self.assertIn("landing page", rec["transcript"].lower())
        self.assertNotIn("amca", rec["transcript"].lower())
        self.assertNotIn("loans", rec["transcript"].lower())
        self.assertIn("mr", garble_calls)

        # If Hindi ("hi") is initially guessed on Marathi speech, morphological markers let "mr" win
        class _HindiMisguessedMarathiWhisper:
            def detect_language(self, audio_input, vad_filter: bool = False, language_detection_segments: int = 1):
                return ("hi", 0.72, [("hi", 0.72), ("mr", 0.22)])

            def transcribe(
                self,
                audio_input,
                task="transcribe",
                language=None,
                vad_filter: bool = True,
                condition_on_previous_text: bool = False,
                initial_prompt=None,
                **kwargs,
            ):
                if language == "mr":
                    return (
                        [SimpleNamespace(text=mr_full, avg_logprob=-0.25, no_speech_prob=0.02)],
                        SimpleNamespace(language="mr", language_probability=0.90),
                    )
                return (
                    [SimpleNamespace(text="आमच्या कोचिंग क्लाससाठी एक लँडिंग पेज बनवायचे आहे पण अंतिम फीस अगले महीने", avg_logprob=-0.42, no_speech_prob=0.05)],
                    SimpleNamespace(language="hi", language_probability=0.72),
                )

        with (
            patch.dict(_os_cand.environ, {"WHISPER_MODEL": "small"}),
            patch("audio_service.router.get_whisper_model", return_value=_HindiMisguessedMarathiWhisper()),
            patch("audio_service.translator.GoogleTranslator", _FailGoogle),
            patch("audio_service.translator.MyMemoryTranslator", _BrokenMyMemoryLocal),
        ):
            res_mr_vs_hi = _asgi_upload("/api/audio/transcribe", "mr_vs_hi.wav", wav_bytes, language="auto")
        self.assertEqual(res_mr_vs_hi.status_code, 200)
        mvh = res_mr_vs_hi.json()
        self.assertEqual(mvh["detected_language"], "mr")
        self.assertIn("next month", mvh["transcript"].lower())
        self.assertNotIn("fees", mvh["transcript"].lower())

        # Conservative sanitizer keeps valid wording untouched ("in the next month", etc.)
        preserved = "I want a landing page. We will launch in the next month."
        self.assertEqual(sanitize_text_output(preserved), preserved)

        # Even if high-confidence English outputs "Amcha Coaching Class", phonetic garble triggers Indic recovery
        class _AmchaHighProbWhisper:
            def detect_language(self, audio_input, vad_filter: bool = False, language_detection_segments: int = 1):
                return ("en", 0.90, [("en", 0.90)])

            def transcribe(
                self,
                audio_input,
                task="transcribe",
                language=None,
                vad_filter: bool = True,
                condition_on_previous_text: bool = False,
                initial_prompt=None,
                **kwargs,
            ):
                if language == "mr":
                    return (
                        [SimpleNamespace(text=mr_full, avg_logprob=-0.22, no_speech_prob=0.02)],
                        SimpleNamespace(language="mr", language_probability=0.90),
                    )
                return (
                    [SimpleNamespace(text="We are from Amcha Coaching Class, and we are creating a landing page. You can also finalize the course fees payment within a month.", avg_logprob=-0.45, no_speech_prob=0.03)],
                    SimpleNamespace(language="en", language_probability=0.90),
                )

        with (
            patch.dict(_os_cand.environ, {"WHISPER_MODEL": "small"}),
            patch("audio_service.router.get_whisper_model", return_value=_AmchaHighProbWhisper()),
            patch("audio_service.translator.GoogleTranslator", _FailGoogle),
            patch("audio_service.translator.MyMemoryTranslator", _BrokenMyMemoryLocal),
        ):
            res_amcha = _asgi_upload("/api/audio/transcribe", "amcha_hi_conf.wav", wav_bytes, language="auto")
        self.assertEqual(res_amcha.status_code, 200)
        amcha_body = res_amcha.json()
        self.assertEqual(amcha_body["detected_language"], "mr")
        self.assertIn("course details", amcha_body["transcript"].lower())
        self.assertIn("next month", amcha_body["transcript"].lower())
        self.assertNotIn("fees", amcha_body["transcript"].lower())

    def test_spanish_french_chinese_support_and_auto_recovery(self) -> None:
        from audio_service.translator import (
            SUPPORTED_LANGUAGES,
            detect_script,
            sanitize_text_output,
            translate_to_clean_english,
        )

        # 1) Language registry includes French (fr) and Chinese (zh -> zh-CN for GoogleTranslator)
        self.assertIn("fr", SUPPORTED_LANGUAGES)
        self.assertIn("zh", SUPPORTED_LANGUAGES)
        self.assertEqual(SUPPORTED_LANGUAGES["fr"].whisper_language, "fr")
        self.assertEqual(SUPPORTED_LANGUAGES["zh"].whisper_language, "zh")
        self.assertEqual(SUPPORTED_LANGUAGES["zh"].translator_source, "zh-CN")

        # 2) Script detection cleanly separates Spanish, French (with 'café'/accents), and Chinese
        es_sample = (
            "Necesito una landing page sencilla para mi marca de café. "
            "Yo envío el logo y las fotos, pero no quiero animaciones pesadas ni login de usuarios. "
            "¿Cuánto cobrarías?"
        )
        fr_sample = (
            "J'ai besoin d'un site vitrine moderne pour mon restaurant. "
            "Je fournirai le logo et les photos, mais je ne veux pas d'animations lourdes. "
            "Quel est votre tarif ?"
        )
        zh_sample = (
            "我需要一个为我的咖啡品牌设计的简单着陆页。"
            "我会提供标志和照片，但我不想要复杂的动画或用户登录。你收费多少？"
        )
        self.assertEqual(detect_script(es_sample), "spanish")
        self.assertEqual(detect_script(fr_sample), "french")
        self.assertEqual(detect_script(zh_sample), "chinese")

        class _BrokenGoogle:
            def __init__(self, source: str = "auto", target: str = "en") -> None:
                pass

            def translate(self, text: str) -> str:
                raise ConnectionError("offline")

        class _BrokenMM:
            def __init__(self, source: str = "auto", target: str = "en-US") -> None:
                pass

            def translate(self, text: str) -> str:
                raise ConnectionError("offline")

        # 3) Deterministic offline fallback fidelity for Spanish, French, Chinese (no hallucinated 'tapenade' or 'when would you charge')
        with (
            patch("audio_service.translator.GoogleTranslator", _BrokenGoogle),
            patch("audio_service.translator.MyMemoryTranslator", _BrokenMM),
        ):
            res_es_off = translate_to_clean_english(es_sample, source_lang="es", input_mode="audio")
            res_fr_off = translate_to_clean_english(fr_sample, source_lang="fr", input_mode="audio")
            res_zh_off = translate_to_clean_english(zh_sample, source_lang="zh", input_mode="audio")

        es_low = res_es_off["translated_text"].lower()
        self.assertIn("simple landing page", es_low)
        self.assertIn("coffee brand", es_low)
        self.assertIn("heavy animations or user logins", es_low)
        self.assertIn("how much would you charge", es_low)
        self.assertNotIn("tapenade", es_low)
        self.assertNotIn("when would you charge", es_low)

        fr_low = res_fr_off["translated_text"].lower()
        self.assertIn("modern showcase website", fr_low)
        self.assertIn("coffee" if "café" in fr_low else "restaurant", fr_low)
        self.assertIn("heavy animations", fr_low)
        self.assertIn("what is your rate", fr_low)

        zh_low = res_zh_off["translated_text"].lower()
        self.assertIn("coffee brand", zh_low)
        self.assertIn("complex animations", zh_low)
        self.assertIn("user logins", zh_low)
        self.assertIn("how much do you charge", zh_low)

        # 4) Online translation preserves zh-CN and fr source locales cleanly
        captured_sources: list[str] = []

        class _MockOnlineGoogle:
            def __init__(self, source: str = "auto", target: str = "en") -> None:
                self.source = source

            def translate(self, text: str) -> str:
                captured_sources.append(self.source)
                if self.source == "zh-CN":
                    return "I need a simple landing page for my coffee brand. How much do you charge?"
                if self.source == "fr":
                    return "I need a modern showcase website for my restaurant. What is your rate?"
                return "I need a simple landing page for my coffee brand. How much would you charge?"

        with (
            patch("audio_service.translator.GoogleTranslator", _MockOnlineGoogle),
            patch("audio_service.translator._try_mymemory_translate", return_value=None),
            patch("audio_service.translator._try_google_gtx_translate", return_value=None),
        ):
            res_zh_on = translate_to_clean_english(zh_sample, source_lang="auto", input_mode="audio")
            res_fr_on = translate_to_clean_english(fr_sample, source_lang="auto", input_mode="audio")
        self.assertIn("zh-CN", captured_sources)
        self.assertIn("fr", captured_sources)
        self.assertEqual(res_zh_on["translated_text"], "I need a simple landing page for my coffee brand. How much do you charge?")
        self.assertEqual(res_fr_on["translated_text"], "I need a modern showcase website for my restaurant. What is your rate?")

        # 5) Auto-detect Spanish recovery when Whisper's top prob is 'en' (0.62) due to loanwords
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(16000)
            wf.writeframes(np.zeros(1600, dtype="<i2").tobytes())

        class _SpanishAutoDetectWhisper:
            def detect_language(self, audio_input, vad_filter: bool = False, language_detection_segments: int = 1):
                return ("en", 0.62, [("en", 0.62), ("es", 0.31)])

            def transcribe(
                self,
                audio_input,
                task="transcribe",
                language=None,
                vad_filter: bool = True,
                condition_on_previous_text: bool = False,
                initial_prompt=None,
                **kwargs,
            ):
                if language == "es":
                    return (
                        [SimpleNamespace(text=es_sample, avg_logprob=-0.20, no_speech_prob=0.02)],
                        SimpleNamespace(language="es", language_probability=0.88),
                    )
                return (
                    [
                        SimpleNamespace(
                            text="I need a simple landing page for my tapenade brand. When would you charge?",
                            avg_logprob=-0.65,
                            no_speech_prob=0.05,
                        )
                    ],
                    SimpleNamespace(language="en", language_probability=0.62),
                )

        with (
            patch("audio_service.router.get_whisper_model", return_value=_SpanishAutoDetectWhisper()),
            patch("audio_service.translator.GoogleTranslator", _BrokenGoogle),
            patch("audio_service.translator.MyMemoryTranslator", _BrokenMM),
        ):
            res_es_auto = _asgi_upload("/api/audio/transcribe", "es_auto.wav", buf.getvalue(), language="auto")
        self.assertEqual(res_es_auto.status_code, 200)
        es_body = res_es_auto.json()
        self.assertEqual(es_body["detected_language"], "es")
        self.assertIn("coffee brand", es_body["transcript"].lower())
        self.assertIn("how much would you charge", es_body["transcript"].lower())
        self.assertNotIn("tapenade", es_body["transcript"].lower())

        # Chinese punctuation deduplication / fragment cleanup works in sanitize_text_output
        zh_dup = "我需要一个网站。我需要一个网站。我需要"
        self.assertEqual(sanitize_text_output(zh_dup), "我需要一个网站。")

    def test_spelling_tolerant_hinglish_and_slang_variants(self) -> None:
        from audio_service.translator import (
            detect_script,
            translate_to_clean_english,
        )

        standard = (
            "Hey, thoda urgent kaam hai. Mujhe kal ke event ke liye ek promotional poster chahiye. "
            "Details aur images main bhej dunga. Design eye-catching hona chahiye but zyada flashy nahi. "
            "Aaj raat tak ho payega kya?"
        )
        misspelled = (
            "Hey, thoda urgent kaam he. Mjhe kl k event k lye ek promotional poster chiye. "
            "Details aur images main bhej dunga. Design eye-catching hona chiye but jyada flashy nhi. "
            "Aj rat tk ho payega ka?"
        )
        self.assertEqual(detect_script(standard), "roman_hinglish")
        self.assertEqual(detect_script(misspelled), "roman_hinglish")

        # 1) Offline fallback handles BOTH standard and varied spellings completely (zero half-translated Hinglish)
        class _BrokenGoogle:
            def __init__(self, source: str = "auto", target: str = "en") -> None:
                pass

            def translate(self, text: str) -> str:
                raise ConnectionError("offline")

        class _BrokenMM:
            def __init__(self, source: str = "auto", target: str = "en-US") -> None:
                pass

            def translate(self, text: str) -> str:
                raise ConnectionError("offline")

        with (
            patch("audio_service.translator.GoogleTranslator", _BrokenGoogle),
            patch("audio_service.translator.MyMemoryTranslator", _BrokenMM),
        ):
            r_std = translate_to_clean_english(standard, source_lang="auto", input_mode="typed")
            r_var = translate_to_clean_english(misspelled, source_lang="auto", input_mode="typed")

        for res in (r_std, r_var):
            self.assertTrue(res["translation_applied"])
            low = res["translated_text"].lower()
            self.assertIn("promotional poster for tomorrow's event", low)
            self.assertIn("send the details and images", low)
            self.assertIn("eye-catching", low)
            self.assertIn("not too flashy", low)
            self.assertIn("by tonight?", low)
            self.assertNotIn("??", res["translated_text"])
            for leftover in ("kaam", "chiye", "chahiye", "zyada", "jyada", "nahi", "nhi", "payega", "tak", "hona", "kal ke"):
                self.assertNotIn(leftover, low)

        # 2) Online translator result containing 'have' must NOT falsely match roman_marathi and get discarded
        class _MockOnlineMyMemory:
            def __init__(self, source: str = "auto", target: str = "en-US") -> None:
                pass

            def translate(self, text: str) -> str:
                return (
                    "Hey, I have something a bit urgent. I need a promotional poster for tomorrow's event. "
                    "I will send the details and images. The design should be eye-catching but not too flashy. "
                    "Can it be done by tonight?"
                )

        with (
            patch("audio_service.translator.GoogleTranslator", _BrokenGoogle),
            patch("audio_service.translator.MyMemoryTranslator", _MockOnlineMyMemory),
        ):
            r_online = translate_to_clean_english(standard, source_lang="auto", input_mode="typed")
        self.assertIn("I have something a bit urgent", r_online["translated_text"])
        self.assertIn("Can it be done by tonight?", r_online["translated_text"])

    # offline: these cases fake deep_translator, so the live gtx endpoint must not answer first
    @patch("audio_service.translator._try_google_gtx_translate", new=lambda *a, **k: None)
    def test_universal_roman_marathi_and_high_prob_en_spanish_recovery(self) -> None:
        from audio_service.translator import detect_script, translate_to_clean_english

        mr_roman = (
            "Hello, mala majhya business sathi ek website banvaychi aahe. "
            "Website mobile ani laptop donhi var properly work zali pahije. "
            "Basic 4–5 pages astil. Tumhi ha project gheu shakal ka? "
            "Approximate cost ani timeline kalva."
        )
        self.assertEqual(detect_script(mr_roman), "roman_marathi")

        class _BrokenGoogle:
            def __init__(self, source: str = "auto", target: str = "en") -> None:
                pass

            def translate(self, text: str) -> str:
                raise ConnectionError("offline")

        class _BrokenMM:
            def __init__(self, source: str = "auto", target: str = "en-US") -> None:
                pass

            def translate(self, text: str) -> str:
                raise ConnectionError("offline")

        # 1) Offline fallback translates Romanized Marathi typed input without leaving raw Marathi
        with (
            patch("audio_service.translator.GoogleTranslator", _BrokenGoogle),
            patch("audio_service.translator.MyMemoryTranslator", _BrokenMM),
        ):
            res_mr_off = translate_to_clean_english(mr_roman, source_lang="auto", input_mode="typed")
        self.assertTrue(res_mr_off["translation_applied"])
        self.assertEqual(res_mr_off["original_text"], mr_roman)
        mr_off_low = res_mr_off["translated_text"].lower()
        self.assertIn("website", mr_off_low)
        self.assertIn("my business", mr_off_low)
        self.assertIn("should work", mr_off_low)
        self.assertIn("4–5 pages" if "4–5" in mr_off_low else "4-5", mr_off_low)
        self.assertIn("take on this project", mr_off_low)
        self.assertIn("approximate cost and timeline", mr_off_low)
        for leftover in ("banvaychi", "aahe", "pahije", "astil", "shakal", "kalva", "majhya"):
            self.assertNotIn(leftover, mr_off_low)

        # 2) Typed Romanized Marathi via online MyMemory (mr-IN)
        class _MockMarathiMM:
            def __init__(self, source: str = "mr-IN", target: str = "en-US") -> None:
                self.source = source

            def translate(self, text: str) -> str:
                return (
                    "Hello, I want to create a website for my business. "
                    "The website should work properly on both mobile and laptop. "
                    "There will be 4-5 basic pages. Would you be able to take on this project? "
                    "Please let me know the approximate cost and timeline."
                )

        with (
            patch("audio_service.translator.GoogleTranslator", _BrokenGoogle),
            patch("audio_service.translator.MyMemoryTranslator", _MockMarathiMM),
        ):
            res_mr_on = translate_to_clean_english(mr_roman, source_lang="auto", input_mode="typed")
        self.assertTrue(res_mr_on["translation_applied"])
        self.assertIn("I want to create a website for my business", res_mr_on["translated_text"])

        # 3) Even when Whisper's English detector leans 'en' (prob 0.88, es 0.03) and produces 'tapas brand', Spanish wins recovery
        es_sample = (
            "Necesito una landing page sencilla para mi marca de café. "
            "Yo envío el logo y las fotos, pero no quiero animaciones pesadas ni login de usuarios. "
            "¿Cuánto cobrarías?"
        )
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(16000)
            wf.writeframes(np.zeros(1600, dtype="<i2").tobytes())

        class _HighProbEnSpanishWhisper:
            def detect_language(self, audio_input, vad_filter: bool = False, language_detection_segments: int = 1):
                return ("en", 0.88, [("en", 0.88), ("fr", 0.04), ("es", 0.03)])

            def transcribe(
                self,
                audio_input,
                task="transcribe",
                language=None,
                vad_filter: bool = True,
                condition_on_previous_text: bool = False,
                initial_prompt=None,
                **kwargs,
            ):
                if language == "es":
                    return (
                        [SimpleNamespace(text=es_sample, avg_logprob=-0.22, no_speech_prob=0.02)],
                        SimpleNamespace(language="es", language_probability=0.90),
                    )
                if language == "fr":
                    return (
                        [SimpleNamespace(text="I need a simple landing page.", avg_logprob=-0.58, no_speech_prob=0.05)],
                        SimpleNamespace(language="fr", language_probability=0.04),
                    )
                return (
                    [
                        SimpleNamespace(
                            text="I need a simple landing page for my tapas brand. I'll send the logo and the photos, but I don't want any heavy animation on my logo for users. When would you charge?",
                            avg_logprob=-0.38,
                            no_speech_prob=0.03,
                        )
                    ],
                    SimpleNamespace(language="en", language_probability=0.88),
                )

        import os as _os_es
        with (
            patch.dict(_os_es.environ, {"WHISPER_MODEL": "small"}),
            patch("audio_service.router.get_whisper_model", return_value=_HighProbEnSpanishWhisper()),
            patch("audio_service.translator.GoogleTranslator", _BrokenGoogle),
            patch("audio_service.translator.MyMemoryTranslator", _BrokenMM),
        ):
            res_es_rec = _asgi_upload("/api/audio/transcribe", "es_high_en.wav", buf.getvalue(), language="auto")
        self.assertEqual(res_es_rec.status_code, 200)
        body_rec = res_es_rec.json()
        self.assertEqual(body_rec["detected_language"], "es")
        self.assertIn("coffee brand", body_rec["transcript"].lower())
        self.assertIn("heavy animations or user logins", body_rec["transcript"].lower())
        self.assertIn("how much would you charge", body_rec["transcript"].lower())
        self.assertNotIn("tapas", body_rec["transcript"].lower())
        self.assertNotIn("when would you charge", body_rec["transcript"].lower())

    def test_reject_symbol_and_repetition_loop_decodes(self) -> None:
        from audio_service.router import _is_degenerate_decode, _score_candidate

        self.assertTrue(_is_degenerate_decode("ॐ ॐ ॐ ॐ ॐ", "ॐ"))
        self.assertTrue(_is_degenerate_decode("ఆర్ర్ర్ర్ర్ర్ర", "ఆర్ర్ర్ర్ర్ర్ర"))
        self.assertEqual(_score_candidate("mr", "ॐ", [SimpleNamespace(avg_logprob=-0.05, no_speech_prob=0.1)], "ॐ ॐ ॐ ॐ"), -8.0)
        self.assertEqual(_score_candidate("gu", "ఆర్ర్ర్ర్ర", [SimpleNamespace(avg_logprob=-0.1, no_speech_prob=0.1)]), -8.0)

        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(16000)
            wf.writeframes(np.zeros(1600, dtype="<i2").tobytes())

        mr_real = (
            "आमच्या कोचिंग क्लाससाठी एक लँडिंग पेज बनवायचे आहे. "
            "कोर्सची माहिती मी पाठवीन, पण फायनल लॉन्च पुढच्या महिन्यात करू."
        )

        class _OmLoopWhisper:
            def detect_language(self, audio_input, vad_filter: bool = False, language_detection_segments: int = 1):
                return ("mr", 0.77, [("mr", 0.77), ("hi", 0.09), ("gu", 0.01)])

            def transcribe(
                self,
                audio_input,
                task="transcribe",
                language=None,
                vad_filter: bool = True,
                condition_on_previous_text: bool = False,
                initial_prompt=None,
                repetition_penalty=1.0,
                **kwargs,
            ):
                if language == "mr" and float(repetition_penalty) > 1.0:
                    return (
                        [SimpleNamespace(text=mr_real, avg_logprob=-0.45, no_speech_prob=0.02)],
                        SimpleNamespace(language="mr", language_probability=0.77),
                    )
                if language == "mr":
                    return (
                        [SimpleNamespace(text="ॐ ॐ ॐ ॐ ॐ ॐ", avg_logprob=-0.08, no_speech_prob=0.19)],
                        SimpleNamespace(language="mr", language_probability=0.77),
                    )
                if language == "gu":
                    return (
                        [SimpleNamespace(text="ఆర్ర్ర్ర్ర్ర్ర్ర్ర", avg_logprob=-0.12, no_speech_prob=0.10)],
                        SimpleNamespace(language="gu", language_probability=0.01),
                    )
                return (
                    [SimpleNamespace(text=mr_real, avg_logprob=-0.40, no_speech_prob=0.02)],
                    SimpleNamespace(language="hi", language_probability=0.09),
                )

        class _BrokenGoogle:
            def __init__(self, source: str = "auto", target: str = "en") -> None:
                pass

            def translate(self, text: str) -> str:
                raise ConnectionError("offline")

        class _BrokenMM:
            def __init__(self, source: str = "auto", target: str = "en-US") -> None:
                pass

            def translate(self, text: str) -> str:
                raise ConnectionError("offline")

        with (
            patch("audio_service.router.get_whisper_model", return_value=_OmLoopWhisper()),
            patch("audio_service.translator.GoogleTranslator", _BrokenGoogle),
            patch("audio_service.translator.MyMemoryTranslator", _BrokenMM),
        ):
            res = _asgi_upload("/api/audio/transcribe", "mr_om_loop.wav", buf.getvalue(), language="auto")
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertNotIn("om", body["transcript"].lower().split())
        self.assertNotEqual(body["original_transcript"], "ॐ")
        self.assertIn("landing page", body["transcript"].lower())
        self.assertIn("course details", body["transcript"].lower())
        self.assertIn("next month", body["transcript"].lower())

    def test_romanized_regional_languages_detection_and_translation(self) -> None:
        from audio_service.translator import detect_script, translate_to_clean_english

        samples = {
            "ta": ("Enakku oru business website venum", "roman_tamil", "I need a business website"),
            "gu": ("Mare ek website joiye che", "roman_gujarati", "I need a website"),
        }

        class _MockMMRegional:
            def __init__(self, source: str = "auto", target: str = "en-US") -> None:
                self.source = source

            def translate(self, text: str) -> str:
                low = text.lower()
                for _code, (src_t, _scr, en_t) in samples.items():
                    if src_t.lower() in low:
                        return en_t
                return "I need a website"

        class _BrokenGoogle:
            def __init__(self, *a, **kw) -> None:
                pass

            def translate(self, text: str) -> str:
                raise ConnectionError("offline")

        with (
            patch("audio_service.translator.GoogleTranslator", _BrokenGoogle),
            patch("audio_service.translator.MyMemoryTranslator", _MockMMRegional),
        ):
            for code, (src_t, expected_script, expected_en) in samples.items():
                self.assertEqual(detect_script(src_t), expected_script)
                res = translate_to_clean_english(src_t, source_lang=code, input_mode="audio")
                self.assertTrue(res["translation_applied"])
                self.assertEqual(res["translated_text"], expected_en)

    def test_language_rule_registry_and_loanwords(self) -> None:
        from audio_service.translator import (
            LANGUAGE_RULES,
            SUPPORTED_LANGUAGES,
            _roman_hinglish_to_devanagari,
            detect_language_rule,
            dispatch_translation,
            resolve_language_spec,
        )

        # Every supported language maps cleanly inside LANGUAGE_RULES / dispatch_translation
        for tag in ("roman_hinglish", "roman_marathi", "devanagari", "tamil", "gujarati", "spanish", "french", "chinese"):
            self.assertIn(tag, LANGUAGE_RULES)
        for removed_tag in ("urdu_arabic", "telugu", "bengali", "roman_telugu", "roman_bengali"):
            self.assertNotIn(removed_tag, LANGUAGE_RULES)

        for code in ("auto", "en", "hinglish", "hi", "mr", "ta", "gu", "es", "fr", "zh"):
            self.assertIn(code, SUPPORTED_LANGUAGES)

        # Loanwords embedded inside Hinglish remain untouched in Latin script when preparing for translation
        prep = _roman_hinglish_to_devanagari("Mujhe ek landing page with logo and user login banwana hai")
        for loanword in ("landing", "page", "logo", "user", "login"):
            self.assertIn(loanword, prep.lower())

        rule, _prep, src = detect_language_rule("Necesito una landing page sencilla", resolve_language_spec("auto"), "spanish")
        self.assertIsNotNone(rule)
        self.assertEqual(src, "es")
        en_res = dispatch_translation("Build a landing page with clean layout.", source_lang="en", input_mode="typed")
        self.assertFalse(en_res["translation_applied"])

    def test_phonetic_audio_marathi_normalization_and_english_guard(self) -> None:
        from audio_service.translator import translate_to_clean_english

        variants = (
            "Amcha Coaching class at the lake is a landing piece by the lake. "
            "Kursachhi Mahiti Meepathamin will final launch for Chha Mahinayat Kharu.",
            "Amca coaching class at hik landing pizbana wait se ahi. "
            "Kursachhi Mahiti mi Patamin, when final loans for cha Mahinayat Karu.",
            "Amcha Coaching class at the lake is a landing piece by the lake. "
            "Kursachhi details Meepathamin will final launch for Chha Mahinayat Kharu.",
        )
        for raw in variants:
            res = translate_to_clean_english(raw, source_lang="hi", input_mode="audio")
            low = res["translated_text"].lower()
            self.assertTrue(res["translation_applied"], raw)
            self.assertEqual(res["original_text"], raw)
            self.assertIn("landing page", low)
            self.assertIn("coaching class", low)
            self.assertIn("course details", low)
            self.assertIn("final launch", low)
            self.assertIn("next month", low)
            for leftover in ("at the lake", "landing piece", "mahinayat", "kursachhi", "meepathamin"):
                self.assertNotIn(leftover, low)

        # Normal typed or spoken English without phonetic Indic cues must stay untouched
        for ok_en in (
            "Meet us at the lake house by Friday.",
            "Build a landing piece for our lakeside resort.",
        ):
            typed_res = translate_to_clean_english(ok_en, source_lang="auto", input_mode="typed")
            self.assertFalse(typed_res["translation_applied"])
            self.assertEqual(typed_res["translated_text"], ok_en)
            audio_res = translate_to_clean_english(ok_en, source_lang="auto", input_mode="audio")
            self.assertFalse(audio_res["translation_applied"])
            self.assertEqual(audio_res["translated_text"], ok_en)

    def test_conversational_hinglish_feedback_and_variant_normalization(self) -> None:
        from unittest.mock import patch
        from audio_service.translator import translate_to_clean_english

        class _OfflineGoogle:
            def __init__(self, *a, **kw) -> None:
                pass

            def translate(self, text: str) -> str:
                raise ConnectionError("offline")

        sample = (
            "Yaar, jo Instagram posts tumne bheje the na, overall achhe hain. "
            "Bas thode zyada formal lag rahe hain. Hamara brand thoda fun and relatable hai, you know? "
            "Matlab aisa nahi lagna chahiye ki koi corporate company post kar rahi hai. "
            "And colours same rakhna, woh mujhe kaafi pasand aaye. Bas wording and overall vibe thodi change kar do."
        )
        variant = (
            "Yaar, jo Instagram posts tumne bheje the na, overall acche hain. "
            "Bas thode jyada formal lag rahe he. Hamara brand thoda fun and relatable hai, you know? "
            "Mtlb aisa nhi lagna chiye ki koi corporate company post kar rahi he. "
            "And colours same rakhna, wo mujhe kafi pasand aaye. Bas wording and overall vibe thodi change krdo."
        )
        with (
            patch("audio_service.translator.GoogleTranslator", _OfflineGoogle),
            patch("audio_service.translator.MyMemoryTranslator", None),
        ):
            for text_in in (sample, variant):
                res = translate_to_clean_english(text_in, source_lang="auto", input_mode="typed")
                low = res["translated_text"].lower()
                self.assertTrue(res["translation_applied"])
                self.assertIn("instagram posts you sent are overall good", low)
                self.assertIn("too formal", low)
                self.assertIn("our brand is a bit fun and relatable", low)
                self.assertIn("shouldn't look like a corporate company is posting", low)
                self.assertIn("keep the colours the same", low)
                self.assertIn("change the wording and overall vibe a bit", low)
                for broken in ("overall are achhe", "hamara is", "matlab is", "bas are"):
                    self.assertNotIn(broken, low)

    def test_hindi_wrong_script_rescue_and_no_itrans_case_scrambling(self) -> None:
        from unittest.mock import patch
        from audio_service.translator import _offline_devanagari_fallback

        # Never emit mixed-case ITRANS artifacts like "bhI" or "livAra" when offline fallback runs
        cleaned_deva = _offline_devanagari_fallback("मुझे एक सिंपल वेबसाइट चाहिए")
        self.assertNotRegex(cleaned_deva, r"\b[a-z]+[A-Z][a-zA-Z]*\b")

        class _HindiWrongScriptWhisper:
            def detect_language(self, audio_input, vad_filter=True, language_detection_segments=3):
                return ("hi", 0.91, [("hi", 0.91), ("ur", 0.07)])

            def transcribe(self, audio_input, task="transcribe", language=None, **kwargs):
                if task == "translate":
                    return (
                        [SimpleNamespace(
                            text="Look, I need a logo for my new business. The budget is a bit tight right now, so don't quote something too expensive. I want a simple and premium design.",
                            avg_logprob=-0.22,
                            no_speech_prob=0.05,
                        )],
                        SimpleNamespace(language="hi", language_probability=0.91),
                    )
                return (
                    [SimpleNamespace(text="دیکھیے مجھے لوگو چاہیے", avg_logprob=-0.51, no_speech_prob=0.1)],
                    SimpleNamespace(language="hi", language_probability=0.91),
                )

        import os as _os_hi
        with (
            patch.dict(_os_hi.environ, {"WHISPER_MODEL": "small"}),
            patch("audio_service.router.get_whisper_model", return_value=_HindiWrongScriptWhisper()),
            patch("audio_service.router.load_audio_float32", return_value=np.zeros(16000, dtype=np.float32)),
        ):
            res = _asgi_upload("/api/audio/transcribe", "clip.mpeg", b"dummy-mpeg-bytes", language="auto")
            self.assertEqual(res.status_code, 200)
            body = res.json()
            self.assertEqual(body["detected_language"], "hi")
            self.assertTrue(body["translation_applied"])
            self.assertIn("logo for my new business", body["transcript"].lower())
            self.assertNotIn("دیکھیے", body["transcript"])

        # Reconcile Pass-2 homophones when Pass-1 corroborates them
        from audio_service.translator import reconcile_hindi_audio_translation

        pass1 = "دیکھیے مجھے اپنے نائے بزنس کے لیکن لوگوں چاہیے، ابھی بجھے تھے تو کچھ بہت زیادہ مہیں گا، مجھے سمپل اور پریمیم دیکھنے والا دیزائیں چاہیے اور ہاں اگر پہلی بھار میں کچھ پسن نہیں آیا مجھے بار بھر نیے دیزائیں نہیں چاہیے بس تھوڑا آجستانا پر ستا ہے"
        pass2 = "Look, I need a new business for this. If the budget is a little tight, then there will be a lot of money. I need a simple and premium design. And yes, if you don't like anything outside, then you will get a small change. I don't want a new design. I just need to adjust."
        reconciled = reconcile_hindi_audio_translation(pass2, pass1)
        low_r = reconciled.lower()
        self.assertIn("logo for my new business", low_r)
        self.assertIn("budget is a bit tight right now, so don't quote something too expensive", low_r)
        self.assertIn("on the first try", low_r)
        self.assertIn("small changes can be made", low_r)
        self.assertIn("don't want repeated new designs; just minor adjustments might be needed", low_r)
        self.assertNotIn("anything outside", low_r)

        hinglish_p1 = "yar wording or overall vibe change kar do"
        hinglish_p2 = (
            "Guys, whatever Instagram posts you send, the overall is good. "
            "Just a little more formal is looking like. Our brand is a little fun and relatable. You know? "
            "I don't want to waste any corporate company posting. And keep the same color. I like it a lot. "
            "Just change the overall vibe a little."
        )
        smoothed_hg = reconcile_hindi_audio_translation(hinglish_p2, hinglish_p1)
        low_hg = smoothed_hg.lower()
        self.assertIn("instagram posts you sent are overall good", low_hg)
        self.assertIn("they just look a bit too formal", low_hg)
        self.assertIn("it shouldn't look like a corporate company is posting", low_hg)
        self.assertIn("change the wording and overall vibe a little", low_hg)

    def test_multiword_hyphen_loop_sanitize_and_regional_script_rescue(self) -> None:
        from unittest.mock import patch
        from audio_service.translator import sanitize_text_output

        # Multi-word phrase loop with hyphens & Indic vowel marks collapses cleanly
        looped = (
            "In the way, "
            + " ".join(["the Buddha-leave was a scene where"] * 6)
            + " నయాయ నయాయ నయాయ"
        )
        sanitized = sanitize_text_output(looped)
        self.assertEqual(sanitized.lower().count("buddha-leave"), 1)
        self.assertEqual(sanitized.count("నయాయ"), 1)

        class _TeluguRomanWhisper:
            def detect_language(self, audio_input, vad_filter=True, language_detection_segments=3):
                return ("te", 0.92, [("te", 0.92), ("en", 0.04)])

            def transcribe(self, audio_input, task="transcribe", language=None, **kwargs):
                if task == "translate":
                    return (
                        [SimpleNamespace(text="We need a small website for our company.", avg_logprob=-0.2, no_speech_prob=0.05)],
                        SimpleNamespace(language="te", language_probability=0.92),
                    )
                return (
                    [SimpleNamespace(text="Na koo vokak chin na website kavali", avg_logprob=-0.35, no_speech_prob=0.05)],
                    SimpleNamespace(language="te", language_probability=0.92),
                )

        import os as _os_te
        with (
            patch.dict(_os_te.environ, {"WHISPER_MODEL": "small"}),
            patch("audio_service.router.get_whisper_model", return_value=_TeluguRomanWhisper()),
            patch("audio_service.router.load_audio_float32", return_value=np.zeros(16000, dtype=np.float32)),
        ):
            res = _asgi_upload("/api/audio/transcribe", "telugu.mp3", b"dummy", language="auto")
            self.assertEqual(res.status_code, 200)
            # Telugu is no longer supported: a Telugu detection is routed to a retained language, never reported as "te".
            self.assertNotEqual(res.json()["detected_language"], "te")
            self.assertIn(res.json()["detected_language"], SUPPORTED_LANGUAGE_CODES)

        # Contraction spacing normalization
        from audio_service.translator import _polish_english_grammar

        self.assertEqual(
            _polish_english_grammar("But I don' t need it and I don''t want delays. I' ll send it."),
            "But I don't need it and I don't want delays. I'll send it.",
        )

        # Fast-path confident Hindi/Hinglish decoder loops straight to translate without slow multi-lang retries
        calls: list[tuple[str, str | None]] = []

        class _FastLoopHinglishWhisper:
            def detect_language(self, audio_input, vad_filter=True, language_detection_segments=3):
                return ("hi", 0.93, [("hi", 0.93), ("en", 0.03), ("mr", 0.01)])

            def transcribe(self, audio_input, task="transcribe", language=None, **kwargs):
                calls.append((task, language))
                if task == "translate":
                    return (
                        [SimpleNamespace(
                            text="The Instagram posts you sent look good overall, but they seem a little too formal.",
                            avg_logprob=-0.2,
                            no_speech_prob=0.02,
                        )],
                        SimpleNamespace(language="hi", language_probability=0.93),
                    )
                return (
                    [SimpleNamespace(text="यह भी भी भी भी भी भी", avg_logprob=-0.15, no_speech_prob=0.05)],
                    SimpleNamespace(language="hi", language_probability=0.93),
                )

        with (
            patch.dict(_os_te.environ, {"WHISPER_MODEL": "small"}),
            patch("audio_service.router.get_whisper_model", return_value=_FastLoopHinglishWhisper()),
            patch("audio_service.router.load_audio_float32", return_value=np.zeros(16000, dtype=np.float32)),
        ):
            res_fast = _asgi_upload("/api/audio/transcribe", "hinglish.mp3", b"dummy", language="hinglish")
            self.assertEqual(res_fast.status_code, 200)
            self.assertIn("look good overall", res_fast.json()["transcript"].lower())
            self.assertEqual(calls, [("translate", "hi")])

        # English-misdetected Hinglish containing Devanagari triggers Hindi translate rescue
        class _EnMisdetectedHinglishWhisper:
            def detect_language(self, audio_input, vad_filter=True, language_detection_segments=3):
                return ("en", 0.68, [("en", 0.68), ("hi", 0.25)])

            def transcribe(self, audio_input, task="transcribe", language=None, **kwargs):
                if task == "translate":
                    return (
                        [SimpleNamespace(text="We want a fun and relatable brand vibe.", avg_logprob=-0.2, no_speech_prob=0.02)],
                        SimpleNamespace(language="hi", language_probability=0.8),
                    )
                if language == "hi":
                    return (
                        [SimpleNamespace(text="हमारा brand थोड़ा fun and relatable है।", avg_logprob=-0.25, no_speech_prob=0.02)],
                        SimpleNamespace(language="hi", language_probability=0.8),
                    )
                return (
                    [SimpleNamespace(text="You are, Joe Insta-Bran. हमारा brand थोड़ा fun है.", avg_logprob=-0.35, no_speech_prob=0.05)],
                    SimpleNamespace(language="en", language_probability=0.68),
                )

        with (
            patch.dict(_os_te.environ, {"WHISPER_MODEL": "small"}),
            patch("audio_service.router.get_whisper_model", return_value=_EnMisdetectedHinglishWhisper()),
            patch("audio_service.router.load_audio_float32", return_value=np.zeros(16000, dtype=np.float32)),
        ):
            res_en_hg = _asgi_upload("/api/audio/transcribe", "Hinglish.mp3.mpeg", b"dummy", language="hinglish")
            self.assertEqual(res_en_hg.status_code, 200)
            self.assertEqual(res_en_hg.json()["transcript"], "We want a fun and relatable brand vibe.")

    def test_roman_marathi_rescue_and_no_devanagari_leak_from_candidates(self):
        import importlib

        router_mod = importlib.import_module("audio_service.router")
        from audio_service.translator import dispatch_translation

        roman_mr_sample = (
            "Aho, Magccha Mahinya tumi amccha sateze posters banagle hote na "
            "tajstaylamadhe ya Mahinya ce pan banavayet se hain."
        )
        self.assertFalse(router_mod._has_phonetic_marathi_or_indic_roman(roman_mr_sample))
        self.assertTrue(router_mod._needs_regional_translate_rescue(roman_mr_sample, "mr"))
        self.assertTrue(
            router_mod._has_phonetic_marathi_or_indic_roman(
                "Amcha Coaching class at the lake is a landing piece. Kursachhi details Mahinayat Kharu."
            )
        )

        class _DevanagariLeakingTranslator:
            def __init__(self, source="auto", target="en"):
                pass

            def translate(self, value):
                return "Mass-थोड़े our brand कोई"

        # Devanagari emitted inside a remote candidate never leaks into Hinglish fallback output
        with (
            patch("audio_service.translator.GoogleTranslator", _DevanagariLeakingTranslator),
            patch("audio_service.translator._try_mymemory_translate", return_value=None),
        ):
            res = dispatch_translation(
                "Hamara brand thoda fun and relatable hai, you know?",
                source_lang="hinglish",
                input_mode="audio",
            )
            self.assertNotRegex(res["translated_text"], r"[\u0900-\u0D7F]")

    def test_whisper_model_profiles_hinglish_negation_and_regional_roman(self):
        import importlib

        router_mod = importlib.import_module("audio_service.router")
        from audio_service.translator import (
            _polish_english_grammar,
            _roman_hinglish_to_devanagari,
            _strip_invented_currency,
            translate_to_clean_english,
        )

        # Model profiles cap CPU fallback passes on heavier Whisper models
        self.assertEqual(router_mod.get_whisper_model_profile("base")["max_retry_candidates"], 2)
        small_prof = router_mod.get_whisper_model_profile("small")
        self.assertEqual(small_prof["tier"], "small")
        self.assertEqual(small_prof["max_retry_candidates"], 1)
        med_prof = router_mod.get_whisper_model_profile("medium")
        self.assertEqual(med_prof["tier"], "medium")
        self.assertEqual(med_prof["transcribe_beam_size"], 1)
        turbo_prof = router_mod.get_whisper_model_profile("large-v3-turbo")
        self.assertEqual(turbo_prof["tier"], "large")
        self.assertEqual(turbo_prof["transcribe_beam_size"], 1)

        health_res = _asgi_request("GET", "/api/audio/health").json()
        self.assertIn("large-v3-turbo", health_res.get("supported_whisper_models", []))
        self.assertIn("model_tier", health_res)

        # Roman Hinglish preserves English "me" while converting negation "mat" / "mehenga" / "toh"
        prep_hg = _roman_hinglish_to_devanagari(
            "Tell me if budget abhi tight hai toh bahut mehenga mat batana."
        )
        self.assertIn("me ", prep_hg.lower())
        self.assertIn("मत", prep_hg)
        self.assertIn("महँगा", prep_hg)
        self.assertIn("तो", prep_hg)

        # Hinglish audio calque smoothing + no hallucinated Rs
        self.assertEqual(
            _strip_invented_currency("My budget is approximately Rs 2000.", "Mera budget lagbhag 2000 hai."),
            "My budget is approximately 2000.",
        )
        self.assertEqual(
            _strip_invented_currency("Budget is Rs 2000.", "Budget Rs 2000 hai."),
            "Budget is Rs 2000.",
        )
        smoothed = _polish_english_grammar(
            "Krippya, send samples. Website, mobile or laptop, you should work properly in both of them. Basic will be 4-5 pages."
        )
        self.assertNotIn("Krippya", smoothed)
        self.assertIn("both mobile and laptop", smoothed)
        self.assertIn("There will be 4-5 basic pages", smoothed)

        # Offline fallback for Roman Marathi & Roman Tamil works even without remote MT
        with (
            patch("audio_service.translator.GoogleTranslator", None),
            patch("audio_service.translator._try_google_gtx_translate", return_value=None),
            patch("audio_service.translator._try_mymemory_translate", return_value=None),
        ):
            mr_res = translate_to_clean_english(
                "Hello, mala majhya coaching class sathi ek landing page banvaychi aahe. Course chi details mi nantar pathven pan launch pudhchya mahinyat karaycha aahe.",
                source_lang="mr",
                input_mode="typed",
            )
            self.assertIn("landing page", mr_res["translated_text"].lower())
            self.assertNotIn("pathven", mr_res["translated_text"].lower())
            self.assertIn("next month", mr_res["translated_text"].lower())

            ta_res = translate_to_clean_english(
                "Enakku oru chinna business website venum, 4 pages irukkanum, budget romba kammi.",
                source_lang="ta",
                input_mode="typed",
            )
            self.assertEqual(
                ta_res["translated_text"],
                "I need a small business website, 4 pages are needed, budget is very low.",
            )

            gu_res = translate_to_clean_english(
                "Mare ek nani business website joiye chhe, budget ochhu chhe pan design clean hovi joiye.",
                source_lang="gu",
                input_mode="typed",
            )
            self.assertNotIn("chhe", gu_res["translated_text"].lower())
            self.assertNotIn("hovi", gu_res["translated_text"].lower())

        # _needs_hinglish_small_translate must allow Romanized Hinglish tokens like 'Krippya'
        r1_raw = (
            "Namaste, I want to make a good and professional business for my own small business. "
            "Krippya, send some samples to your own business."
        )
        self.assertTrue(router_mod._needs_hinglish_small_translate(r1_raw, [], "hi"))
        self.assertEqual(
            _polish_english_grammar("Want to make a landing page for our coaching class."),
            "We want to make a landing page for our coaching class.",
        )

    def test_default_small_whisper_and_two_check_translation_verifier(self):
        import importlib
        import os

        router_mod = importlib.import_module("audio_service.router")
        from audio_service.translator import translate_to_clean_english

        # 1. Default WHISPER_MODEL is now 'small' with fast capped beam/retry profile
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("WHISPER_MODEL", None)
            # Re-evaluate configured default name without mutating module globals
            self.assertEqual(os.getenv("WHISPER_MODEL", "small"), "small")
        small_prof = router_mod.get_whisper_model_profile("small")
        self.assertEqual(small_prof["transcribe_beam_size"], 1)
        self.assertEqual(small_prof["translate_beam_size"], 1)
        self.assertEqual(small_prof["max_retry_candidates"], 1)

        # 2. Primary-only fast path when clean English has no triggers
        class _CleanMockGoogle:
            def __init__(self, source="auto", target="en"):
                pass

            def translate(self, txt):
                return "I need a simple 4-page landing page."

        with (
            patch.dict(os.environ, {"GROQ_API_KEY": "", "GEMINI_API_KEY": "", "OPENAI_API_KEY": "", "ANTHROPIC_API_KEY": ""}),
            patch("audio_service.translator.GoogleTranslator", _CleanMockGoogle),
        ):
            r_prim = translate_to_clean_english(
                "Necesito una landing page sencilla de 4 páginas.",
                source_lang="es",
                input_mode="typed",
            )
            self.assertEqual(r_prim["verification_method"], "primary_only")
            self.assertEqual(r_prim["translated_text"], "I need a simple 4-page landing page.")

        # 3. Triggered cross-check rescues dropped negation / calque using secondary translation
        with (
            patch.dict(os.environ, {"GROQ_API_KEY": "", "GEMINI_API_KEY": "", "OPENAI_API_KEY": "", "ANTHROPIC_API_KEY": ""}),
            patch("audio_service.translator.GoogleTranslator", _CleanMockGoogle),
        ):
            r_flip = translate_to_clean_english(
                "मुझे बार-बार नया डिज़ाइन नहीं चाहिए।",
                source_lang="hi",
                input_mode="audio",
                secondary_translation="I need a simple 4-page landing page without repeated new designs.",
            )
            self.assertEqual(r_flip["verification_method"], "cross_check")
            self.assertIn("without", r_flip["translated_text"].lower())

        class _DroppedNegGoogle:
            def __init__(self, source="auto", target="en"):
                pass

            def translate(self, txt):
                return "The budget is tight so quote very expensive."

        with (
            patch.dict(os.environ, {"GROQ_API_KEY": "", "GEMINI_API_KEY": "", "OPENAI_API_KEY": "", "ANTHROPIC_API_KEY": ""}),
            patch("audio_service.translator.GoogleTranslator", _DroppedNegGoogle),
            patch(
                "audio_service.translator._try_mymemory_translate",
                return_value="The budget is tight so don't quote too expensive.",
            ),
        ):
            r_mm_cross = translate_to_clean_english(
                "Budget tight hai toh bahut mehenga mat batana.",
                source_lang="hinglish",
                input_mode="typed",
            )
            self.assertEqual(r_mm_cross["verification_method"], "cross_check")
            self.assertIn("don't quote too expensive", r_mm_cross["translated_text"].lower())

        # 4. Configured LLM invokes Check 2 verifier ('llm_two_check')
        with (
            patch.dict(os.environ, {"GROQ_API_KEY": "test-key"}),
            patch("audio_service.translator._try_llm_translate", return_value=None),
            patch("audio_service.translator.GoogleTranslator", _CleanMockGoogle),
            patch(
                "audio_service.translator._try_llm_verify_translation",
                return_value="I need a simple 4-page landing page by tomorrow.",
            ),
        ):
            r_llm = translate_to_clean_english(
                "Necesito una landing page sencilla de 4 páginas para mañana.",
                source_lang="es",
                input_mode="typed",
            )
            self.assertEqual(r_llm["verification_method"], "llm_two_check")
            self.assertIn("4-page landing page by tomorrow", r_llm["translated_text"])

    def test_check2_secondary_calls_run_concurrently_and_skip_clean_parity(self) -> None:
        import time
        from threading import Barrier
        from audio_service.translator import _verify_translation_two_check

        barrier = Barrier(2)

        def _secondary(text: str, *args) -> str:
            barrier.wait(timeout=1.0)
            return "Keep the same layout and colours, with 4 pages."

        started = time.perf_counter()
        with (
            patch("audio_service.translator._try_mymemory_translate", side_effect=_secondary),
            patch("audio_service.translator._try_google_gtx_translate", side_effect=_secondary),
        ):
            verified, method = _verify_translation_two_check(
                source_text="Keep the same layout and colours, with 4 pages.",
                draft_en="Keep the layout; pages are needed.",
                raw_original="Keep the same layout and colours, with 4 pages.",
                source_lang="gu",
                input_mode="audio",
                low_confidence=True,
                protected_prep="native source",
                detected_script="gujarati",
            )
        self.assertLess(time.perf_counter() - started, 2.5)
        self.assertEqual(method, "cross_check")
        self.assertIn("layout", verified.lower())

        with (
            patch("audio_service.translator._try_mymemory_translate", side_effect=AssertionError("redundant Check-2 call")),
            patch("audio_service.translator._try_google_gtx_translate", side_effect=AssertionError("redundant Check-2 call")),
        ):
            verified, method = _verify_translation_two_check(
                source_text="I need a simple 4-page website by Friday.",
                draft_en="I need a simple 4-page website by Friday.",
                raw_original="I need a simple 4-page website by Friday.",
                source_lang="en",
                input_mode="audio",
                protected_prep="already faithful",
                detected_script=None,
            )
        self.assertEqual(method, "primary_only")
        self.assertEqual(verified, "I need a simple 4-page website by Friday.")

    def test_small_medium_translate_first_vad_and_degenerate_fallback(self) -> None:
            import os

            router_mod = sys.modules["audio_service.router"]
            buf = io.BytesIO()
            with wave.open(buf, "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(16000)
                wf.writeframes(np.zeros(1600, dtype="<i2").tobytes())
            wav_bytes = buf.getvalue()

            class _TranslateFirstWhisper:
                def __init__(self, translate_text: str) -> None:
                    self.translate_text = translate_text
                    self.calls: list[dict] = []

                def detect_language(self, audio_input, vad_filter=True, language_detection_segments=3):
                    return ("hi", 0.96, [("hi", 0.96)])

                def transcribe(self, audio_input, task="transcribe", language=None, **kwargs):
                    self.calls.append({"task": task, "language": language, **kwargs})
                    text = self.translate_text if task == "translate" else "J'ai besoin d'un site web propre pour mon restaurant."
                    return (
                        [SimpleNamespace(text=text, avg_logprob=-0.2, no_speech_prob=0.02)] if text else [],
                        SimpleNamespace(language=language or "fr", language_probability=0.96),
                    )

            env = {
                "WHISPER_MODEL": "small",
                "GROQ_API_KEY": "",
                "GEMINI_API_KEY": "",
                "OPENAI_API_KEY": "",
                "ANTHROPIC_API_KEY": "",
            }
            language_cases = (
                ("mr", "mr"),
                ("hinglish", "hi"),
            )
            for requested_language, whisper_language in language_cases:
                with self.subTest(language=requested_language):
                    mock = _TranslateFirstWhisper("I need a clean restaurant website by Friday.")
                    with (
                        patch.dict(os.environ, env),
                        patch.object(router_mod, "_whisper_model", mock),
                        patch.object(router_mod, "get_whisper_model", return_value=mock),
                    ):
                        response = _asgi_upload(
                            "/api/audio/transcribe", "small_clip.wav", wav_bytes, requested_language
                        )
                    self.assertEqual(response.status_code, 200)
                    self.assertEqual(response.json()["transcript"], "I need a clean restaurant website by Friday.")
                    self.assertEqual([call["task"] for call in mock.calls], ["translate"])
                    self.assertEqual(mock.calls[0]["language"], whisper_language)
                    self.assertEqual(mock.calls[0]["beam_size"], 1)
                    self.assertEqual(mock.calls[0]["best_of"], 1)
                    self.assertEqual(
                        mock.calls[0]["vad_parameters"],
                        {"min_silence_duration_ms": 400, "speech_pad_ms": 350},
                    )
                    self.assertIs(mock.calls[0]["without_timestamps"], False)

            # Spanish, French and Chinese: one native Whisper decode, then text translation; the native transcript
            # stays as the original. No Whisper translate pass unless every text translator fails.
            native_texts = {
                "es": "Necesito una página web limpia para mi restaurante antes del viernes.",
                "fr": "J'ai besoin d'un site web propre pour mon restaurant avant vendredi.",
                "zh": "我需要在星期五之前为我的餐厅做一个干净的网站。",
            }

            class _NativeWhisper(_TranslateFirstWhisper):
                def __init__(self, native_text: str, translate_text: str, detected: str) -> None:
                    super().__init__(translate_text)
                    self.native_text = native_text
                    self.detected = detected

                def detect_language(self, audio_input, vad_filter=True, language_detection_segments=3):
                    return (self.detected, 0.97, [(self.detected, 0.97)])

                def transcribe(self, audio_input, task="transcribe", language=None, **kwargs):
                    self.calls.append({"task": task, "language": language, **kwargs})
                    text = self.translate_text if task == "translate" else self.native_text
                    return (
                        [SimpleNamespace(text=text, avg_logprob=-0.2, no_speech_prob=0.02)],
                        SimpleNamespace(language=language or self.detected, language_probability=0.97),
                    )

            class _EnglishGoogle:
                def __init__(self, source="auto", target="en"):
                    pass

                def translate(self, text):
                    return "I need a clean website for my restaurant before Friday."

            for code, native in native_texts.items():
                for requested in (code, "auto"):
                    with self.subTest(native=code, requested=requested):
                        mock = _NativeWhisper(native, "unused whisper translation", code)
                        with (
                            patch.dict(os.environ, env),
                            patch.object(router_mod, "_whisper_model", mock),
                            patch.object(router_mod, "get_whisper_model", return_value=mock),
                            patch("audio_service.translator.GoogleTranslator", _EnglishGoogle),
                            patch("audio_service.translator._try_mymemory_translate", return_value=None),
                            patch("audio_service.translator._try_google_gtx_translate", return_value=None),
                        ):
                            response = _asgi_upload("/api/audio/transcribe", "native.wav", wav_bytes, requested)
                        body = response.json()
                        self.assertEqual(response.status_code, 200)
                        self.assertEqual(body["detected_language"], code)
                        self.assertEqual(body["original_transcript"], native)
                        self.assertEqual(body["transcript"], "I need a clean website for my restaurant before Friday.")
                        self.assertIs(body["translation_applied"], True)
                        self.assertEqual([call["task"] for call in mock.calls], ["transcribe"])
                        self.assertEqual(mock.calls[0]["language"], code)

            medium_mock = _NativeWhisper(native_texts["fr"], "unused", "fr")
            with (
                patch.dict(os.environ, {**env, "WHISPER_MODEL": "medium"}),
                patch.object(router_mod, "_whisper_model", medium_mock),
                patch.object(router_mod, "get_whisper_model", return_value=medium_mock),
                patch("audio_service.translator.GoogleTranslator", _EnglishGoogle),
            ):
                medium_response = _asgi_upload("/api/audio/transcribe", "medium_clip.wav", wav_bytes, "fr")
            self.assertEqual(medium_response.status_code, 200)
            self.assertEqual([call["task"] for call in medium_mock.calls], ["transcribe"])
            self.assertEqual(medium_mock.calls[0]["language"], "fr")

            class _DownGoogle:
                def __init__(self, source="auto", target="en"):
                    pass

                def translate(self, text):
                    raise RuntimeError("offline")

            # Every text translator down: Whisper translate fills in, the native transcript is still the original.
            offline_mock = _NativeWhisper(native_texts["zh"], "I need a clean restaurant website by Friday.", "zh")
            with (
                patch.dict(os.environ, env),
                patch.object(router_mod, "_whisper_model", offline_mock),
                patch.object(router_mod, "get_whisper_model", return_value=offline_mock),
                patch("audio_service.translator.GoogleTranslator", _DownGoogle),
                patch("audio_service.translator._try_mymemory_translate", return_value=None),
                patch("audio_service.translator._try_google_gtx_translate", return_value=None),
            ):
                offline_response = _asgi_upload("/api/audio/transcribe", "offline.wav", wav_bytes, "zh")
            self.assertEqual(offline_response.status_code, 200)
            self.assertEqual(offline_response.json()["transcript"], "I need a clean restaurant website by Friday.")
            self.assertEqual(offline_response.json()["original_transcript"], native_texts["zh"])
            self.assertEqual([call["task"] for call in offline_mock.calls], ["transcribe", "translate"])

            # Native decode looping: Whisper translate is the fallback, as before.
            fallback_mock = _NativeWhisper("ॐ ॐ ॐ ॐ ॐ ॐ ॐ ॐ", "I need a clean restaurant website by Friday.", "fr")

            class _OfflineSafeGoogle:
                def __init__(self, source="auto", target="en"):
                    pass

                def translate(self, text):
                    return "I need a clean restaurant website by Friday."

            with (
                patch.dict(os.environ, env),
                patch.object(router_mod, "_whisper_model", fallback_mock),
                patch.object(router_mod, "get_whisper_model", return_value=fallback_mock),
                patch("audio_service.translator.GoogleTranslator", _OfflineSafeGoogle),
            ):
                fallback_response = _asgi_upload("/api/audio/transcribe", "fallback.wav", wav_bytes, "fr")
            self.assertEqual(fallback_response.status_code, 200)
            self.assertEqual(fallback_response.json()["transcript"], "I need a clean restaurant website by Friday.")
            self.assertEqual([call["task"] for call in fallback_mock.calls], ["transcribe", "translate"])
            self.assertEqual(
                fallback_mock.calls[1]["vad_parameters"],
                {"min_silence_duration_ms": 400, "speech_pad_ms": 350},
            )

    def test_indic_small_audio_uses_direct_english_translation(self) -> None:
        import os
        router_mod = sys.modules["audio_service.router"]

        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(16000)
            wf.writeframes((np.zeros(1600)).astype("<i2").tobytes())
        wav_bytes = buf.getvalue()

        class _DevaWithCalqueGoogle:
            def __init__(self, *a, **kw) -> None:
                pass

            def translate(self, text: str) -> str:
                if "लोगो" in text or "बिसन्स" in text:
                    return (
                        "Look, I need a logo for my new business. The budget is tight, "
                        "so don't quote something too expensive."
                    )
                if "வீடியோ" in text:
                    return (
                        "Can you finish this video by tomorrow? You haven't included the clips where I've appeared. "
                        "Please send me a preview first."
                    )
                return text

        class _HindiSmallWhisper:
            def __init__(self) -> None:
                self.calls: list[dict] = []

            def detect_language(self, audio_input, vad_filter=True, language_detection_segments=3):
                return ("hi", 0.99, [("hi", 0.99)])

            def transcribe(self, audio_input, task="transcribe", language=None, **kwargs):
                self.calls.append({"task": task, "language": language, **kwargs})
                if task == "translate":
                    return (
                        [SimpleNamespace(
                            text="Look, I need a logo for my new business. The budget is tight, so don't quote something too expensive.",
                            avg_logprob=-0.22,
                            no_speech_prob=0.05,
                        )],
                        SimpleNamespace(language="hi", language_probability=0.99),
                    )
                return (
                    [SimpleNamespace(
                        text="देखिए, मुझे अपने नए बिज़नेस के लिए एक लोगो चाहिए। बजट थोड़ा tight है, इसलिए ज़्यादा महँगा मत बताइएगा।",
                        avg_logprob=-0.35,
                        no_speech_prob=0.05,
                    )],
                    SimpleNamespace(language="hi", language_probability=0.99),
                )

        class _TamilSmallWhisper:
            def __init__(self) -> None:
                self.calls: list[dict] = []

            def detect_language(self, audio_input, vad_filter=True, language_detection_segments=3):
                return ("ta", 0.99, [("ta", 0.99)])

            def transcribe(self, audio_input, task="transcribe", language=None, **kwargs):
                self.calls.append({"task": task, "language": language, **kwargs})
                if task == "translate":
                    return (
                        [SimpleNamespace(
                            text="Can you finish this video tomorrow?",
                            avg_logprob=-0.25,
                            no_speech_prob=0.05,
                        )],
                        SimpleNamespace(language="ta", language_probability=0.99),
                    )
                return (
                    [SimpleNamespace(
                        text="இந்த வீடியோவை நாளைக்குள் முடிக்க முடியுமா? நீங்கள் நான் நடித்த clips-ஐ சேர்க்கவில்லை. முதலில் ஒரு preview அனுப்புங்கள்.",
                        avg_logprob=-0.25,
                        no_speech_prob=0.05,
                    )],
                    SimpleNamespace(language="ta", language_probability=0.99),
                )

        class _MarathiWrongScriptSmallWhisper:
            def __init__(self) -> None:
                self.transcribe_languages: list[str] = []

            def detect_language(self, audio_input, vad_filter=True, language_detection_segments=3):
                return ("mr", 0.99, [("mr", 0.99), ("hi", 0.005)])

            def transcribe(self, audio_input, task="transcribe", language=None, **kwargs):
                self.transcribe_languages.append(f"{task}:{language}")
                if task == "translate":
                    return (
                        [SimpleNamespace(
                            text="Make posters for our event tomorrow. I will send details soon.",
                            avg_logprob=-0.24,
                            no_speech_prob=0.05,
                        )],
                        SimpleNamespace(language="mr", language_probability=0.99),
                    )
                return (
                    [SimpleNamespace(
                        text="మారిని నీన పి్న కి సి వా లి బి తి ది ర్ ఇర యా ఆర అంద టి గా",
                        avg_logprob=-0.95,
                        no_speech_prob=0.05,
                    )],
                    SimpleNamespace(language="mr", language_probability=0.99),
                )

        env_small = {
            "WHISPER_MODEL": "small",
            "GROQ_API_KEY": "",
            "GEMINI_API_KEY": "",
            "OPENAI_API_KEY": "",
            "ANTHROPIC_API_KEY": "",
        }
        hi_mock = _HindiSmallWhisper()
        with (
            patch.dict(os.environ, env_small),
            patch.object(router_mod, "_whisper_model", hi_mock),
            patch.object(router_mod, "get_whisper_model", return_value=hi_mock),
            patch("audio_service.translator.GoogleTranslator", _DevaWithCalqueGoogle),
            patch("audio_service.translator._try_mymemory_translate", return_value=None),
        ):
            r_hi = _asgi_upload("/api/audio/transcribe", "hindi.wav", wav_bytes, "auto")
        self.assertEqual(r_hi.status_code, 200)
        d_hi = r_hi.json()
        self.assertIn("logo for my new business", d_hi["transcript"].lower())
        self.assertIn("don't quote something too expensive", d_hi["transcript"].lower())
        self.assertNotIn("bison", d_hi["transcript"].lower())
        # Hindi English comes from Whisper's own translation; the Devanagari transcript stays as the original.
        self.assertEqual([call["task"] for call in hi_mock.calls], ["transcribe", "translate"])
        self.assertEqual(d_hi["verification_method"], "whisper_translate")
        self.assertIsNone(hi_mock.calls[0]["initial_prompt"])
        self.assertIn("लोगो", d_hi["original_text"])

        ta_mock = _TamilSmallWhisper()
        with (
            patch.dict(os.environ, env_small),
            patch.object(router_mod, "_whisper_model", ta_mock),
            patch.object(router_mod, "get_whisper_model", return_value=ta_mock),
            patch("audio_service.translator.GoogleTranslator", _DevaWithCalqueGoogle),
            patch("audio_service.translator._try_mymemory_translate", return_value=None),
        ):
            r_ta = _asgi_upload("/api/audio/transcribe", "tamil.wav", wav_bytes, "auto")
        self.assertEqual(r_ta.status_code, 200)
        d_ta = r_ta.json()
        self.assertIn("clips where i've appeared", d_ta["transcript"].lower())
        self.assertIn("வீடியோ", d_ta["original_text"])
        self.assertEqual([call["task"] for call in ta_mock.calls], ["transcribe"])
        self.assertIsNone(ta_mock.calls[0]["initial_prompt"])

        mr_mock = _MarathiWrongScriptSmallWhisper()
        with (
            patch.dict(os.environ, env_small),
            patch.object(router_mod, "_whisper_model", mr_mock),
            patch.object(router_mod, "get_whisper_model", return_value=mr_mock),
            patch("audio_service.translator.GoogleTranslator", _DevaWithCalqueGoogle),
            patch("audio_service.translator._try_mymemory_translate", return_value=None),
        ):
            r_mr = _asgi_upload("/api/audio/transcribe", "marathi.wav", wav_bytes, "auto")
        self.assertEqual(r_mr.status_code, 200)
        d_mr = r_mr.json()
        self.assertIn("posters", d_mr["transcript"].lower())
        self.assertEqual(mr_mock.transcribe_languages, ["translate:mr"])

    def test_small_hindi_tamil_translate_fallback_for_invalid_native_output(self) -> None:
        import os

        router_mod = sys.modules["audio_service.router"]
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(16000)
            wf.writeframes(np.zeros(1600, dtype="<i2").tobytes())
        wav_bytes = buf.getvalue()

        class _NativeThenTranslateWhisper:
            def __init__(self, language: str, native_text: str, english_text: str) -> None:
                self.language = language
                self.native_text = native_text
                self.english_text = english_text
                self.calls: list[dict] = []

            def detect_language(self, audio_input, **kwargs):
                return (self.language, 0.99, [(self.language, 0.99)])

            def transcribe(self, audio_input, task="transcribe", language=None, **kwargs):
                self.calls.append({"task": task, "language": language, **kwargs})
                text = self.native_text if task == "transcribe" else self.english_text
                segments = [SimpleNamespace(text=text, avg_logprob=-0.2, no_speech_prob=0.02)] if text else []
                return segments, SimpleNamespace(language=self.language, language_probability=0.99)

        env = {
            "WHISPER_MODEL": "small",
            "GROQ_API_KEY": "",
            "GEMINI_API_KEY": "",
            "OPENAI_API_KEY": "",
            "ANTHROPIC_API_KEY": "",
        }
        cases = (
            (
                "hi",
                "अगर पहली बहर में कुछ पसन नहीं आँ तो चोटे मोते बड़ा वो पहेंगे ना, मुझे बार बार नहीं देजाए नहीं जाएए, बस तोड़ा अज्जस कर ना पर सकता है।",
                "I want people who are new to my business. If the budget is a little tight, then don't tell me that it will be too expensive. I want a simple and premium design. If I don't like something for the first time, then I won't be able to make any changes. I don't want a new design again and again. I just need to adjust a little.",
                "The budget is a bit tight right now, so don't quote something too expensive",
            ),
            (
                "ta",
                "ॐ ॐ ॐ ॐ",
                "You haven't included the clips where I've appeared.",
                "You haven't included the clips where I've appeared.",
            ),
        )
        for language, native_text, english_text, expected_text in cases:
            with self.subTest(language=language):
                mock = _NativeThenTranslateWhisper(language, native_text, english_text)
                with (
                    patch.dict(os.environ, env),
                    patch.object(router_mod, "_whisper_model", mock),
                    patch.object(router_mod, "get_whisper_model", return_value=mock),
                ):
                    response = _asgi_upload("/api/audio/transcribe", f"{language}.wav", wav_bytes, language)
                self.assertEqual(response.status_code, 200)
                self.assertIn(expected_text.lower(), response.json()["transcript"].lower())
                if language == "hi":
                    transcript = response.json()["transcript"].lower()
                    self.assertIn("small changes can be made", transcript)
                    self.assertIn("repeated new designs", transcript)
                # Hindi first tries an English decode of the rejected audio; this mock answers it with Devanagari,
                # so it is rejected and Whisper task='translate' runs as before.
                expected_tasks = ["transcribe", "transcribe", "translate"] if language == "hi" else ["transcribe", "translate"]
                self.assertEqual([call["task"] for call in mock.calls], expected_tasks)
                if language == "hi":
                    self.assertEqual(mock.calls[1]["language"], "en")
                self.assertIsNone(mock.calls[0]["initial_prompt"])
                self.assertEqual(mock.calls[-1]["beam_size"], 1)
                self.assertEqual(mock.calls[-1]["best_of"], 1)
                self.assertEqual(
                    mock.calls[-1]["vad_parameters"],
                    {"min_silence_duration_ms": 400, "speech_pad_ms": 350},
                )

        # Garbled (not looping) Hindi with a clean English decode: the English decode is the translation, the
        # Devanagari stays the original and is flagged as unreliable. A beam-5 task='translate' pass runs and is used
        # only when it is clean English that keeps the decode's negation.
        garbled = "अगर पहली बहर में कुछ पस्चन नहीं आँए तो चोटे मोडे बडला वो पाएंगे ना, मुझे बार नहीं डिजाए नहीं बस तोड़ा अज्जस करना पर सकता है।"
        english = "The budget is a little tight, so don't quote anything too expensive. I don't need a new design, just small changes."

        class _GarbledHindi:
            def __init__(self, translated: str | None = None) -> None:
                self.calls: list[tuple[str, str]] = []
                self.translated = translated

            def detect_language(self, audio_input, **kwargs):
                return ("hi", 0.94, [("hi", 0.94), ("ur", 0.05)])

            def transcribe(self, audio_input, task="transcribe", language=None, **kwargs):
                self.calls.append((task, language))
                text = english if language == "en" else (self.translated or garbled) if task == "translate" else garbled
                return (
                    [SimpleNamespace(text=text, avg_logprob=-0.45, no_speech_prob=0.02)],
                    SimpleNamespace(language=language, language_probability=0.94),
                )

        garbled_mock = _GarbledHindi()
        with (
            patch.dict(os.environ, env),
            patch.object(router_mod, "_whisper_model", garbled_mock),
            patch.object(router_mod, "get_whisper_model", return_value=garbled_mock),
            patch("audio_service.translator._try_mymemory_translate", return_value=None),
            patch("audio_service.translator._try_google_gtx_translate", return_value=None),
        ):
            body = _asgi_upload("/api/audio/transcribe", "hindi.mp3", wav_bytes, "auto").json()
        self.assertEqual(garbled_mock.calls, [("transcribe", "hi"), ("transcribe", "en"), ("translate", "hi")])
        self.assertEqual(body["detected_language"], "hi")
        self.assertIn("don't quote anything too expensive", body["transcript"])
        self.assertEqual(body["original_transcript"], garbled)
        self.assertIn("source_transcript_unreliable", body["quality_flags"])

        for translated, expected in (
            # clean translation that keeps the negation is preferred over the English decode
            ("Budget is a little tight, so don't tell me it's too expensive. If I don't like it, small changes will happen.", "small changes will happen"),
            # a translation that lost the negation is not used
            ("Budget is a little tight, so tell me it's too expensive. Small changes will happen.", "don't quote anything too expensive"),
        ):
            with self.subTest(translated=translated):
                garbled_mock = _GarbledHindi(translated)
                with (
                    patch.dict(os.environ, env),
                    patch.object(router_mod, "_whisper_model", garbled_mock),
                    patch.object(router_mod, "get_whisper_model", return_value=garbled_mock),
                    patch("audio_service.translator._try_mymemory_translate", return_value=None),
                    patch("audio_service.translator._try_google_gtx_translate", return_value=None),
                ):
                    body = _asgi_upload("/api/audio/transcribe", "hindi.mp3", wav_bytes, "auto").json()
                self.assertIn(expected, body["transcript"])
                self.assertEqual(body["original_transcript"], garbled)

    def test_translate_endpoint_retries_then_fails_on_untranslated_output(self) -> None:
        import importlib

        router_mod = importlib.import_module("audio_service.router")

        source = "मला वेबसाइट हवी आहे"
        half = {"original_text": source, "translated_text": "I वेबसाइट हवी आहे", "translation_applied": True}
        good = {"original_text": source, "translated_text": "I want a website", "translation_applied": True}
        payload = json.dumps({"text": source, "source_language": "auto", "input_mode": "typed"}).encode("utf-8")
        headers = [(b"content-type", b"application/json")]
        with patch.object(router_mod, "translate_to_clean_english", side_effect=[half, good]) as tr:
            resp = _asgi_request("POST", "/api/audio/translate", payload, headers)
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()["translated_text"], "I want a website")
        self.assertEqual(tr.call_count, 2)
        with patch.object(router_mod, "translate_to_clean_english", side_effect=[half, half]):
            resp = _asgi_request("POST", "/api/audio/translate", payload, headers)
        self.assertEqual(resp.status_code, 502)

    def test_mms_gujarati_route_and_whisper_fallback(self) -> None:
        import os

        router_mod = sys.modules["audio_service.router"]
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(16000)
            wf.writeframes(np.zeros(1600, dtype="<i2").tobytes())
        wav_bytes = buf.getvalue()

        class _MmsRouteWhisper:
            def __init__(self, detected_language: str) -> None:
                self.detected_language = detected_language
                self.calls: list[dict] = []

            def detect_language(self, audio_input, **kwargs):
                return (self.detected_language, 0.98, [(self.detected_language, 0.98)])

            def transcribe(self, audio_input, **kwargs):
                self.calls.append(kwargs)
                return (
                    [SimpleNamespace(text="I need a small business website.", avg_logprob=-0.2, no_speech_prob=0.02)],
                    SimpleNamespace(language=self.detected_language, language_probability=0.98),
                )

        class _NativeScriptGoogle:
            def __init__(self, source="auto", target="en"):
                pass

            def translate(self, text):
                if "મારે" in text:
                    return "I need a small business website."
                return text

        env = {
            "WHISPER_MODEL": "small",
            "GROQ_API_KEY": "",
            "GEMINI_API_KEY": "",
            "OPENAI_API_KEY": "",
            "ANTHROPIC_API_KEY": "",
        }
        for request_language, detected_language, native_text in (
            ("auto", "gu", "મારે એક નાની વ્યવસાય વેબસાઇટ જોઈએ છે."),
            ("gu", "gu", "મારે એક નાની વ્યવસાય વેબસાઇટ જોઈએ છે."),
        ):
            with self.subTest(language=detected_language):
                mock = _MmsRouteWhisper(detected_language)
                with (
                    patch.dict(os.environ, env),
                    patch.object(router_mod, "_whisper_model", mock),
                    patch.object(router_mod, "get_whisper_model", return_value=mock),
                    patch("audio_service.router._transcribe_with_mms", return_value=native_text) as mms,
                    patch("audio_service.translator.GoogleTranslator", _NativeScriptGoogle),
                    patch("audio_service.translator._try_mymemory_translate", return_value=None),
                ):
                    response = _asgi_upload(
                        "/api/audio/transcribe", f"{detected_language}.wav", wav_bytes, request_language
                    )
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()["transcript"], "I need a small business website.")
                self.assertEqual(response.json()["original_text"], native_text)
                mms.assert_called_once()
                self.assertEqual(mms.call_args.args[1], detected_language)
                self.assertEqual(mock.calls, [])

        fallback_mock = _MmsRouteWhisper("gu")
        with (
            patch.dict(os.environ, env),
            patch.object(router_mod, "_whisper_model", fallback_mock),
            patch.object(router_mod, "get_whisper_model", return_value=fallback_mock),
            patch("audio_service.router._transcribe_with_mms", side_effect=RuntimeError("MMS unavailable")),
        ):
            fallback = _asgi_upload("/api/audio/transcribe", "gu_fallback.wav", wav_bytes, "auto")
        self.assertEqual(fallback.status_code, 200)
        self.assertEqual([call["task"] for call in fallback_mock.calls], ["translate"])
        self.assertEqual(fallback.json()["transcript"], "I need a small business website.")

    def test_typed_english_passthrough_preserves_hinglish_and_indic_translation(self) -> None:
        from audio_service.translator import translate_to_clean_english

        english = "Please send the updated draft tomorrow morning."
        english_result = translate_to_clean_english(english, source_lang="hi", input_mode="typed")
        self.assertFalse(english_result["translation_applied"])
        self.assertEqual(english_result["translated_text"], english)

        translated_sources: list[str] = []

        class _RecordingGoogle:
            def __init__(self, source="auto", target="en"):
                translated_sources.append(source)

            def translate(self, _text):
                return "I need a website built."

        with (
            patch("audio_service.translator._try_llm_translate", return_value=None),
            patch("audio_service.translator.GoogleTranslator", _RecordingGoogle),
            patch("audio_service.translator._try_mymemory_translate", return_value=None),
            patch("audio_service.translator._try_google_gtx_translate", return_value=None),
        ):
            hinglish = translate_to_clean_english("Mujhe ek website banwani hai.", source_lang="hi", input_mode="typed")
            gujarati = translate_to_clean_english("મારે એક વેબસાઇટ જોઈએ.", source_lang="gu", input_mode="typed")
            bengali = translate_to_clean_english("আমার একটি ওয়েবসাইট দরকার।", source_lang="auto", input_mode="typed")

        self.assertTrue(hinglish["translation_applied"])
        self.assertTrue(gujarati["translation_applied"])
        self.assertEqual(translated_sources, ["hi", "gu"])
        # Bengali is no longer supported: typed Bengali is left untouched and never sent to a translator.
        self.assertFalse(bengali["translation_applied"])
        self.assertEqual(bengali["translated_text"], "আমার একটি ওয়েবসাইট দরকার।")
        self.assertEqual(bengali["verification_method"], "unsupported_language")

    def test_mms_quantized_components_cache_and_vad_trim(self) -> None:
        import torch
        from transformers import AutoProcessor, Wav2Vec2ForCTC

        router_mod = sys.modules["audio_service.router"]
        fake_processor = object()

        class _FakeMmsModel:
            def eval(self):
                return self

        fake_model = _FakeMmsModel()
        audio = np.arange(32, dtype=np.float32)
        chunks = [audio[8:24]]
        with (
            patch.object(router_mod, "_mms_cache", {}),
            patch.object(AutoProcessor, "from_pretrained", return_value=fake_processor) as processor_load,
            patch.object(Wav2Vec2ForCTC, "from_pretrained", return_value=fake_model) as model_load,
            patch.object(torch.quantization, "quantize_dynamic", side_effect=lambda model, *args, **kwargs: model) as quantize,
            patch.object(torch, "set_num_threads"),
            patch.object(router_mod, "_build_mms_onnx_artifact", side_effect=RuntimeError("test export fallback")),
        ):
            first = router_mod._load_mms_components("guj")
            second = router_mod._load_mms_components("guj")
            self.assertIs(first[0], second[0])
            self.assertIs(first[1], second[1])
            self.assertEqual(first[0].backend, "torch")
            self.assertIs(first[0].runner, fake_model)
            self.assertIs(first[1], fake_processor)
            self.assertEqual(processor_load.call_count, 1)
            self.assertEqual(model_load.call_count, 1)
            self.assertEqual(processor_load.call_args.args[0], "facebook/mms-1b-all")
            self.assertEqual(model_load.call_args.args[0], "facebook/mms-1b-all")
            self.assertEqual(processor_load.call_args.kwargs["target_lang"], "guj")
            self.assertEqual(model_load.call_args.kwargs["target_lang"], "guj")
            self.assertIs(model_load.call_args.kwargs["ignore_mismatched_sizes"], True)
            self.assertIs(model_load.call_args.kwargs["low_cpu_mem_usage"], True)
            self.assertEqual(quantize.call_count, 1)
            self.assertEqual(quantize.call_args.kwargs["dtype"], torch.qint8)
            self.assertIs(quantize.call_args.kwargs["inplace"], True)
            self.assertEqual(quantize.call_args.args[1], {torch.nn.Linear})

        with (
            patch.object(router_mod, "_mms_cache", {}),
            patch.object(router_mod, "_mms_load_failures", {}),
            patch.object(AutoProcessor, "from_pretrained", side_effect=OSError("missing CTC vocabulary")) as failed_load,
        ):
            with self.assertRaises(OSError):
                router_mod._load_mms_components("guj")
            with self.assertRaises(RuntimeError):
                router_mod._load_mms_components("guj")
            self.assertEqual(failed_load.call_count, 1)

        with (
            patch("faster_whisper.vad.get_speech_timestamps", return_value=[{"start": 8, "end": 24}]) as get_speech,
            patch("faster_whisper.vad.collect_chunks", return_value=(chunks, [])),
        ):
            trimmed = router_mod._vad_trim_audio(audio)
        self.assertTrue(np.array_equal(trimmed, audio[8:24]))
        vad_options = get_speech.call_args.kwargs["vad_options"]
        self.assertEqual(vad_options.min_silence_duration_ms, 400)
        self.assertEqual(vad_options.speech_pad_ms, 350)

    def test_mms_onnx_inference_decodes_int8_session_output(self) -> None:
        import torch

        router_mod = sys.modules["audio_service.router"]

        class _OnnxSession:
            def run(self, _outputs, inputs):
                self.input_values = inputs["input_values"]
                return [np.array([[[0.0, 1.0]]], dtype=np.float32)]

        class _FakeProcessor:
            def __call__(self, _audio, **_kwargs):
                return {"input_values": torch.zeros((1, 8), dtype=torch.float32)}

            def batch_decode(self, predicted_ids):
                self.predicted_ids = predicted_ids
                return ["Gujarati transcript"]

        session = _OnnxSession()
        processor = _FakeProcessor()
        runtime = router_mod._MmsRuntime("onnx", session)
        with patch.object(router_mod, "_mms_cache", {"guj": (runtime, processor)}):
            transcript = router_mod._transcribe_with_mms(np.zeros(16000, dtype=np.float32), "gu")

        self.assertEqual(transcript, "Gujarati transcript")
        self.assertEqual(session.input_values.shape, (1, 8))
        self.assertTrue(np.array_equal(processor.predicted_ids, np.array([[1]])))

    def test_mms_onnx_inference_falls_back_to_quantized_torch(self) -> None:
        import torch
        import weakref

        router_mod = sys.modules["audio_service.router"]

        class _FailingOnnxSession:
            def run(self, _outputs, _inputs):
                raise RuntimeError("unsupported ONNX operator")

        class _FakeMmsModel:
            def __call__(self, **_inputs):
                return SimpleNamespace(logits=torch.tensor([[[0.0, 1.0]]]))

        class _FakeProcessor:
            def __call__(self, _audio, **_kwargs):
                inputs = torch.zeros((1, 8), dtype=torch.float32)
                self.input_values_ref = weakref.ref(inputs)
                return {"input_values": inputs}

            def batch_decode(self, predicted_ids):
                self.predicted_ids = predicted_ids
                return ["Gujarati transcript"]

        fallback_model = _FakeMmsModel()
        processor = _FakeProcessor()
        session = _FailingOnnxSession()
        session_ref = weakref.ref(session)
        runtime = router_mod._MmsRuntime("onnx", session)
        cache = {"guj": (runtime, processor)}
        sessions = {"guj": session}
        del session
        del runtime

        def _load_fallback(_target_lang):
            router_mod.gc.collect()
            self.assertIsNone(session_ref())
            self.assertIsNone(processor.input_values_ref())
            return fallback_model

        with (
            patch.object(router_mod, "_mms_cache", cache),
            patch.object(router_mod, "_onnx_sessions", sessions),
            patch.object(router_mod, "_load_quantized_mms_model", side_effect=_load_fallback) as load_fallback,
        ):
            transcript = router_mod._transcribe_with_mms(np.zeros(16000, dtype=np.float32), "gu")
            updated_runtime = router_mod._mms_cache["guj"][0]

        self.assertEqual(transcript, "Gujarati transcript")
        self.assertEqual(updated_runtime.backend, "torch")
        self.assertIs(updated_runtime.runner, fallback_model)
        load_fallback.assert_called_once_with("guj")
        self.assertNotIn("guj", router_mod._onnx_sessions)

    def test_mms_cache_keeps_only_requested_adapter(self) -> None:
        router_mod = sys.modules["audio_service.router"]
        old_session = object()
        with (
            patch.object(router_mod, "_mms_cache", {"stale": (router_mod._MmsRuntime("onnx", old_session), object())}),
            patch.object(router_mod, "_onnx_sessions", {"stale": old_session}),
            patch.object(router_mod.gc, "collect") as collect,
        ):
            router_mod._release_other_mms_runtimes("guj")
            self.assertNotIn("stale", router_mod._mms_cache)
            self.assertNotIn("stale", router_mod._onnx_sessions)
            collect.assert_called_once()

    def test_english_audio_uses_direct_transcription_without_translation(self) -> None:
        """Routing check (mocked Whisper): English audio is decoded once with task='transcribe' and never translated."""
        import os

        router_mod = sys.modules["audio_service.router"]
        spoken = (
            "Hi, this is Priya Raman. No, no stock photos. Don't use dark colours. "
            "The budget is 1.2 lakh and I'll call at 4 p.m. on the 12th."
        )

        class _EnglishWhisper:
            def __init__(self) -> None:
                self.calls: list[dict] = []

            def detect_language(self, audio_input, **kwargs):
                return ("en", 0.97, [("en", 0.97), ("hi", 0.02)])

            def transcribe(self, audio_input, **kwargs):
                self.calls.append(kwargs)
                return (
                    [SimpleNamespace(text=spoken, avg_logprob=-0.21, no_speech_prob=0.01)],
                    SimpleNamespace(language="en", language_probability=0.97),
                )

        def _forbidden(*_args, **_kwargs):
            raise AssertionError("English audio must not call a translation service")

        class _ForbiddenGoogle:
            def __init__(self, *_args, **_kwargs):
                _forbidden()

        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(16000)
            wf.writeframes(np.zeros(16000, dtype="<i2").tobytes())

        for requested in ("en", "auto"):
            with self.subTest(language=requested):
                mock = _EnglishWhisper()
                with (
                    patch.dict(os.environ, {"WHISPER_MODEL": "small", "GROQ_API_KEY": "configured"}),
                    patch.object(router_mod, "_whisper_model", mock),
                    patch.object(router_mod, "get_whisper_model", return_value=mock),
                    patch("audio_service.translator.GoogleTranslator", _ForbiddenGoogle),
                    patch("audio_service.translator._try_mymemory_translate", side_effect=_forbidden),
                    patch("audio_service.translator._try_google_gtx_translate", side_effect=_forbidden),
                    patch("audio_service.translator._try_llm_translate", side_effect=_forbidden),
                    patch("audio_service.translator._try_llm_verify_translation", side_effect=_forbidden),
                    patch("audio_service.router._transcribe_with_mms", side_effect=_forbidden),
                ):
                    response = _asgi_upload("/api/audio/transcribe", "english.wav", buf.getvalue(), requested)
                self.assertEqual(response.status_code, 200)
                body = response.json()
                self.assertEqual(body["transcript"], spoken)
                self.assertEqual(body["original_transcript"], spoken)
                self.assertEqual(body["detected_language"], "en")
                self.assertFalse(body["translation_applied"])
                self.assertEqual(body["verification_method"], "direct_transcription")
                self.assertEqual(len(mock.calls), 1)
                self.assertEqual(mock.calls[0]["task"], "transcribe")
                self.assertEqual(mock.calls[0]["language"], "en")
                self.assertEqual(mock.calls[0]["beam_size"], 2)

    def test_auto_english_first_pass_falls_back_for_hinglish_speech(self) -> None:
        """Routing check (mocked Whisper): an English decode full of Romanized Hindi is not accepted as English."""
        router_mod = sys.modules["audio_service.router"]
        segments = [SimpleNamespace(text="Mujhe ek website chahiye, budget thoda kam hai, jaldi bhej do.", avg_logprob=-0.3)]

        class _HinglishAsEnglish:
            def detect_language(self, audio_input, **kwargs):
                return ("en", 0.81, [("en", 0.81), ("hi", 0.12)])

            def transcribe(self, audio_input, **kwargs):
                return segments, SimpleNamespace(language="en", language_probability=0.81)

        result, detection = router_mod._auto_english_first_pass(
            _HinglishAsEnglish(), np.zeros(16000, dtype=np.float32), "hinglish.wav"
        )
        self.assertIsNone(result)
        self.assertEqual(detection[0], "en")

    def test_indian_english_detected_as_hindi_is_transcribed_as_english(self) -> None:
        """Routing check (mocked Whisper): when Whisper calls English speech Hindi and the Hindi decode loops, the
        English decode is returned directly with no translator call; Hindi that decodes cleanly is untouched."""
        import os
        router_mod = sys.modules["audio_service.router"]
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(16000)
            wf.writeframes(np.zeros(1600, dtype="<i2").tobytes())
        wav_bytes = buf.getvalue()
        english = "I want to make a professional website for my business. Please share your quotation."

        class _IndianEnglish:
            def __init__(self, hindi_text: str) -> None:
                self.hindi_text = hindi_text
                self.calls: list[tuple[str, str]] = []

            def detect_language(self, audio_input, **kwargs):
                return ("hi", 0.986, [("hi", 0.986), ("en", 0.008)])

            def transcribe(self, audio_input, task="transcribe", language=None, **kwargs):
                self.calls.append((task, language))
                text = english if language == "en" else self.hindi_text
                return (
                    [SimpleNamespace(text=text, avg_logprob=-0.45, no_speech_prob=0.03)],
                    SimpleNamespace(language=language, language_probability=0.986),
                )

        def _forbidden(*_args, **_kwargs):
            raise AssertionError("English must not reach a translator")

        env = {"WHISPER_MODEL": "small", "GROQ_API_KEY": "", "GEMINI_API_KEY": "", "OPENAI_API_KEY": "", "ANTHROPIC_API_KEY": ""}
        looping = _IndianEnglish("अगा अगा अगा अगा अगा अगा अगा अगा अगा अगा अगा अगा अगा अगा अगा अगा अगा अगा अगा अगा")
        with (
            patch.dict(os.environ, env),
            patch.object(router_mod, "_whisper_model", looping),
            patch.object(router_mod, "get_whisper_model", return_value=looping),
            patch("audio_service.translator._try_mymemory_translate", side_effect=_forbidden),
            patch("audio_service.translator._try_google_gtx_translate", side_effect=_forbidden),
            patch("audio_service.translator.GoogleTranslator", side_effect=_forbidden),
        ):
            response = _asgi_upload("/api/audio/transcribe", "record.mp3", wav_bytes, "auto")
        body = response.json()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(body["detected_language"], "en")
        self.assertEqual(body["transcript"], english)
        self.assertEqual(body["original_transcript"], english)
        self.assertIs(body["translation_applied"], False)
        self.assertEqual(body["verification_method"], "direct_transcription")
        self.assertEqual(looping.calls, [("transcribe", "hi"), ("transcribe", "en")])

        hindi = _IndianEnglish("मुझे अपने बिज़नेस के लिए एक प्रोफेशनल वेबसाइट चाहिए।")
        with (
            patch.dict(os.environ, env),
            patch.object(router_mod, "_whisper_model", hindi),
            patch.object(router_mod, "get_whisper_model", return_value=hindi),
            patch("audio_service.translator._try_mymemory_translate", return_value=None),
            patch("audio_service.translator._try_google_gtx_translate", return_value=None),
        ):
            hindi_response = _asgi_upload("/api/audio/transcribe", "hindi.mp3", wav_bytes, "auto")
        self.assertEqual(hindi_response.json()["detected_language"], "hi")
        self.assertNotIn(("transcribe", "en"), hindi.calls)

    def test_translation_quality_flags(self) -> None:
        flags = sys.modules["audio_service.router"]._translation_quality_flags
        self.assertEqual(flags("मुझे महंगा डिज़ाइन नहीं चाहिए, बजट 2000 है।", "I don't want an expensive design, the budget is 2000."), [])
        self.assertEqual(
            flags("मुझे महंगा डिज़ाइन नहीं चाहिए, बजट 2000 है।", "I want an expensive design."),
            ["negation_missing_in_translation", "number_missing_in_translation"],
        )
        self.assertEqual(flags("No quiero animaciones pesadas.", "I don't want heavy animations."), [])
        self.assertEqual(flags("Same English text.", "Same English text."), [])
        self.assertEqual(flags("मेरा बजट लगभग 2,000 है।", "My budget is almost 2000."), [])
        self.assertEqual(flags("बजट 1,50,000 है।", "The budget is 150000."), [])

    def test_marathi_short_translation_retry(self) -> None:
        """Routing check (mocked Whisper): a Marathi translation far too short for the audio is retried once and the
        longer Romanized Marathi is translated as text; a normal-length translation is not retried."""
        import os
        router_mod = sys.modules["audio_service.router"]
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(16000)
            wf.writeframes(np.zeros(1600, dtype="<i2").tobytes())
        wav_bytes = buf.getvalue()
        roman = "Amcha coaching class sathi landing page banvaycha aahe. Final launch pudhchya mahinyat karu."

        class _ShortMarathi:
            def __init__(self, first: str) -> None:
                self.first = first
                self.calls: list[tuple[str, int]] = []

            def detect_language(self, audio_input, **kwargs):
                return ("mr", 0.74, [("mr", 0.74), ("hi", 0.09)])

            def transcribe(self, audio_input, task="transcribe", language=None, beam_size=1, **kwargs):
                self.calls.append((task, beam_size))
                text = self.first if len(self.calls) == 1 else roman
                return (
                    [SimpleNamespace(text=text, avg_logprob=-0.3, no_speech_prob=0.02)],
                    SimpleNamespace(language="mr", language_probability=0.74),
                )

        class _Google:
            def __init__(self, source="auto", target="en"):
                pass

            def translate(self, text):
                return "We are making a landing page for our coaching class. We will do the final launch next month."

        env = {"WHISPER_MODEL": "small", "GROQ_API_KEY": "", "GEMINI_API_KEY": "", "OPENAI_API_KEY": "", "ANTHROPIC_API_KEY": ""}
        thirteen_seconds = np.zeros(13 * 16000, dtype=np.float32)
        for first, expect_retry in (("And the design of the design.", True), ("Yes, make the posters in the same style as last month. The photo is not final yet, so prepare the layout first and keep the colours the same as before.", False)):
            mock = _ShortMarathi(first.strip())
            with (
                patch.dict(os.environ, env),
                patch.object(router_mod, "_whisper_model", mock),
                patch.object(router_mod, "get_whisper_model", return_value=mock),
                patch.object(router_mod, "_prepare_audio_for_inference", return_value=thirteen_seconds),
                patch("audio_service.translator.GoogleTranslator", _Google),
                patch("audio_service.translator._try_mymemory_translate", return_value=None),
                patch("audio_service.translator._try_google_gtx_translate", return_value=None),
            ):
                body = _asgi_upload("/api/audio/transcribe", "marathi.mp3", wav_bytes, "mr").json()
            if expect_retry:
                self.assertEqual(mock.calls, [("translate", 1), ("translate", 3)])
                self.assertEqual(body["original_transcript"], roman)
                self.assertIn("coaching class", body["transcript"])
            else:
                self.assertEqual(len(mock.calls), 1)

    def test_removed_language_detections_route_to_retained_languages(self) -> None:
        router_mod = sys.modules["audio_service.router"]
        urdu_lang, urdu_prob = router_mod._restrict_to_supported_language("ur", 0.6, [("ur", 0.6), ("hi", 0.3)])
        self.assertEqual(urdu_lang, "hi")
        self.assertAlmostEqual(urdu_prob, 0.9)
        self.assertEqual(
            router_mod._restrict_to_supported_language("bn", 0.8, [("bn", 0.8), ("hi", 0.1), ("en", 0.05)]),
            ("hi", 0.1),
        )
        self.assertEqual(
            router_mod._restrict_to_supported_language("te", 0.7, [("te", 0.7), ("ta", 0.2)]), ("ta", 0.2)
        )
        self.assertEqual(router_mod._restrict_to_supported_language("mr", 0.9, [("mr", 0.9)]), ("mr", 0.9))
        self.assertEqual(router_mod._MMS_LANGUAGES, {"gu": "guj"})

    def test_original_speed_audio_by_default(self) -> None:
        router_mod = sys.modules["audio_service.router"]
        audio = np.linspace(-0.2, 0.2, 32000, dtype=np.float32)
        with (
            patch.object(router_mod, "_apply_speech_tempo", side_effect=AssertionError("tempo must be opt-in")),
            patch.object(router_mod, "_vad_trim_audio", side_effect=lambda a: a) as trim,
            patch.object(router_mod, "_SPEECH_TEMPO_ENABLED", False),
        ):
            self.assertIs(router_mod._prepare_audio_for_inference(audio), audio)
            trim.assert_called_once()
        with (
            patch.object(router_mod, "_SPEECH_TEMPO_ENABLED", True),
            patch.object(router_mod, "_vad_trim_audio", side_effect=lambda a: a),
            patch.object(router_mod, "_apply_speech_tempo", return_value=audio[:100]) as tempo,
        ):
            self.assertEqual(router_mod._prepare_audio_for_inference(audio).size, 100)
            tempo.assert_called_once()

    def test_text_cleanup_preserves_numbers_abbreviations_and_typed_english(self) -> None:
        from audio_service.translator import (
            _polish_english_grammar,
            clean_english_transcript,
            sanitize_text_output,
            translate_to_clean_english,
        )

        text = "The budget is 1.2 lakh. I'll call at 4 p.m. to discuss. Visit example.com today."
        self.assertEqual(sanitize_text_output(text), text)
        self.assertEqual(_polish_english_grammar(text), text)
        self.assertEqual(clean_english_transcript(text), text)
        self.assertEqual(clean_english_transcript("No, no, no stock photos."), "No, no, no stock photos.")
        self.assertEqual(clean_english_transcript("Keep it simple. Keep it simple. Thanks."), "Keep it simple. Thanks.")

        def _forbidden(*_args, **_kwargs):
            raise AssertionError("typed English must not be translated")

        with (
            patch("audio_service.translator._try_mymemory_translate", side_effect=_forbidden),
            patch("audio_service.translator._try_google_gtx_translate", side_effect=_forbidden),
            patch("audio_service.translator._try_llm_translate", side_effect=_forbidden),
        ):
            typed = "Put the yoga mat photo on the banner. Budget 1.2 lakh. Logo too"
            result = translate_to_clean_english(typed, source_lang="auto", input_mode="typed")
        self.assertEqual(result["translated_text"], typed)
        self.assertFalse(result["translation_applied"])

    def test_pitch_preserving_audio_tempo_and_ffmpeg_fallback(self) -> None:
        router_mod = sys.modules["audio_service.router"]
        audio = np.linspace(-0.2, 0.2, 3200, dtype=np.float32)
        accelerated = np.linspace(-0.2, 0.2, 2783, dtype=np.float32)
        completed = SimpleNamespace(stdout=accelerated.astype("<f4").tobytes())
        with (
            patch("audio_service.router.find_ffmpeg_binary", return_value="ffmpeg.exe"),
            patch("audio_service.router.subprocess.run", return_value=completed) as ffmpeg_run,
        ):
            actual = router_mod._apply_speech_tempo(audio)
        self.assertTrue(np.array_equal(actual, accelerated))
        self.assertLess(len(actual), len(audio))
        self.assertIn("atempo=1.15", ffmpeg_run.call_args.args[0])
        self.assertEqual(ffmpeg_run.call_args.kwargs["input"], audio.astype("<f4").tobytes())

        with (
            patch("audio_service.router.find_ffmpeg_binary", return_value=None),
            patch("av.filter.Graph", side_effect=RuntimeError("no atempo filter")),
        ):
            self.assertIs(router_mod._apply_speech_tempo(audio), audio)

    def test_french_homophones_layout_preservation(self) -> None:
        from audio_service.translator import clean_whisper_translation, translate_to_clean_english

        french = clean_whisper_translation(
            "I want something a little more worn with less text and more space. I don't want it too fast either."
        )
        self.assertIn("something a little cleaner", french.lower())
        self.assertIn("too empty either", french.lower())
        no_layout_context = clean_whisper_translation("The old coat is something a little more worn.")
        self.assertIn("something a little more worn", no_layout_context.lower())


    def test_hinglish_instagram_colours_and_domain_vocab_prompt(self) -> None:
        import os
        from audio_service.translator import (
            _needs_cross_check,
            _score_english_faithfulness,
            clean_whisper_translation,
            sanitize_text_output,
            translate_to_clean_english,
        )

        router_mod = sys.modules["audio_service.router"]

        # 1) Prompt bleed guard still strips the lightweight vocab initial_prompt cleanly
        leaked = (
            "colours, colors, layout, logo, posters, Instagram, website, budget, preview, wording, vibe. "
            "Keep the colours the same."
        )
        self.assertEqual(sanitize_text_output(leaked), "Keep the colours the same.")
        self.assertEqual(clean_whisper_translation(leaked), "Keep the colours the same.")
        self.assertEqual(
            clean_whisper_translation("I need a small website with a forum to contact customers and a contact forum."),
            "I need a small website with a form to contact customers and a contact form.",
        )
        self.assertEqual(
            clean_whisper_translation("The forum to contact is unclear."),
            "The forum to contact is unclear.",
        )

        # 2) Cross-check detects dropped colour / "classiness" calque and scores colour preservation higher
        raw_deva = (
            "यार, जो Instagram posts तुमने भेजे थे ना, वो overall अच्छे हैं। "
            "बस थोड़े ज़्यादा formal लग रहे हैं। हमारा brand थोड़ा fun and relatable है, you know? "
            "मतलब ऐसा नहीं लगना चाहिए कि कोई corporate company post कर रही है। "
            "और कलर्स सेम रखना, वो मुझे काफी पसंद आए। बस wording और overall vibe थोड़ी change कर दो।"
        )
        dropped_en = (
            "Guys, the Instagram posts you sent are overall good. They just look a bit too formal. "
            "Our brand is a bit fun and relatable, you know? I mean, it shouldn't look like a corporate company is posting. "
            "I really liked the classiness, though. Just change the wording and overall vibe a bit."
        )
        faithful_en = (
            "Guys, the Instagram posts you sent are overall good. They just look a bit too formal. "
            "Our brand is a bit fun and relatable, you know? I mean, it shouldn't look like a corporate company is posting. "
            "And keep the colours the same, I really liked them. Just change the wording and overall vibe a bit."
        )
        self.assertTrue(_needs_cross_check(raw_deva, dropped_en))
        self.assertFalse(_needs_cross_check(raw_deva, faithful_en))
        self.assertGreater(
            _score_english_faithfulness(raw_deva, faithful_en),
            _score_english_faithfulness(raw_deva, dropped_en),
        )

        # Check 2 restores "keep the colours the same" even if primary drops to "classiness"
        class _ClassinessGoogle:
            def __init__(self, *a, **kw) -> None:
                pass

            def translate(self, text: str) -> str:
                return dropped_en

        with (
            patch.dict(os.environ, {"GROQ_API_KEY": "", "GEMINI_API_KEY": "", "OPENAI_API_KEY": "", "ANTHROPIC_API_KEY": ""}),
            patch("audio_service.translator.GoogleTranslator", _ClassinessGoogle),
            patch("audio_service.translator._try_mymemory_translate", return_value=None),
        ):
            r_fix = translate_to_clean_english(raw_deva, source_lang="hi", input_mode="audio")
        self.assertEqual(r_fix["verification_method"], "cross_check")
        self.assertIn("keep the colours the same", r_fix["translated_text"].lower())
        self.assertNotIn("classiness", r_fix["translated_text"].lower())

        # 3) WHISPER_MODEL=small passes domain vocab initial_prompt on transcribe & translate
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(16000)
            wf.writeframes((np.zeros(1600)).astype("<i2").tobytes())
        wav_bytes = buf.getvalue()

        seen_prompts: list[tuple[str, str | None]] = []

        class _HinglishVocabWhisper:
            def detect_language(self, audio_input, vad_filter=True, language_detection_segments=3):
                return ("hi", 0.96, [("hi", 0.96), ("en", 0.03)])

            def transcribe(self, audio_input, task="transcribe", language=None, **kwargs):
                seen_prompts.append((task, kwargs.get("initial_prompt")))
                if task == "translate":
                    return (
                        [SimpleNamespace(text=faithful_en, avg_logprob=-0.20, no_speech_prob=0.05)],
                        SimpleNamespace(language="hi", language_probability=0.96),
                    )
                return (
                    [SimpleNamespace(text=raw_deva, avg_logprob=-0.26, no_speech_prob=0.05)],
                    SimpleNamespace(language="hi", language_probability=0.96),
                )

        mock_hw = _HinglishVocabWhisper()
        with (
            patch.dict(
                os.environ,
                {
                    "WHISPER_MODEL": "small",
                    "GROQ_API_KEY": "",
                    "GEMINI_API_KEY": "",
                    "OPENAI_API_KEY": "",
                    "ANTHROPIC_API_KEY": "",
                },
            ),
            patch.object(router_mod, "_whisper_model", mock_hw),
            patch.object(router_mod, "get_whisper_model", return_value=mock_hw),
            patch("audio_service.translator.GoogleTranslator", _ClassinessGoogle),
            patch("audio_service.translator._try_mymemory_translate", return_value=None),
        ):
            resp = _asgi_upload("/api/audio/transcribe", "ig_hinglish.wav", wav_bytes, "auto")

        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertIn("keep the colours the same", data["transcript"].lower())
        self.assertNotIn("classiness", data["transcript"].lower())
        self.assertEqual(data["verification_method"], "whisper_translate")
        self.assertEqual(data["original_transcript"], raw_deva)
        self.assertEqual([task for task, _ in seen_prompts], ["transcribe", "translate"])
        self.assertIsNone(seen_prompts[0][1])

        # English-outputting passes (task='transcribe' for language='en' and task='translate') receive domain vocab hint on small+
        seen_prompts.clear()
        with (
            patch.dict(os.environ, {"WHISPER_MODEL": "small"}),
            patch.object(router_mod, "_whisper_model", mock_hw),
        ):
            router_mod._transcribe_with_accurate_defaults(mock_hw, np.zeros(1600, dtype=np.float32), "en")
            router_mod._run_whisper_translate(mock_hw, np.zeros(1600, dtype=np.float32), "hi")
        self.assertTrue(any(task == "transcribe" and p and "colours" in p and "instagram" in p.lower() for task, p in seen_prompts))
        self.assertTrue(any(task == "translate" and p and "colours" in p and "instagram" in p.lower() for task, p in seen_prompts))

    def test_default_large_turbo_whisper_fast_profile_and_transcribe_only(self) -> None:
        import os
        import ctranslate2

        router_mod = sys.modules["audio_service.router"]

        # 1) Default WHISPER_MODEL is 'small' with fast single-pass decoding & without_timestamps=False,
        #    while WHISPER_MODEL='large-v3-turbo' keeps strict transcribe-only fast profile
        self.assertEqual(router_mod.WHISPER_MODEL_SIZE, "small")
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("WHISPER_MODEL", None)
            self.assertEqual(router_mod.get_configured_whisper_model_name(), "small")
            small_prof = router_mod.get_whisper_model_profile()
            self.assertEqual(small_prof["tier"], "small")
            self.assertEqual(small_prof["transcribe_beam_size"], 1)
            self.assertEqual(small_prof["translate_beam_size"], 1)
            self.assertEqual(small_prof["max_retry_candidates"], 1)
            self.assertIs(small_prof["supports_translate"], True)
            self.assertIsNone(router_mod._get_regional_small_model())
            health_res = _asgi_request("GET", "/api/audio/health").json()
            self.assertEqual(health_res["whisper_model"], "small")
            self.assertEqual(health_res["model_tier"], "small")
            self.assertIs(health_res["supports_translate"], True)
            self.assertEqual(health_res["max_fallback_passes"], 1)
            self.assertIn("device", health_res)
            self.assertIn("compute_type", health_res)
            self.assertGreaterEqual(health_res["cpu_threads"], 4)

        with patch.dict(os.environ, {"WHISPER_MODEL": "large-v3-turbo"}, clear=False):
            turbo_prof = router_mod.get_whisper_model_profile()
            self.assertEqual(turbo_prof["tier"], "large")
            self.assertEqual(turbo_prof["max_retry_candidates"], 0)
            self.assertIs(turbo_prof["supports_translate"], False)
            self.assertEqual(
                router_mod._run_whisper_translate(object(), np.zeros(1600, dtype=np.float32), "hi"),
                ("", ""),
            )

        # 2) CUDA auto-detection and cpu_threads override
        with patch.object(ctranslate2, "get_cuda_device_count", return_value=1), patch.dict(
            os.environ, {"WHISPER_CPU_THREADS": "6"}, clear=False
        ):
            os.environ.pop("WHISPER_DEVICE", None)
            dev, ctype, threads = router_mod._detect_whisper_runtime()
            self.assertEqual((dev, ctype, threads), ("cuda", "float16", 6))

        with patch.object(ctranslate2, "get_cuda_device_count", return_value=0), patch.dict(
            os.environ, {}, clear=False
        ):
            os.environ.pop("WHISPER_CPU_THREADS", None)
            os.environ.pop("WHISPER_DEVICE", None)
            dev, ctype, threads = router_mod._detect_whisper_runtime()
            self.assertEqual(dev, "cpu")
            self.assertEqual(ctype, "int8")
            self.assertEqual(threads, max(4, (os.cpu_count() or 8) // 2))

        # 3) Fast decoding flags (beam=1, best_of=1, without_timestamps=False, temperature=0.0, vad_filter=True)
        #    and max 1 fallback pass only on empty or hard repetition loop, never task='translate'
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(16000)
            wf.writeframes((np.zeros(1600)).astype("<i2").tobytes())
        wav_bytes = buf.getvalue()

        calls: list[dict] = []

        class _TurboLoopThenRecoverWhisper:
            def detect_language(self, audio_input, vad_filter=True, language_detection_segments=3):
                return ("en", 0.94, [("en", 0.94), ("es", 0.04)])

            def transcribe(self, audio_input, **kwargs):
                calls.append(kwargs)
                if kwargs.get("task") == "translate":
                    raise AssertionError("large-v3-turbo must never invoke task='translate'")
                if len(calls) == 1:
                    return (
                        [SimpleNamespace(text="hello hello hello hello hello", avg_logprob=-1.2, no_speech_prob=0.1)],
                        SimpleNamespace(language="en", language_probability=0.94),
                    )
                return (
                    [SimpleNamespace(text="Build a clean 5-page portfolio website.", avg_logprob=-0.15, no_speech_prob=0.02)],
                    SimpleNamespace(language="en", language_probability=0.94),
                )

        m_mock = _TurboLoopThenRecoverWhisper()
        with (
            patch.dict(os.environ, {"WHISPER_MODEL": "large-v3-turbo"}, clear=False),
            patch.object(router_mod, "_whisper_model", m_mock),
            patch.object(router_mod, "get_whisper_model", return_value=m_mock),
        ):
            resp = _asgi_upload("/api/audio/transcribe", "turbo_loop.wav", wav_bytes, "auto")

        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()["transcript"], "Build a clean 5-page portfolio website.")
        self.assertEqual(len(calls), 2)
        first = calls[0]
        self.assertEqual(first["task"], "transcribe")
        self.assertEqual(first["beam_size"], 1)
        self.assertEqual(first["best_of"], 1)
        self.assertEqual(first["temperature"], 0.0)
        self.assertIs(first["condition_on_previous_text"], False)
        self.assertIs(first["vad_filter"], True)
        self.assertIs(first["without_timestamps"], False)

        # 4) Native Indic passes under large-v3-turbo stay task='transcribe' only, initial_prompt=None, and translate via translator.py
        hi_calls: list[dict] = []

        class _TurboHindiTranscribeOnly:
            def detect_language(self, audio_input, vad_filter=True, language_detection_segments=3):
                return ("hi", 0.99, [("hi", 0.99)])

            def transcribe(self, audio_input, **kwargs):
                hi_calls.append(kwargs)
                if kwargs.get("task") == "translate":
                    raise AssertionError("large-v3-turbo must never call task='translate' even for Indic/Hindi")
                return (
                    [SimpleNamespace(
                        text="देखिए, मुझे अपने नए बिज़नेस के लिए एक लोगो चाहिए। मुझे बार-बार नया डिज़ाइन नहीं चाहिए, बस थोड़ा एडजस्ट करना पड़ सकता है।",
                        avg_logprob=-0.28,
                        no_speech_prob=0.04,
                    )],
                    SimpleNamespace(language="hi", language_probability=0.99),
                )

        class _HindiGoogle:
            def __init__(self, source="auto", target="en") -> None:
                pass

            def translate(self, text: str) -> str:
                return (
                    "Look, I need a logo for my new business. "
                    "I don't want repeated new designs, just minor adjustments might be needed."
                )

        hi_t_mock = _TurboHindiTranscribeOnly()
        with (
            patch.dict(
                os.environ,
                {
                    "WHISPER_MODEL": "large-v3-turbo",
                    "GROQ_API_KEY": "",
                    "GEMINI_API_KEY": "",
                    "OPENAI_API_KEY": "",
                    "ANTHROPIC_API_KEY": "",
                },
                clear=False,
            ),
            patch.object(router_mod, "_whisper_model", hi_t_mock),
            patch.object(router_mod, "get_whisper_model", return_value=hi_t_mock),
            patch("audio_service.translator.GoogleTranslator", _HindiGoogle),
            patch("audio_service.translator._try_mymemory_translate", return_value=None),
        ):
            hi_resp = _asgi_upload("/api/audio/transcribe", "turbo_hi.wav", wav_bytes, "auto")

        self.assertEqual(hi_resp.status_code, 200)
        hi_data = hi_resp.json()
        self.assertEqual(len(hi_calls), 1)
        self.assertEqual(hi_calls[0]["task"], "transcribe")
        self.assertIsNone(hi_calls[0]["initial_prompt"])
        self.assertIs(hi_calls[0]["without_timestamps"], False)
        self.assertIn("logo", hi_data["transcript"].lower())
        self.assertIn("minor adjustments", hi_data["transcript"].lower())
        self.assertIn("लोगो", hi_data["original_text"])


class HinglishBriefTranslationTests(unittest.TestCase):
    """Offline checks for Hinglish detection, Google preparation and calque repair (no network)."""

    def test_detects_hinglish_with_feminine_and_polite_verbs(self) -> None:
        from audio_service.translator import detect_script

        self.assertEqual(detect_script("Logo main provide karungi, photos aap arrange kar dena"), "roman_hinglish")
        self.assertEqual(detect_script("Shukravar tak bhej dena"), "roman_hinglish")
        self.assertIsNone(detect_script("I need a 5-page portfolio website by Friday.", allow_extended_latin=False))
        self.assertIsNone(detect_script("Dena from marketing will send the logo.", allow_extended_latin=False))

    def test_prepares_idioms_and_weekdays_before_google(self) -> None:
        from audio_service.translator import _roman_hinglish_to_devanagari

        self.assertIn("if possible", _roman_hinglish_to_devanagari("Agar ho sake toh dark mode bhi daal dena"))
        self.assertIn("handle", _roman_hinglish_to_devanagari("hosting aap dekh lena"))
        self.assertIn("शुक्रवार", _roman_hinglish_to_devanagari("Shukravar tak bhej dena"))
        self.assertIn("करूँगी", _roman_hinglish_to_devanagari("Logo main provide karungi"))
        self.assertIn("day after tomorrow", _roman_hinglish_to_devanagari("parso se pehle bhej dungi"))

    def test_repairs_calques_that_change_owner_or_deadline(self) -> None:
        from audio_service.translator import _fix_hinglish_calques as fix

        self.assertEqual(
            fix("Logo main provide karungi, photos aap arrange kar dena", "I will provide the logo, you can arrange the photos."),
            "I will provide the logo, please arrange the photos.",
        )
        # an ability question keeps "can"
        self.assertEqual(fix("Kya aap SEO kar sakte ho? kar dena", "Can you do SEO?"), "Can you do SEO?")
        self.assertEqual(fix("Budget 50 hazaar hai", "The budget is 50 hazaar"), "The budget is 50,000")
        self.assertEqual(fix("parso tak bhej dungi", "I will send it till the day after tomorrow."), "I will send it by the day after tomorrow.")
        self.assertEqual(fix("Mujhe 3 din mein chahiye", "I want it in 3 days"), "I want it within 3 days")
        self.assertEqual(fix("prices badalte rehte hain", "prices are subject to change"), "prices keep changing")
        self.assertEqual(fix("x", "send it the day before tomorrow"), "send it before the day after tomorrow")


class FastSinglePassTests(unittest.TestCase):
    """The one-pass Whisper route for English/Hindi/Hinglish and its fallbacks (fake model, no audio decoding)."""

    @staticmethod
    def _model(language: str, prob: float, text: str, all_probs=None):
        calls: list[dict] = []

        class _Model:
            def transcribe(self, audio, **kwargs):
                calls.append(kwargs)
                info = SimpleNamespace(language=language, language_probability=prob, all_language_probs=all_probs or [(language, prob)])
                return iter([SimpleNamespace(text=text)]), info

        return _Model(), calls

    def test_hindi_returns_after_one_translate_pass(self) -> None:
        from audio_service.router import _fast_single_pass

        model, calls = self._model("hi", 0.72, "Friends, the Instagram posts are overall good. Keep the colours the same.")
        result, detection = _fast_single_pass(model, None, "x.mp3", None)
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["task"], "translate")
        self.assertEqual(calls[0]["beam_size"], 3)
        self.assertEqual(result["verification_method"], "whisper_single_pass")
        self.assertTrue(result["transcript"].startswith("The Instagram posts"))
        self.assertEqual(detection[0], "hi")

    def test_other_languages_fall_back_with_detection(self) -> None:
        from audio_service.router import _fast_single_pass

        for lang, probs in (("ta", None), ("hi", [("hi", 0.6), ("mr", 0.3)]), ("en", [("en", 0.55), ("es", 0.4)])):
            model, _ = self._model(lang, (probs or [(lang, 0.9)])[0][1], "Some words that would be returned here.", probs)
            result, detection = _fast_single_pass(model, None, "x.mp3", None)
            self.assertIsNone(result, lang)
            self.assertEqual(detection[0], lang)

    def test_non_english_output_is_rejected(self) -> None:
        from audio_service.router import _fast_single_pass

        model, _ = self._model("hi", 0.9, "मुझे एक वेबसाइट चाहिए अपने बिज़नेस के लिए")
        self.assertIsNone(_fast_single_pass(model, None, "x.mp3", None)[0])


if __name__ == "__main__":
    unittest.main()
