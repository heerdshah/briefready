"""Shared multi-language configuration and Hinglish/Indic/European/Chinese-to-English translation pipeline.

Retained languages: English, Hinglish, Hindi, Marathi, Tamil, Gujarati, Spanish, French, Chinese, and auto-detect.
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, TimeoutError as FuturesTimeoutError, wait
from dataclasses import dataclass
import json
import os
import re
from typing import Callable, Literal
import urllib.parse
import urllib.request

try:
    from deep_translator import GoogleTranslator, MyMemoryTranslator  # type: ignore
except ImportError:  # pragma: no cover
    GoogleTranslator = None  # type: ignore
    MyMemoryTranslator = None  # type: ignore

_REAL_GOOGLE_TRANSLATOR = GoogleTranslator

try:
    from indic_transliteration import sanscript  # type: ignore
    from indic_transliteration.sanscript import transliterate as _indic_transliterate  # type: ignore
except ImportError:  # pragma: no cover
    sanscript = None  # type: ignore
    _indic_transliterate = None  # type: ignore


@dataclass(frozen=True)
class LanguageSpec:
    code: str
    label: str
    whisper_task: Literal["translate", "transcribe"]
    whisper_language: str | None
    translator_source: str


# Configurable multi-language registry (single source of truth for transcription & text translation).
SUPPORTED_LANGUAGES: dict[str, LanguageSpec] = {
    "auto": LanguageSpec(
        code="auto",
        label="Auto / Hinglish",
        whisper_task="transcribe",
        whisper_language=None,
        translator_source="auto",
    ),
    "en": LanguageSpec(
        code="en",
        label="English",
        whisper_task="transcribe",
        whisper_language="en",
        translator_source="en",
    ),
    "hinglish": LanguageSpec(
        code="hinglish",
        label="Hinglish",
        whisper_task="transcribe",
        whisper_language=None,
        translator_source="hi",
    ),
    "hi": LanguageSpec(
        code="hi",
        label="Hindi / Hinglish",
        whisper_task="transcribe",
        whisper_language="hi",
        translator_source="hi",
    ),
    "mr": LanguageSpec(
        code="mr",
        label="Marathi (mr)",
        whisper_task="transcribe",
        whisper_language="mr",
        translator_source="mr",
    ),
    "ta": LanguageSpec(
        code="ta",
        label="Tamil (ta)",
        whisper_task="transcribe",
        whisper_language="ta",
        translator_source="ta",
    ),
    "gu": LanguageSpec(
        code="gu",
        label="Gujarati (gu)",
        whisper_task="transcribe",
        whisper_language="gu",
        translator_source="gu",
    ),
    "es": LanguageSpec(
        code="es",
        label="Spanish (es)",
        whisper_task="transcribe",
        whisper_language="es",
        translator_source="es",
    ),
    "fr": LanguageSpec(
        code="fr",
        label="French (fr)",
        whisper_task="transcribe",
        whisper_language="fr",
        translator_source="fr",
    ),
    "zh": LanguageSpec(
        code="zh",
        label="Chinese (zh)",
        whisper_task="transcribe",
        whisper_language="zh",
        translator_source="zh-CN",
    ),
}

# Backwards-compatible alias
LANGUAGE_CONFIG = SUPPORTED_LANGUAGES

# Shared tech/business loanwords preserved verbatim during non-English normalization/transliteration
_DOMAIN_LOANWORDS: set[str] = {
    "website", "landing", "page", "pages", "portfolio", "ecommerce", "saas", "app", "mobile", "laptop",
    "desktop", "design", "figma", "logo", "login", "logins", "user", "users", "account", "accounts",
    "photos", "images", "details", "content", "copy", "raw", "footage", "video", "videos", "youtube",
    "channel", "instagram", "reel", "reels", "poster", "event", "promotional", "budget", "timeline",
    "domain", "hosting", "coaching", "class", "course", "launch", "demo", "advance", "payment",
    "coffee", "brand", "restaurant", "menu", "booking", "table", "smooth", "transitions", "subtitles",
    "engaging", "effects", "clean", "modern", "premium", "sample", "call", "look", "urgent",
    "animations", "animation", "flashy", "eye-catching", "rate", "cost", "charge", "charges",
}

_TRANSLATOR_TIMEOUT_GOOGLE = 2.5
_TRANSLATOR_TIMEOUT_MYMEMORY = 2.5
_TRANSLATOR_TIMEOUT_LLM = 5.0
_TRANSLATION_HTTP_EXECUTOR = ThreadPoolExecutor(max_workers=8, thread_name_prefix="briefready-translation")


def _call_with_translation_timeout(function: Callable, *args, timeout: float = _TRANSLATOR_TIMEOUT_GOOGLE):
    future = _TRANSLATION_HTTP_EXECUTOR.submit(function, *args)
    try:
        return future.result(timeout=timeout)
    except (FuturesTimeoutError, Exception):
        future.cancel()
        return None

# Non-Latin script detectors. Bengali, Telugu and Arabic-script blocks are detected only so that wrong-script
# Whisper output can be rejected and unsupported typed text is never routed to a translator.
UNSUPPORTED_SCRIPTS = frozenset({"urdu_arabic", "bengali", "telugu"})

SCRIPT_DETECTORS: list[tuple[str, re.Pattern[str]]] = [
    ("devanagari", re.compile(r"[\u0900-\u0963\u0966-\u097F]")),
    ("urdu_arabic", re.compile(r"[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]")),
    ("chinese", re.compile(r"[\u4e00-\u9fff\u3400-\u4dbf]")),
    ("bengali", re.compile(r"[\u0980-\u09FF]")),
    ("gujarati", re.compile(r"[\u0A80-\u0AFF]")),
    ("tamil", re.compile(r"[\u0B80-\u0BFF]")),
    ("telugu", re.compile(r"[\u0C00-\u0C7F]")),
    ("indic", re.compile(r"[\u0980-\u0D7F]")),
]

ROMAN_HINGLISH_RE = re.compile(
    r"\b(mujhe|mjhe|mujhko|apne|apni|apna|hamara|hamari|hamare|mera|meri|mere|humko|humein|hamen|hum|tumne|aapne|"
    r"karwani|krwani|karwana|krwana|banwani|bnwani|banwana|bnwana|banana|bnana|karna|krna|karni|krni|karne|krne|"
    r"chahiye|chahie|chiye|chaheye|chahye|thode|thoda|thodasa|thodi|toda|aur|"
    r"dunga|doonga|dedunga|denge|karoge|karega|karenge|karoonga|karunga|kar\s+do|krdo|kar\s+de|krde|karein|doge|"
    r"bhej|bhj|bheja|bheje|bheji|bhejo|bhejna|bhejunga|bhejoonga|bhejenge|bhejiye|pehle|phle|pahle|lete|lena|karwa|banwa|"
    r"kitna|kitne|kitni|kab|tak|bhai|yaar|dekho|kal|aaj|parso|magar|agar|toh|kyunki|isliye|abhi|"
    r"nahi|nahin|nhi|mat|hain|hai|ke liye|k liye|ke lye|k lye|kaam|lagega|lagenge|hoonge|honge|"
    r"sakte|sakta|sakega|payega|paayega|payegi|payenge|paayenge|hoga|chargis|mehenga|mahanga|sasta|batana|batayein|"
    r"kripya|kripaya|lagbhag|samay|pichle|pichhle|chhote|chote|chalni|dono|isse|yeh|"
    r"kya|kyaa|kaise|jaldi|jldi|baad|dekh|lenge|subah|shaam|dopahar|raat|waghaira|wagera|"
    r"mahine|hafte|paise|kharcha|ekdum|ekdam|baki|baaki|hona|karo|rakho|rakhna|bhi|"
    r"zyada|jyada|zyda|jyda|zyaada|achhe|acche|ache|achha|accha|acha|badhiya|badiya|"
    r"lag\s+rahe|lag\s+raha|lag\s+rahi|lagna|matlab|mtlb|kaafi|kafi|pasand|aaye|aaya|woh|aisa|aise|aisi|"
    r"aap|aapko|aapka|aapki|aapke|aapse|tumhe|tumhara|tumhari|tumhare|"
    r"karungi|karoongi|karogi|karegi|dungi|doongi|degi|dena|dijiye|dijie|kijiye|kariye|lijiye|likhna|likho|likhunga|likhungi|"
    r"bhejungi|bhejoongi|banao|banaiye|banaoge|banaogi|hogi|chalega|chalegi|banega|banegi|milega|milegi|jayega|jaayega|jayegi|"
    r"shayad|shaayad|pakka|haftay|hafta|mahina|saal|hazaar|hazar|sirf|wala|wali|wale|liye|mein|paas|saath|"
    r"naya|nayi|naye|purana|purani|purane|dikhna|dikhe|dikhega|rehte|rehta|rehti|hote|hota|hoti|chahte|chahti|chahta|"
    r"somvar|somwar|mangalvar|mangalwar|budhvar|budhwar|guruvar|guruwar|shukravar|shukrawar|shanivar|shaniwar|ravivar|raviwar|itwar)\b",
    re.IGNORECASE,
)

ROMAN_MARATHI_RE = re.compile(
    r"\b(mala|majhya|maazhya|amchya|aamchya|amcha|aamcha|amca|tumchya|amhala|tumhala|pahije|pahijet|"
    r"hava|havi|ahe|aahe|ahet|aahet|karaychi|karaycha|karayche|banvaychi|banvaycha|banvayche|banway\w*|pizbana|"
    r"udya|sandhyakali|sakali|kiti|denar|ghenar|gheu|shakal|tumhi|aamhi|amhi|"
    r"sathi|dein|pathven|pathvin|meepath\w*|mipath\w*|patamin|mahiti|tapshil|kursach\w*|coorsach\w*|koorsach\w*|"
    r"astil|asel|kalva|kasa|kashi|kase|kay|karu|kharu|dya|mahinayat|mahinyat|mahinya|magchya|tumi|donhi|zali|jhali|zhale)\b",
    re.IGNORECASE,
)

# Romanized Hindi words that are also ordinary English words or names; one of these alone is not a Hinglish cue.
_HINGLISH_ENGLISH_HOMOGRAPHS = frozenset(
    {"mat", "hum", "mere", "banana", "lena", "agar", "aisa", "kal", "tak", "kab", "dekh", "bhai", "toh", "yeh", "woh",
     "dena", "saal", "wale", "pakka"}
)
_MARATHI_ENGLISH_HOMOGRAPHS = frozenset({"kay", "mala", "hava", "kasa", "kase", "kashi", "dya", "dein", "tumi", "asel"})


def _has_roman_hinglish_cue(text: str) -> bool:
    """True when Romanized Hindi is present; a lone English homograph ("mat", "mere", "Kal") does not count."""
    hits = [m.group(0).lower() for m in ROMAN_HINGLISH_RE.finditer(text)]
    if not hits:
        return False
    return len(hits) >= 2 or any(hit not in _HINGLISH_ENGLISH_HOMOGRAPHS for hit in hits)


def english_transcript_has_foreign_cues(text: str) -> bool:
    """True when a Whisper English decode is really Hinglish/Marathi/Indic, Spanish or French speech.

    Used to decide whether an auto-mode English first pass can be trusted. Names, numbers and isolated
    loanwords must not flip genuine English to the translation path, so Romanized Indic needs at least
    two non-homograph cue words making up a meaningful share of the transcript.
    """
    if re.search(r"[\u0900-\u0DFF\u0600-\u06FF\u4e00-\u9fff\u3400-\u4dbf]", text):
        return True
    words = re.findall(r"[A-Za-z']+", text)
    if not words:
        return False
    indic_hits = [
        m.group(0).lower()
        for pattern in (ROMAN_HINGLISH_RE, ROMAN_MARATHI_RE)
        for m in pattern.finditer(text)
    ]
    indic_hits = [
        hit for hit in indic_hits if hit not in _HINGLISH_ENGLISH_HOMOGRAPHS and hit not in _MARATHI_ENGLISH_HOMOGRAPHS
    ]
    if len(indic_hits) >= 2 and len(indic_hits) / len(words) >= 0.08:
        return True
    fr_strong = bool(_FRENCH_UNIQUE_RE.search(text)) or len(_FRENCH_SUPPORT_RE.findall(text)) >= 4
    es_strong = bool(_SPANISH_UNIQUE_RE.search(text)) or len(_SPANISH_SUPPORT_RE.findall(text)) >= 4
    return fr_strong or es_strong


def clean_english_transcript(text: str) -> str:
    """Minimal cleanup for direct English transcription.

    Only removes leaked Whisper prompt text, whitespace noise and exact repeated sentences (decoder loops).
    It never rewrites wording, merges repeated words ("no, no"), drops trailing clauses or re-spaces
    numbers and abbreviations ("1.2 lakh", "4 p.m.").
    """
    if not text or not text.strip():
        return ""
    cleaned = text
    for pat in _PROMPT_BLEED_PATTERNS:
        cleaned = pat.sub(" ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    sentences = re.split(r"(?<=[.!?])\s+", cleaned)
    kept: list[str] = []
    for sentence in sentences:
        if kept and len(sentence.split()) >= 3 and sentence.strip().lower() == kept[-1].strip().lower():
            continue
        kept.append(sentence)
    cleaned = " ".join(kept)
    return re.sub(r"\s+([,.;!?])", r"\1", cleaned).strip()


_ROMAN_REGIONAL_DETECTORS: tuple[tuple[str, str, re.Pattern[str]], ...] = (
    (
        "roman_tamil",
        "ta",
        re.compile(r"\b(enakku|ennaku|venum|vendum|sollunga|irukku|pannanum|eppo|evlo|inaiyathalam)\b", re.IGNORECASE),
    ),
    (
        "roman_gujarati",
        "gu",
        re.compile(r"\b(mare|amare|joiye|banavvi|banavvu|ketla|aapso)\b", re.IGNORECASE),
    ),
)

_SPANISH_UNIQUE_RE = re.compile(
    r"\b(necesito|necesitamos|quiero|queremos|presupuesto|diseño|página|páginas|sencilla|marca|café|"
    r"envío|animaciones|pesadas|cobrarías|cuánto|cuanto|mañana|viernes|jueves|miércoles|martes|lunes|"
    r"cobras|gracias|también|menú|reservas)\b|[¿¡ñáíóúÁÍÓÚÑ]",
    re.IGNORECASE,
)
_SPANISH_SUPPORT_RE = re.compile(
    r"\b(para|una|uno|con|por favor|sitio web|tienda|restaurante|hola|pero|sin|fotos|usuarios|yo|ni)\b",
    re.IGNORECASE,
)
_FRENCH_UNIQUE_RE = re.compile(
    r"\b(bonjour|merci|devis|besoin|vitrine|fournirai|enverrai|voudrais|veux|souhaite|lourdes?|"
    r"tarif|tarifs|combien|factureriez|avec|pour\s+(?:mon|ma|notre|un|une|le|la)|aujourd'hui|demain)\b|"
    r"[çàèìòùâêîôûëïüÿÇÀÈÙÂÊÎÔÛ]",
    re.IGNORECASE,
)
_FRENCH_SUPPORT_RE = re.compile(
    r"\b(je|nous|vous|mon|ma|mes|notre|une|un|des|les|du|mais|sans|pas|de|et|pour|marque)\b",
    re.IGNORECASE,
)
_OTHER_LATIN_UNIQUE_RE = re.compile(
    r"\b(ich brauche|bitte|für|wie viel|preciso|orçamento|obrigado)\b|[äöß]",
    re.IGNORECASE,
)

# Known Whisper prompt-bleed substrings to strip regardless of language
_PROMPT_BLEED_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(
        r"client project brief in clear english\s*:?\s*"
        r"(?:website design,?\s*instagram creative posts,?\s*logo,?\s*mobile app,?\s*budget,?\s*charges,?\s*(?:and\s*)?delivery timeline\.?)?",
        re.IGNORECASE,
    ),
    re.compile(
        r"website design,?\s*instagram creative posts,?\s*logo,?\s*mobile app,?\s*budget,?\s*charges,?\s*(?:and\s*)?delivery timeline\.?",
        re.IGNORECASE,
    ),
    re.compile(
        r"client project brief in english and hinglish,?\s*e\.?g\.?\s*website design,?\s*budget,?\s*kal subah tak,?\s*monday delivery\.?",
        re.IGNORECASE,
    ),
    re.compile(
        r"bhai mujhe internship applications ke liye ek professional resume banwana hai\.?\s*website aur app development brief\.?",
        re.IGNORECASE,
    ),
    re.compile(
        r"(?:colours,?\s*colors,?\s*)?layout,?\s*logo,?\s*posters,?\s*instagram,?\s*website,?\s*budget,?\s*preview,?\s*wording,?\s*vibe\.?",
        re.IGNORECASE,
    ),
    re.compile(
        r"colours,?\s*colors,?\s*layout,?\s*logo,?\s*posters(?:,\s*instagram(?:,\s*website(?:,\s*budget(?:,\s*preview(?:,\s*wording(?:,\s*vibe)?)?)?)?)?)?\.?",
        re.IGNORECASE,
    ),
)

_ENGLISH_ANCHOR_RE = re.compile(
    r"\b(i|we|you|the|a|an|is|are|was|were|need|want|will|would|for|with|and|or|but|to|"
    r"my|our|your|website|page|pages|budget|design|photos|menu|booking|call|deadline|tomorrow|tonight|friday)\b",
    re.IGNORECASE,
)

# Romanized Hindi lexicon mapped to Devanagari (English technical/domain words remain untouched).
_ROMAN_TO_DEVANAGARI: dict[str, str] = {
    # brief verbs Google otherwise guesses from Roman spelling ("chhod dena" came back as "change")
    "chhod": "छोड़", "chhodo": "छोड़ो", "chhodna": "छोड़ना", "chhodiye": "छोड़िए", "chhoddo": "छोड़ दो",
    "daal": "डाल", "dal": "डाल", "daalna": "डालना", "dalna": "डालना", "daalo": "डालो", "dalo": "डालो", "daaliye": "डालिए", "daliye": "डालिए",
    "hata": "हटा", "hatao": "हटाओ", "hatana": "हटाना", "hataiye": "हटाइए",
    "pade": "पड़े", "pade.": "पड़े", "padta": "पड़ता", "padna": "पड़ना",
    "mujhe": "मुझे",
    "mjhe": "मुझे",
    "mujhko": "मुझको",
    "humko": "हमको",
    "humein": "हमें",
    "hamen": "हमें",
    "hum": "हम",
    "ham": "हम",
    "main": "मैं",
    "apne": "अपने",
    "apni": "अपनी",
    "apna": "अपना",
    "mera": "मेरा",
    "meri": "मेरी",
    "mere": "मेरे",
    "hamara": "हमारा",
    "hamari": "हमारी",
    "hamare": "हमारे",
    "aap": "आप",
    "aapko": "आपको",
    "aapne": "आपने",
    "tum": "तुम",
    "tumne": "तुमने",
    "maine": "मैंने",
    "humne": "हमने",
    "jo": "जो",
    "woh": "वह",
    "koi": "कोई",
    "na": "ना",
    "bas": "बस",
    "matlab": "मतलब",
    "aisa": "ऐसा",
    "aise": "ऐसे",
    "aisi": "ऐसी",
    "achhe": "अच्छे",
    "achha": "अच्छा",
    "badhiya": "बढ़िया",
    "lag": "लग",
    "rahe": "रहे",
    "raha": "रहा",
    "rahi": "रही",
    "lagna": "लगना",
    "lage": "लगे",
    "kaafi": "काफी",
    "pasand": "पसंद",
    "aaye": "आए",
    "aaya": "आया",
    "aayi": "आई",
    "bheje": "भेजे",
    "bheji": "भेजी",
    "banaye": "बनाए",
    "badal": "बदल",
    "bhai": "भाई",
    "yaar": "यार",
    "dekho": "देखो",
    "suno": "सुनो",
    "ek": "एक",
    "ekdum": "एकदम",
    "ekdam": "एकदम",
    "thode": "थोड़े",
    "thoda": "थोड़ा",
    "thodasa": "थोड़ा सा",
    "toda": "थोड़ा",
    "thodi": "थोड़ी",
    "jaldi": "जल्दी",
    "jldi": "जल्दी",
    "chahiye": "चाहिए",
    "chahie": "चाहिए",
    "chiye": "चाहिए",
    "chaheye": "चाहिए",
    "chahye": "चाहिए",
    "karwani": "करवानी",
    "krwani": "करवानी",
    "karwana": "करवाना",
    "krwana": "करवाना",
    "banwani": "बनवानी",
    "bnwani": "बनवानी",
    "banwana": "बनवाना",
    "bnwana": "बनवाना",
    "banana": "बनाना",
    "bnana": "बनाना",
    "karna": "करना",
    "krna": "करना",
    "karni": "करनी",
    "krni": "करनी",
    "karne": "करने",
    "krne": "करने",
    "kar": "कर",
    "karo": "करो",
    "karein": "करें",
    "lete": "लेते",
    "lena": "लेना",
    "bhej": "भेज",
    "bhj": "भेज",
    "bheja": "भेजा",
    "bhejo": "भेजो",
    "bhejna": "भेजना",
    "bhejunga": "भेजूँगा",
    "bhejoonga": "भेजूँगा",
    "bhejenge": "भेजेंगे",
    "pehle": "पहले",
    "phle": "पहले",
    "pahle": "पहले",
    "karwa": "करवा",
    "banwa": "बनवा",
    "lagana": "लगाना",
    "hona": "होना",
    "hoga": "होगा",
    "payega": "पायेगा",
    "paayega": "पायेगा",
    "payegi": "पायेगी",
    "payenge": "पायेंगे",
    "paayenge": "पायेंगे",
    "sakega": "सकेगा",
    "jayega": "जायेगा",
    "jaega": "जायेगा",
    "milega": "मिलेगा",
    "padega": "पड़ेगा",
    "rakho": "रखो",
    "rakhna": "रखना",
    "dunga": "दूँगा",
    "doonga": "दूँगा",
    "dedunga": "दे दूँगा",
    "denge": "देंगे",
    "dena": "देना",
    "karoge": "करोगे",
    "karega": "करेगा",
    "karenge": "करेंगे",
    "karoonga": "करूँगा",
    "karunga": "करूँगा",
    "lagega": "लगेगा",
    "lagenge": "लगेंगे",
    "hoonge": "होंगे",
    "honge": "होंगे",
    "sakte": "सकते",
    "sakta": "सकता",
    "chargis": "charges",
    "kitna": "कितना",
    "kitne": "कितने",
    "kitni": "कितनी",
    "kab": "कब",
    "kya": "क्या",
    "kyaa": "क्या",
    "kaise": "कैसे",
    "kaam": "काम",
    "baad": "बाद",
    "mein": "में",
    "dekh": "देख",
    "lenge": "लेंगे",
    "baki": "बाकी",
    "baaki": "बाकी",
    "aaj": "आज",
    "kal": "कल",
    "parso": "परसों",
    "subah": "सुबह",
    "subh": "सुबह",
    "dopahar": "दोपहर",
    "shaam": "शाम",
    "sham": "शाम",
    "raat": "रात",
    "hafte": "हफ्ते",
    "mahine": "महीने",
    "din": "दिन",
    "tak": "तक",
    "paise": "पैसे",
    "kharcha": "खर्चा",
    "kam": "कम",
    "zyada": "ज़्यादा",
    "jyada": "ज़्यादा",
    "zyda": "ज़्यादा",
    "jyda": "ज़्यादा",
    "zyaada": "ज़्यादा",
    "bahut": "बहुत",
    "bohot": "बहुत",
    "hai": "है",
    "hain": "हैं",
    "ho": "हो",
    "nahi": "नहीं",
    "nahin": "नहीं",
    "nhi": "नहीं",
    "mat": "मत",
    "toh": "तो",
    "agar": "अगर",
    "kyunki": "क्योंकि",
    "kyuki": "क्योंकि",
    "isliye": "इसलिए",
    "isiliye": "इसलिए",
    "phir": "फिर",
    "fir": "फिर",
    "tab": "तब",
    "jab": "जब",
    "mehenga": "महँगा",
    "mahanga": "महँगा",
    "mehengi": "महँगी",
    "sasta": "सस्ता",
    "saste": "सस्ते",
    "batana": "बताना",
    "batao": "बताओ",
    "batayein": "बताइए",
    "bataiye": "बताइए",
    "bataye": "बताए",
    "kuch": "कुछ",
    "kuchh": "कुछ",
    "kripya": "कृपया",
    "kripaya": "कृपया",
    "krippya": "कृपया",
    "samay": "समय",
    "waqt": "वक्त",
    "lagbhag": "लगभग",
    "chhote": "छोटे",
    "chote": "छोटे",
    "chhoti": "छोटी",
    "choti": "छोटी",
    "bada": "बड़ा",
    "bade": "बड़े",
    "pichle": "पिछले",
    "pichhle": "पिछले",
    "bhejiye": "भेजिए",
    "dijiye": "दीजिए",
    "doge": "दोगे",
    "dega": "देगा",
    "chalni": "चलनी",
    "chalna": "चलना",
    "chalte": "चलते",
    "chalta": "चलता",
    "isse": "इसे",
    "ise": "इसे",
    "usse": "उसे",
    "yeh": "यह",
    "ye": "यह",
    "pehli": "पहली",
    "baar": "बार",
    "baat": "बात",
    "baatein": "बातें",
    "karein": "करें",
    "karen": "करें",
    "dono": "दोनों",
    "saath": "साथ",
    "bina": "बिना",
    "zaroor": "ज़रूर",
    "bilkul": "बिल्कुल",
    "itna": "इतना",
    "itni": "इतनी",
    "itne": "इतने",
    "wala": "वाला",
    "wali": "वाली",
    "wale": "वाले",
    "jaise": "जैसे",
    "waise": "वैसे",
    "liye": "लिए",
    "lye": "लिए",
    "ke": "के",
    "ki": "की",
    "ka": "का",
    "ko": "को",
    "se": "से",
    "par": "पर",
    "aur": "और",
    "lekin": "लेकिन",
    "bhi": "भी",
    "abhi": "अभी",
    "wagera": "वगैरह",
    "waghaira": "वगैरह",
    # feminine / plural future forms ("Logo main provide karungi" came back untranslated)
    "karungi": "करूँगी", "karoongi": "करूँगी", "karogi": "करोगी", "karegi": "करेगी",
    "dungi": "दूँगी", "doongi": "दूँगी", "degi": "देगी", "dedungi": "दे दूँगी", "legi": "लेगी", "lunga": "लूँगा", "lungi": "लूँगी",
    "bhejungi": "भेजूँगी", "bhejoongi": "भेजूँगी", "launga": "लाऊँगा", "laungi": "लाऊँगी",
    "likh": "लिख", "likhna": "लिखना", "likho": "लिखो", "likhiye": "लिखिए", "likhunga": "लिखूँगा", "likhungi": "लिखूँगी",
    "likhenge": "लिखेंगे", "bana": "बना", "banao": "बनाओ", "banaiye": "बनाइए", "banaoge": "बनाओगे", "banaogi": "बनाओगी",
    "banayenge": "बनाएँगे", "banaenge": "बनाएँगे", "banaunga": "बनाऊँगा", "banaungi": "बनाऊँगी",
    "kijiye": "कीजिए", "kariye": "करिए", "lijiye": "लीजिए", "dijie": "दीजिए",
    "hogi": "होगी", "jayegi": "जाएगी", "jaayega": "जाएगा", "milegi": "मिलेगी",
    "chalega": "चलेगा", "chalegi": "चलेगी", "banega": "बनेगा", "banegi": "बनेगी",
    "dikhna": "दिखना", "dikhe": "दिखे", "dikhega": "दिखेगा", "dikhegi": "दिखेगी", "dikhana": "दिखाना",
    "rehte": "रहते", "rehta": "रहता", "rehti": "रहती", "hote": "होते", "hota": "होता", "hoti": "होती",
    "chahte": "चाहते", "chahti": "चाहती", "chahta": "चाहता", "sake": "सके",
    "pe": "पे", "upar": "ऊपर", "neeche": "नीचे", "niche": "नीचे", "sambhal": "संभाल", "sambhaal": "संभाल", "pakka": "पक्का", "shayad": "शायद", "shaayad": "शायद",
    "sirf": "सिर्फ़", "sab": "सब", "sabhi": "सभी", "paas": "पास", "taraf": "तरफ़", "naya": "नया", "nayi": "नई", "naye": "नए",
    "purana": "पुराना", "purani": "पुरानी", "purane": "पुराने", "agle": "अगले", "agla": "अगला", "agli": "अगली",
    "hafta": "हफ़्ता", "haftay": "हफ़्ते", "haftey": "हफ़्ते", "mahina": "महीना", "saal": "साल", "parson": "परसों",
    # weekdays: "Shukravar tak bhej dena" came back as "send it to Shukravar"
    "somvar": "सोमवार", "somwar": "सोमवार", "mangalvar": "मंगलवार", "mangalwar": "मंगलवार", "budhvar": "बुधवार",
    "budhwar": "बुधवार", "guruvar": "गुरुवार", "guruwar": "गुरुवार", "shukravar": "शुक्रवार", "shukrawar": "शुक्रवार",
    "shanivar": "शनिवार", "shaniwar": "शनिवार", "ravivar": "रविवार", "raviwar": "रविवार", "itwar": "इतवार",
}

_ENGLISH_PRESERVE = {
    "main", "is", "are", "was", "were", "with", "for", "from", "around", "about",
    "but", "the", "need", "want", "and", "or", "details", "images", "urgent", "event",
    "promotional", "poster", "design", "eye", "catching", "flashy", "time", "like",
    "make", "take", "home", "site", "code", "edit", "video", "videos", "youtube",
    "channel", "smooth", "transitions", "subtitles", "engaging", "effects", "raw",
    "footage", "provide", "per", "charge", "charges", "website", "app", "budget",
    "tight", "modern", "premium", "instagram", "page", "creative", "post", "posts",
    "portfolio", "figma", "clean", "sample", "call", "look",
    "brand", "fun", "relatable", "formal", "corporate", "company", "overall", "vibe",
    "wording", "colours", "colors", "same", "change", "update", "you", "know", "good",
    "in", "on", "of", "to", "it", "they", "them", "keep",
}

_OFFLINE_PHRASE_FALLBACK: list[tuple[str, str]] = [
    ("baad mein dekh lenge", "we will decide the rest later"),
    ("budget kam hai", "the budget is low"),
    ("budget tight hai", "the budget is tight"),
    ("jaldi chahiye", "is needed urgently"),
    ("ekdum modern", "very modern"),
    ("thoda premium", "slightly premium"),
    ("hum denge", "we will provide"),
    ("kal shaam ko", "tomorrow evening"),
    ("kal shaam", "tomorrow evening"),
    ("kal subah ko", "tomorrow morning"),
    ("kal subah", "tomorrow morning"),
    ("kal raat ko", "tomorrow night"),
    ("kal raat", "tomorrow night"),
    ("aaj shaam ko", "this evening"),
    ("aaj shaam", "this evening"),
    ("aaj raat ko", "tonight"),
    ("aaj raat", "tonight"),
    ("aaj subah", "this morning"),
    ("parso", "the day after tomorrow"),
    ("kal", "tomorrow"),
    ("aaj", "today"),
]


def resolve_language_spec(language: str | None) -> LanguageSpec:
    """Resolve a user-supplied language code from SUPPORTED_LANGUAGES, defaulting to 'auto'."""
    key = (language or "auto").strip().lower()
    return SUPPORTED_LANGUAGES.get(key, SUPPORTED_LANGUAGES["auto"])


def detect_script(text: str, allow_extended_latin: bool = True) -> str | None:
    """Return the first matched non-Latin script name, or non-English Latin tag if cues exist."""
    for script_name, pattern in SCRIPT_DETECTORS:
        if pattern.search(text):
            return script_name
    if _has_roman_hinglish_cue(text) or _has_roman_hinglish_cue(_normalize_roman_hinglish_variants(text)):
        return "roman_hinglish"
    if allow_extended_latin:
        if ROMAN_MARATHI_RE.search(text):
            return "roman_marathi"
        for roman_script, _code, roman_pat in _ROMAN_REGIONAL_DETECTORS:
            if roman_pat.search(text):
                return roman_script
        fr_hits = len(_FRENCH_UNIQUE_RE.findall(text)) + len(_FRENCH_SUPPORT_RE.findall(text))
        es_hits = len(_SPANISH_UNIQUE_RE.findall(text)) + len(_SPANISH_SUPPORT_RE.findall(text))
        fr_strong = bool(_FRENCH_UNIQUE_RE.search(text)) or len(_FRENCH_SUPPORT_RE.findall(text)) >= 3
        es_strong = bool(_SPANISH_UNIQUE_RE.search(text)) or len(_SPANISH_SUPPORT_RE.findall(text)) >= 3
        if fr_strong and (not es_strong or fr_hits > es_hits):
            return "french"
        if es_strong:
            return "spanish"
        if _OTHER_LATIN_UNIQUE_RE.search(text):
            return "non_english_latin"
    return None


_FRAGMENT_KEEP_RE = re.compile(
    r"\b(need|want|have|has|had|will|shall|can|could|should|is|are|was|were|be|provide|send|share|give|"
    r"build|make|design|edit|create|launch|complete|finish|deliver|pay|charge|cost|include|exclude|match|"
    r"use|keep|do|don't|no|not|without|avoid|friday|monday|tuesday|wednesday|thursday|saturday|sunday|"
    r"today|tomorrow|tonight|month|week|year|budget|deadline|website|page|pages|app|logo|photos|images|"
    r"copy|domain|hosting|footage|figma|details)\b|\d+",
    re.IGNORECASE,
)


def _is_incomplete_trailing_fragment(tail: str, prior_sentences: list[str]) -> bool:
    """True when an unpunctuated trailing chunk is a Whisper cut-off fragment rather than a real requirement."""
    t_norm = re.sub(r"[\s,;:\"'`]+", " ", tail.lower()).strip()
    if not t_norm:
        return True
    words = t_norm.split()
    if len(words) > 5:
        return False
    for prev in prior_sentences:
        p_norm = re.sub(r"[\s,;:\"'`.!?।]+", " ", prev.lower()).strip()
        if p_norm.startswith(t_norm + " ") or p_norm == t_norm:
            return True
    if len(words) <= 3 and not _FRAGMENT_KEEP_RE.search(tail):
        return True
    return False


def sanitize_text_output(text: str) -> str:
    """Global anti-prompt-bleed, deduplication, and trailing-fragment sanitizer for all languages.

    Strips leaked Whisper prompt templates, collapses duplicate repeated words,
    phrases, and sentences, and trims cut-off unpunctuated trailing fragments.
    """
    if not text or not text.strip():
        return text.strip()

    cleaned = text
    for pat in _PROMPT_BLEED_PATTERNS:
        cleaned = pat.sub(" ", cleaned)

    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if not cleaned:
        return ""

    # 1. Collapse consecutive duplicate 2-to-8 token phrases (supports hyphenated words & Indic vowel marks)
    cleaned = re.sub(
        r"(\S+(?:\s+\S+){1,7})(?:[,\s]+\1)+(?=\s|$|[.,;!?])",
        r"\1",
        cleaned,
        flags=re.IGNORECASE | re.UNICODE,
    )

    # 2. Collapse consecutive duplicate single words ("a a", "the the", "website website", Indic duplicates with vowel marks)
    cleaned = re.sub(
        r"(?:(?<=^)|(?<=[\s,;]))([^\s.,;!?]+)(?:\s+\1)+(?=\s|$|[.,;!?])",
        r"\1",
        cleaned,
        flags=re.IGNORECASE | re.UNICODE,
    )

    # 3. Collapse duplicate sentences (consecutive, or identical >=3-word repeats) after phrase/word cleanup
    parts = re.split(r"((?:[.!?]+|[\n।。！？]+)(?=\s|$|[।。！？])|[\n।。！？]+)", cleaned)
    deduped_sents: list[str] = []
    prev_norm = ""
    seen_long: set[str] = set()
    for idx in range(0, len(parts), 2):
        seg = parts[idx].strip()
        punct = (parts[idx + 1] if idx + 1 < len(parts) else "").strip()
        if not seg:
            continue
        norm_seg = re.sub(r"[\s,;:\"'`]+", " ", seg.lower()).strip()
        if norm_seg and (norm_seg == prev_norm or (len(norm_seg.split()) >= 3 and norm_seg in seen_long)):
            continue
        prev_norm = norm_seg
        if len(norm_seg.split()) >= 3:
            seen_long.add(norm_seg)
        deduped_sents.append(f"{seg}{punct}")

    # 4. Drop incomplete unpunctuated trailing fragments after complete sentences (e.g., "...next month. Our coaching")
    if len(deduped_sents) >= 2:
        last = deduped_sents[-1]
        if last and last[-1] not in ".!?।。！？":
            if _is_incomplete_trailing_fragment(last, deduped_sents[:-1]):
                deduped_sents.pop()

    cleaned = " ".join(deduped_sents).strip()
    return re.sub(r"\s{2,}", " ", cleaned).strip()


def _protect_pii_tokens(text: str) -> tuple[str, dict[str, str]]:
    """Replace [PHONE_1], [EMAIL_1], [PRICE_1] with opaque numeric markers before translation."""
    mapping: dict[str, str] = {}

    def _repl(match: re.Match[str]) -> str:
        idx = len(mapping) + 1
        marker = f"99900{idx}999"
        mapping[marker] = match.group(0)
        return marker

    protected = re.sub(r"\[(?:PHONE|EMAIL|PRICE)_\d+\]", _repl, text)
    return protected, mapping


def _restore_pii_tokens(text: str, mapping: dict[str, str]) -> str:
    restored = text
    for marker, token in mapping.items():
        restored = restored.replace(marker, token)
    return restored


_HINGLISH_VARIANT_SUBS: tuple[tuple[str, str], ...] = (
    (r"\bk\s+liye\b|\bk\s+lye\b|\bke\s+lye\b|\bkliye\b", "ke liye"),
    (r"\b(?:chahie|chiye|chaheye|chahye|chaiye)\b", "chahiye"),
    (r"\b(?:jyada|zyda|jyda|zyaada|jyaada)\b", "zyada"),
    (r"\b(?:nhi|nahin|nahii)\b", "nahi"),
    (r"\b(?:krna)\b", "karna"),
    (r"\b(?:krni)\b", "karni"),
    (r"\b(?:krne)\b", "karne"),
    (r"\b(?:krwana)\b", "karwana"),
    (r"\b(?:krwani)\b", "karwani"),
    (r"\b(?:bnwana)\b", "banwana"),
    (r"\b(?:bnwani)\b", "banwani"),
    (r"\b(?:bnana)\b", "banana"),
    (r"\b(?:bhj)\b", "bhej"),
    (r"\b(?:mjhe|mujhko|mko)\b", "mujhe"),
    (r"\b(?:jldi)\b", "jaldi"),
    (r"\b(?:phle|pahle)\b", "pehle"),
    (r"\b(?:paayega)\b", "payega"),
    (r"\b(?:paayenge)\b", "payenge"),
    (r"\b(?:ekdam)\b", "ekdum"),
    (r"\b(?:bohot)\b", "bahut"),
    (r"\b(?:thodasa)\b", "thoda sa"),
    (r"\btoda\b", "thoda"),
    (r"\b(?:krdo|kr do)\b", "kar do"),
    (r"\b(?:krde|kr de)\b", "kar de"),
    (r"\b(?:mtlb)\b", "matlab"),
    (r"\b(?:accha|acha)\b", "achha"),
    (r"\b(?:acche|ache)\b", "achhe"),
    (r"\b(?:badiya)\b", "badhiya"),
    (r"\b(?:kafi)\b", "kaafi"),
    (r"\bwo\b(?=\s+(?:mujhe|humein|kaafi|bahut|pasand|same|achhe|achha|hai|hain|the)\b)", "woh"),
    (r"\b(lag rahe|kar rahe)\s+he\b(?=[.!?,]|\s|$)", r"\1 hain"),
    (r"\b(lag raha|lag rahi|kar raha|kar rahi|ho raha|ho rahi|pasand aaya|pasand aayi|aaya|aayi)\s+he\b(?=[.!?,]|\s|$)", r"\1 hai"),
    (r"\bkl(?=\s+(?:ke|ki|ka|k|subah|subh|shaam|sham|raat|rat|tak|tk)\b)", "kal"),
    (r"\baj(?=\s+(?:subah|subh|shaam|sham|raat|rat|dopahar|tak|tk)\b)", "aaj"),
    (r"\b(kal|aaj)\s+k(?=\s+[a-z0-9_-]+\s+(?:ke|k)\s+(?:liye|lye)\b)", r"\1 ke"),
    (r"\brat(?=\s+(?:tak|tk|ko|mein|me)\b)", "raat"),
    (r"\bsubh(?=\s+(?:tak|tk|ko|mein|me)\b)", "subah"),
    (r"\bsham(?=\s+(?:tak|tk|ko|mein|me)\b)", "shaam"),
    (r"\btk(?=\s+(?:ho|ban|payega|sakega|jayega|jaega|hoga|chahiye)\b)", "tak"),
    (r"\b(samay|time|draft|budget|hindi|english|marathi|beech|is|iss|us|uss|ek|dono|baad|shuru|ant|end|first|pehle|pahle)\s+me\b", r"\1 mein"),
    (r"\bme\s+(?=kar|ban|bhej|de|rakho)\b", "mein "),
    (r"\bto\s+(?=(?:bahut|zyada|thoda|kam|mat|phir|ab|abhi|yeh|ye|kar|de|bhej)\b)", "toh "),
    (r"\b(?:mahanga|mehnga)\b", "mehenga"),
    (r"\b(?:kripaya|krippya)\b", "kripya"),
    (r"\b(?:pichle)\b", "pichhle"),
    (r"\b(?:chote)\b", "chhote"),
    (r"\b(kaam|urgent|tight|karna|hona|chahiye|zyada|kam|zaroori|theek|thik|ready|chota|bada)\s+he\b(?=[.!?,]|\s|$)", r"\1 hai"),
    (r"\b(payega|hoga|sakega|chahiye)\s+ka\b(?=\s*\??(?:$|\s))", r"\1 kya"),
)


def _normalize_roman_hinglish_variants(text: str) -> str:
    """Normalize phonetic/spelling Hinglish variations canonically in context before translation."""
    out = text
    for pat, repl in _HINGLISH_VARIANT_SUBS:
        out = re.sub(pat, repl, out, flags=re.IGNORECASE)
    return out


# Brief idioms Google mistranslates word by word; rewritten in Hinglish/English it renders them correctly.
_HINGLISH_BRIEF_PHRASES: tuple[tuple[str, str], ...] = (
    # "agar ho sake toh dark mode bhi" came back as "If you want then ..."
    (r"\b(?:agar\s+)?ho\s+sake\s+(?:to|toh)\b|\bagar\s+possible\s+(?:ho\s+)?(?:to|toh)\b", "if possible"),
    # "hosting aap dekh lena" means "you handle the hosting", not "you can check the hosting"
    (r"\b(aap|aapko|tum|tumhe)\b([^,.;!?\n]{0,30}?)\b(?:dekh|sambhal|sambhaal)\s+(lena|lo|lijiye|lena\s+na|lenge)\b",
     r"\1\2 handle kar \3"),
    (r"\b(?:dekh|sambhal|sambhaal)\s+(lena|lo|lijiye)\b(?=[^,.;!?\n]{0,30}?\b(?:aap|tum)\b)", r"handle kar \1"),
    # "parso se pehle" came back as "the day before tomorrow" (= today)
    (r"\bpar(?:so|son|soon)\s+se\s+pehle\b", "day after tomorrow se pehle"),
)


def _prepare_hinglish_brief_phrases(text: str) -> str:
    out = text
    for pat, repl in _HINGLISH_BRIEF_PHRASES:
        out = re.sub(pat, repl, out, flags=re.IGNORECASE)
    return out


def _roman_hinglish_to_devanagari(text: str) -> str:
    """Transliterate Romanized Hindi words to Devanagari while keeping English words intact."""
    protected, pii_map = _protect_pii_tokens(_prepare_hinglish_brief_phrases(_normalize_roman_hinglish_variants(text)))

    def _repl(m: re.Match[str]) -> str:
        w = m.group(0)
        low = w.lower()
        if low in _ROMAN_TO_DEVANAGARI:
            return _ROMAN_TO_DEVANAGARI[low]
        if (
            _indic_transliterate is not None
            and sanscript is not None
            and low not in _ENGLISH_PRESERVE
            and low not in _DOMAIN_LOANWORDS
            and re.search(r"(?:enge|ega|iye|wana|wani|oonga|unga|oge)$", low)
        ):
            try:
                return _indic_transliterate(low, sanscript.ITRANS, sanscript.DEVANAGARI)
            except Exception:
                return w
        return w

    converted = re.sub(r"\b[a-zA-Z]+\b", _repl, protected)
    return _restore_pii_tokens(converted, pii_map)


def _polish_english_grammar(text: str) -> str:
    """Post-process translated English for natural readability without distorting facts."""
    out = re.sub(r"\b(don|doesn|didn|won|can|shouldn|wouldn|couldn|isn|aren|haven|hasn|wasn|weren)'{1,2}\s*t\b", r"\1't", text, flags=re.IGNORECASE)
    out = re.sub(r"\b(i|we|you|they|it|that)'{1,2}\s*(ll|ve|re|m|s)\b", lambda m: f"{m.group(1)}'{m.group(2).lower()}", out, flags=re.IGNORECASE)
    if re.search(r"\b(?:website|web\s*site|webpage|web\s*page|business|company|client|customer)\b", out, re.IGNORECASE):
        out = re.sub(r"\bforum\s+to\s+contact\b", "form to contact", out, flags=re.IGNORECASE)
        out = re.sub(r"\bcontact\s+forum\b", "contact form", out, flags=re.IGNORECASE)
    out = re.sub(r"\bKripp?ya,?\s*", "Please ", out, flags=re.IGNORECASE)
    out = re.sub(
        r"\b(?:the\s+)?website\s*,?\s*mobile\s+or\s+laptop\s*,?\s*you\s+should\s+work\s+properly\s+in\s+both(?:\s+of\s+them)?\b",
        "the website should work properly on both mobile and laptop",
        out,
        flags=re.IGNORECASE,
    )
    out = re.sub(
        r"\bboth\s+(?:the\s+)?website\s+and\s+mobile\s+laptops?\s+should\s+work\s+properly\b",
        "the website should work properly on both mobile and laptop",
        out,
        flags=re.IGNORECASE,
    )
    if re.search(r"\b(?:layout|space|spaces|spacing|presentation)\b", out, re.IGNORECASE):
        out = re.sub(r"\bsomething\s+a\s+little\s+more\s+worn\b", "something a little cleaner", out, flags=re.IGNORECASE)
        out = re.sub(r"\btoo\s+fast\s+either\b", "too empty either", out, flags=re.IGNORECASE)
    out = re.sub(r"\bmobile\s+laptops\b", "mobile and laptop", out, flags=re.IGNORECASE)
    out = re.sub(r"\bBasic\s+will\s+be\s+(\d+(?:\s*-\s*\d+)?)\s+pages?\b", r"There will be \1 basic pages", out, flags=re.IGNORECASE)
    out = re.sub(
        r"\bto\s+design\s+a\s+post\s+for\s+(my|our)\s+([a-z0-9 ]+?)\s+page\s+for\s+(\d+\s+[a-z0-9 -]+?\s+posts?)\b",
        r"to design \3 for \1 \2 page",
        out,
        flags=re.IGNORECASE,
    )
    out = re.sub(
        r"\bDesigns\s+aesthetic\s+and\s+eye[- ]catching\s+should\s+be\s+(?:needed|done)\b",
        "The designs should be aesthetic and eye-catching",
        out,
        flags=re.IGNORECASE,
    )
    out = re.sub(
        r"\b(the\s+budget\s+is\s+(?:a\s+bit\s+)?tight(?:\s+right\s+now)?)\s*,?\s+so\s+don'?t\s+tell\s+me\s+about\s+the\s+price\b",
        r"\1, so don't quote something too expensive",
        out,
        flags=re.IGNORECASE,
    )
    out = re.sub(r"\bfor\s+the\s+first\s+time,?\s+(?:then\s+)?you\s+can\s+make\s+small\s+changes\b", "on the first try, small changes can be made", out, flags=re.IGNORECASE)
    out = re.sub(r"\beye\s+catching\b", "eye-catching", out, flags=re.IGNORECASE)
    out = re.sub(r"\bdesign\s+clean\s+should\s+be\b", "the design should be clean", out, flags=re.IGNORECASE)
    out = re.sub(r"\bthere\s+should\s+be\s+([^.,;!?]+?)\s+is\s+not\s+needed\b", r"\1 is not needed", out, flags=re.IGNORECASE)
    out = re.sub(r"(?:^|(?<=[.!?]\s))Want\s+to\s+([^.!?]*?\bour\b)", r"We want to \1", out)
    out = re.sub(r"(?:^|(?<=[.!?]\s))Want\s+to\s+([^.!?]*?\bmy\b)", r"I want to \1", out)
    out = re.sub(r"(?:^|(?<=[.!?]\s))Want\s+(a\s+(?:simple|clean|modern|premium)\b)", r"I want \1", out)
    out = re.sub(r"\s{2,}", " ", out).strip()
    out = re.sub(r"\s+([,.;!?])", r"\1", out)
    out = re.sub(r",\s*,+", ",", out)
    out = re.sub(r"\?{2,}", "?", out)
    out = re.sub(r"([,;])([^\s\d])", r"\1 \2", out)
    out = re.sub(r"(?<=[a-z]{2})([.!?])(?=[A-Z][a-z])", r"\1 ", out)
    out = re.sub(r"\bchargis\b", "charges", out, flags=re.IGNORECASE)
    out = re.sub(
        r"(^|(?<!\b[a-zA-Z])(?<!\b[ap]\.m)(?<!\be\.g)(?<!\bi\.e)(?<!\betc)(?<!\bvs)[.!?]\s+)([a-z])",
        lambda m: m.group(1) + m.group(2).upper(),
        out,
    )
    return out


def clean_whisper_translation(text: str) -> str:
    """Normalize Whisper's direct English translation without invoking remote machine translation."""
    return _polish_english_grammar(sanitize_text_output(text))


_PHONETIC_INDIC_AUDIO_CUE_RE = re.compile(
    r"\b(amcha|aamcha|amca|kursach\w*|coorsach\w*|koorsach\w*|mahin(?:ay|i)?at|mahinyat|mahi\s*niy\w*|"
    r"meepath\w*|mipath\w*|patamin|patavin|pathvin|pathven|pathaveen|kharu|banway\w*|banavayat|banovais\w*|pizbana|at\s+hik|purcha|furcha)\b",
    re.IGNORECASE,
)


def _has_phonetic_indic_audio_cues(text: str) -> bool:
    """True when text contains phonetic Romanized Marathi/Indic Whisper artifacts."""
    return bool(_PHONETIC_INDIC_AUDIO_CUE_RE.search(text))


def _normalize_phonetic_audio_indic(text: str) -> str:
    """Normalize Whisper phonetic Marathi/Indic syllables into clean English when cues exist."""
    if not _has_phonetic_indic_audio_cues(text):
        return text
    out = text

    # 1. Positional SOV phonetic Marathi clause: "<our> <subject> <for-a> landing page <need-built>"
    out = re.sub(
        r"\b(?:our|amcha|aamcha|amca|amchya|aamchya)\s+([a-z0-9 ,&-]+?)\s+"
        r"(?:(?:30|at\s+the\s+lake|at\s+hik|ati\s+ek|sathi)\s*,?\s*)(?:is\s+(?:a|an)\s+|ek\s+|a\s+)?"
        r"landing\s+(?:piece|piz\w*|piss|page|is\s+made\s+from\s+this)"
        r"(?:\s+(?:by\s+the\s+lake|banvay\w*|banway\w*|banavay\w*|banovais\w*|bana\w*|wait\s+se\s+(?:ahe|ahi|aahe)))?(?:\s+(?:se\s+)?(?:ahe|ahi|aahe|aa\s+hai))?\b",
        lambda m: (
            "We are creating a landing page for our "
            + " ".join(
                w.lower() if (w[:1].isupper() and w[1:].islower()) else w
                for w in m.group(1).strip().split()
            )
        ),
        out,
        flags=re.IGNORECASE,
    )

    # 2. "<course> details <I-will-send>" SOV clause
    out = re.sub(
        r"\b(?:kursachhi|kursachi|koorsachi|coorsachi|coorsachhi|kurs[a-z]*chi|course\s*chi)\s+(?:mahiti|mahi\s*ti|details?)\s+"
        r"(?:meepathamin|mipathamin|meepathvin|mipathvin|mipatamin|meepatamin|m[ie]\s+pat[ae]?min|m[ie]\s+patavin|m[ie]\s+pathv[ie]n|mi\s+pathaveen)\b",
        "I will send the course details",
        out,
        flags=re.IGNORECASE,
    )
    out = re.sub(
        r"\bI\s+am\s+Pathaveen\s+from\s+(?:Kursachi|Kursachhi|Koorsachi|Course\s*chi)\b",
        "I will send the course details",
        out,
        flags=re.IGNORECASE,
    )

    # 3. "<but> final launch next month" clause after details clause or as sentence
    out = re.sub(
        r"(?:,\s*|\s+)(?:(?:will|when|and|but|pan|pun)\s+)?(?:(?:i|we)\s+will\s+do\s+)?final\s+(?:launch|loans?)\s+"
        r"(?:for\s+|full\s+)?(?:chha|cha|pudhc[a-z]*|pudhch[a-z]*|purch[a-z]*|furch[a-z]*)\s+mahi\s*n(?:ay|ia|a|iy|y)?at\s+(?:kharu|karu)\b",
        ", but we will do the final launch next month",
        out,
        flags=re.IGNORECASE,
    )
    out = re.sub(
        r"\b(?:(?:will|when|and|but|pan|pun)\s+)?final\s+(?:launch|loans?)\s+"
        r"(?:for\s+|full\s+)?(?:chha|cha|pudhc[a-z]*|pudhch[a-z]*|purch[a-z]*|furch[a-z]*)\s+mahi\s*n(?:ay|ia|a|iy|y)?at\s+(?:kharu|karu)\b",
        "We will do the final launch next month",
        out,
        flags=re.IGNORECASE,
    )

    # 4. Individual phonetic stems so partial variants also translate cleanly
    for pat, eng in (
        (r"\b(?:kursachhi|kursachi|koorsachi|coorsachi|coorsachhi|kurs[a-z]*chi)\s+(?:mahiti|mahi\s*ti|details?)\b", "course details"),
        (r"\b(?:meepathamin|mipathamin|meepathvin|mipathvin|mipatamin|meepatamin|m[ie]\s+pat[ae]?min|m[ie]\s+patavin|m[ie]\s+pathv[ie]n|mi\s+pathaveen)\b", "I will send"),
        (r"\b(?:pudhc[a-z]*|pudhch[a-z]*|purch[a-z]*|furch[a-z]*|chha|cha)\s+mahi\s*n(?:ay|ia|a|iy|y)?at\b", "next month"),
        (r"\bmahin(?:ay|ia|a|y)?at\b", "next month"),
        (r"\bmahiti\b|\bmahi\s+ti\b", "details"),
        (r"\b(?:kharu|karu)\b", "we will do"),
        (r"\b(?:amcha|aamcha|amca)\b", "our"),
        (r"\bpizbana\b|\bpiss\s+banovaise\b", "page built"),
        (r"\blanding\s+(?:piece|piss)\b", "landing page"),
        (r"\bwait\s+se\s+(?:ahe|ahi|aahe)\b", "need to build"),
    ):
        out = re.sub(pat, eng, out, flags=re.IGNORECASE)
    # Strip trailing echoed coaching-class fragment emitted by Whisper-small at end of clip
    out = re.sub(r"\.\s*Our\s+coaching\s+(?:class\s+30|30)\s*$", ".", out, flags=re.IGNORECASE)
    out = re.sub(r"\.\s*Our\s+coaching\s*$", ".", out, flags=re.IGNORECASE)

    return _polish_english_grammar(out)


def _normalize_hinglish_time(text: str) -> str:
    """Convert common Hinglish date/time phrases into natural English."""
    out = text
    for src, eng in (
        (r"\bkal\s+shaam\s+ko\b", "tomorrow evening"),
        (r"\bkal\s+shaam\b", "tomorrow evening"),
        (r"\bkal\s+subah\s+ko\b", "tomorrow morning"),
        (r"\bkal\s+subah\b", "tomorrow morning"),
        (r"\bkal\s+raat\s+ko\b", "tomorrow night"),
        (r"\bkal\s+raat\b", "tomorrow night"),
        (r"\baaj\s+shaam\s+ko\b", "this evening"),
        (r"\baaj\s+shaam\b", "this evening"),
        (r"\baaj\s+raat\s+ko\b", "tonight"),
        (r"\baaj\s+raat\b", "tonight"),
        (r"\baaj\s+subah\b", "this morning"),
        (r"\bparso\b", "the day after tomorrow"),
        (r"\bkal\b", "tomorrow"),
        (r"\baaj\b", "today"),
    ):
        out = re.sub(src, eng, out, flags=re.IGNORECASE)
    return out


def _rewrite_hinglish_purpose_clauses(text: str) -> str:
    """Rewrite Hinglish '<time> ke <noun> ke liye' and '<purpose> ke liye ek <obj>' inside phrases."""
    out = _normalize_hinglish_time(text)
    out = re.sub(
        r"\b(tomorrow|today|the day after tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+ke\s+([a-z0-9_-]+)\s+ke\s+liye\b",
        lambda m: f"for {m.group(1).lower()}'s {m.group(2)}",
        out,
        flags=re.IGNORECASE,
    )
    out = re.sub(r"\b(?:apne|apni|apna)\s+(.+?)\s+ke\s+liye\b", r"for my \1", out, flags=re.IGNORECASE)
    out = re.sub(r"\b(?:hamare|hamari|hamara)\s+(.+?)\s+ke\s+liye\b", r"for our \1", out, flags=re.IGNORECASE)
    out = re.sub(r"\b([^.,;!?]+?)\s+ke\s+liye\b", r"for \1", out, flags=re.IGNORECASE)
    # Reorder "for <target> ek <item>" -> "a <item> for <target>"
    out = re.sub(
        r"\b(for\s+[^.,;!?]+?)\s+\bek\s+(.+)$",
        r"a \2 \1",
        out.strip(),
        flags=re.IGNORECASE,
    )
    out = re.sub(r"^ek\s+", "a ", out, flags=re.IGNORECASE)
    return re.sub(r"\s{2,}", " ", out).strip()


def _translate_clause_offline(clause: str) -> str:
    """Grammar-aware SOV->SVO Hinglish-to-English clause translator used as offline fallback."""
    c = _normalize_roman_hinglish_variants(clause.strip())
    if not c:
        return c

    greeting = ""
    m_greet = re.match(r"^(hey|hi|hello)[,!\s]+(.+)$", c, re.IGNORECASE)
    if m_greet:
        greeting = f"{m_greet.group(1).capitalize()}, "
        c = m_greet.group(2).strip()

    c = re.sub(r"^(?:bhai|yaar|dekho|suno)[,\s]+", "", c, flags=re.IGNORECASE)
    c = re.sub(r"\bchargis\b", "charges", c, flags=re.IGNORECASE)
    c = re.sub(r"\baur\b", "and", c, flags=re.IGNORECASE)

    # Handle leading conjunctions ("par ...", "lekin ...", "magar ...", "but ...")
    lead = ""
    m_conj = re.match(r"^(?:par|lekin|magar|but)\s+(.+)$", c, re.IGNORECASE)
    if m_conj:
        lead = "but "
        c = m_conj.group(1).strip()

    def _finish(s: str) -> str:
        res = f"{lead}{s}" if lead else s
        return f"{greeting}{res}" if greeting else res

    # 0e. Relative review assessment: "jo <obj> <subj> <past_verb> (the) (na)" -> "the <obj> <subj> <verb>"
    m_rel = re.match(
        r"^jo\s+(.+?)\s+(tumne|aapne|maine|humne)\s+(bheje|bheji|bheja|banaye|banayi|banaya|diye|diya|likhe|likha|share\s+kiye)(?:\s+the)?(?:\s+na)?$",
        c,
        re.IGNORECASE,
    )
    if m_rel:
        subj_map = {"tumne": "you", "aapne": "you", "maine": "I", "humne": "we"}
        past_map = {
            "bheje": "sent", "bheji": "sent", "bheja": "sent",
            "banaye": "made", "banayi": "made", "banaya": "made",
            "diye": "gave", "diya": "gave",
            "likhe": "wrote", "likha": "wrote",
            "share kiye": "shared",
        }
        s_en = subj_map[m_rel.group(2).lower()]
        v_en = past_map[re.sub(r"\s+", " ", m_rel.group(3).lower())]
        return _finish(f"the {m_rel.group(1).strip()} {s_en} {v_en}")

    # 0f. Overall quality assessment: "overall (bahut/kaafi)? <adj> hai/hain"
    m_qual = re.match(
        r"^(?:overall\s+)?(?:(bahut|kaafi)\s+)?(achhe|achha|badhiya|sahi|theek)(?:\s+(hai|hain))?$",
        c,
        re.IGNORECASE,
    )
    if m_qual and re.search(r"\b(?:overall|hai|hain|bahut|kaafi)\b", c, re.IGNORECASE):
        overall = "overall " if re.search(r"\boverall\b", c, re.IGNORECASE) else ""
        adv = "very " if m_qual.group(1) else ""
        be = "are" if ((m_qual.group(3) or "").lower() == "hain" or m_qual.group(2).lower() == "achhe") else "is"
        return _finish(f"{be} {overall}{adv}good")

    # 0g. Impression / tone critique: "(bas) (thode/thoda/kaafi/bahut)? (zyada)? <adj> lag rahe/raha/rahi (hain/hai)"
    m_seem = re.match(
        r"^(?:(bas)\s+)?(?:(thode|thoda|thodi|kaafi|bahut)\s+)?(?:(zyada)\s+)?(.+?)\s+lag\s+(?:rahe|raha|rahi)(?:\s+(?:hai|hain))?$",
        c,
        re.IGNORECASE,
    )
    if m_seem:
        deg_w = (m_seem.group(2) or "").lower()
        deg = "a bit " if deg_w in ("thode", "thoda", "thodi") else ("very " if deg_w in ("kaafi", "bahut") else "")
        too = "too " if m_seem.group(3) else ""
        prefix = "they just seem " if m_seem.group(1) else "seem "
        return _finish(f"{prefix}{deg}{too}{m_seem.group(4).strip()}")

    # 0h. Negative resemblance / corporate disclaimer: "(matlab) aisa nahi lagna chahiye ki <subclause>"
    m_like = re.match(
        r"^(?:(matlab)\s+)?aisa\s+nahi\s+lagna\s+chahiye\s+ki\s+(.+)$",
        c,
        re.IGNORECASE,
    )
    if m_like:
        sub = m_like.group(2).strip()
        m_act = re.match(
            r"^(?:koi\s+)?(.+?)\s+([a-zA-Z]+)\s+kar\s+(?:rahi|raha|rahe)(?:\s+(?:hai|hain))?$",
            sub,
            re.IGNORECASE,
        )
        if m_act:
            actor = m_act.group(1).strip()
            v = m_act.group(2).lower()
            v_ing = f"{v[:-1]}ing" if (v.endswith("e") and not v.endswith("ee")) else f"{v}ing"
            sub_en = f"a {actor} is {v_ing}"
        else:
            sub_en = sub
        lead_m = "I mean, " if m_like.group(1) else ""
        return _finish(f"{lead_m}it shouldn't look like {sub_en}")

    # 0i. Keep-same & appreciation clauses: "(and) <obj> same rakhna", "woh mujhe kaafi pasand aaye"
    m_keep = re.match(
        r"^(?:(and)\s+)?(.+?)\s+(?:same|wahi|waise\s+hi)\s+(?:rakhna|rakho|rakhiye)$",
        c,
        re.IGNORECASE,
    )
    if m_keep:
        conj = f"{m_keep.group(1).lower()} " if m_keep.group(1) else ""
        return _finish(f"{conj}keep the {m_keep.group(2).strip()} the same")

    m_liked = re.match(
        r"^(?:(woh|wo|ye|yeh)\s+)?(mujhe|humein|humko)\s+(?:(kaafi|bahut)\s+)?pasand\s+(aaye|aaya|aayi)(?:\s+(?:hai|hain))?$",
        c,
        re.IGNORECASE,
    )
    if m_liked:
        subj = "we" if m_liked.group(2).lower() in ("humein", "humko") else "I"
        adv = "really " if m_liked.group(3) else ""
        obj = "them" if m_liked.group(4).lower() == "aaye" else "it"
        return _finish(f"{subj} {adv}liked {obj}")

    # 0j. Adjustment imperative: "(bas) <obj> (thodi/thoda) <change/verb> kar do"
    m_adj = re.match(
        r"^(?:(bas)\s+)?(.+?)\s+(?:(thodi|thoda|thode)\s+)?(?:(change|update|modify|revise|tweak|adjust|improve|simplify)|(badal))\s*(?:kar\s*)?(?:do|de|dijiye)$",
        c,
        re.IGNORECASE,
    )
    if m_adj:
        just = "just " if m_adj.group(1) else ""
        verb = (m_adj.group(4) or "change").lower()
        bit = " a bit" if m_adj.group(3) else ""
        return _finish(f"{just}{verb} the {m_adj.group(2).strip()}{bit}")
    # 0. Feasibility timing question: "(kya) <time> tak (ye/kaam) (ho/ban) payega/sakega/hoga (kya)?"
    m_feas = re.match(
        r"^(?:kya\s+)?(.+?)\s+tak\s+(?:(?:ye|yeh|it|kaam)\s+)?(?:(?:ho|ban)\s+)?(?:payega|sakega|jayega|jaega|hoga|ho\s+payega|ho\s+sakta\s+hai)(?:\s+kya)?\s*\??$",
        c,
        re.IGNORECASE,
    )
    if m_feas:
        when = _normalize_hinglish_time(m_feas.group(1).strip())
        return _finish(f"Can it be done by {when}")

    # 0b. Urgent / degree + kaam hai: "(thoda/bahut) <adj> kaam hai"
    m_work = re.match(
        r"^(?:(thoda|thodi|bahut|ekdum)\s+)?(.+?)\s+kaam\s+(?:hai|hain)$",
        c,
        re.IGNORECASE,
    )
    if m_work:
        deg_map = {"thoda": "slightly", "thodi": "slightly", "bahut": "very", "ekdum": "very"}
        deg = deg_map.get((m_work.group(1) or "").lower(), "")
        adj = m_work.group(2).strip()
        phrase = f"{deg} {adj}".strip()
        return _finish(f"this is {phrase} work")

    # 0c. Style requirement: "<subj> <adj> hona chahiye" -> "The <subj> should be <adj>"
    m_should = re.match(
        r"^([a-zA-Z][a-zA-Z0-9 _-]{1,30}?)\s+(.+?)\s+hona\s+chahiye$",
        c,
        re.IGNORECASE,
    )
    if m_should:
        subj_w = m_should.group(1).strip().lower()
        adj_w = m_should.group(2).strip()
        return _finish(f"the {subj_w} should be {adj_w}")

    # 0d. Negative intensity constraint: "zyada/bahut/itna <adj> nahi (hona chahiye)" -> "not too <adj>"
    m_neg_deg = re.match(
        r"^(?:zyada|bahut|itna)\s+(.+?)\s+nahi(?:\s+hona\s+chahiye)?$",
        c,
        re.IGNORECASE,
    )
    if m_neg_deg:
        return _finish(f"not too {m_neg_deg.group(1).strip()}")

    # 1. Question: "<scope> kitna <verb> karoge/karenge?" -> "How much will you <verb> <scope>?"
    m_q = re.match(
        r"^(?:(.+?)\s+)?kitna\s+([a-zA-Z]+)\s+(?:karoge|karenge|karega|lagega)\s*(\??)$",
        c,
        re.IGNORECASE,
    )
    if m_q:
        scope = (m_q.group(1) or "").strip()
        verb = m_q.group(2).lower()
        qmark = m_q.group(3) or "?"
        scope_part = f" {scope.lower()}" if scope else ""
        return _finish(f"How much will you {verb}{scope_part}{qmark}")

    # 2a. Let's do a call / discussion: "(pehle) (ek) <obj> kar lete/sakte hain (<time>)"
    m_lets = re.match(
        r"^(pehle\s+)?(?:(ek)\s+)?(.+?)\s+kar\s+(?:lete|lein|len|sakte)\s+(?:hain|hai)(?:\s+(.+))?$",
        c,
        re.IGNORECASE,
    )
    if m_lets:
        first = "first " if m_lets.group(1) else ""
        art = "a " if m_lets.group(2) else ""
        obj = m_lets.group(3).strip()
        tail = _normalize_hinglish_time(m_lets.group(4).strip()) if m_lets.group(4) else ""
        tail_part = f" {tail}" if tail else ""
        return _finish(f"{first}let's do {art}{obj}{tail_part}")

    # 2b. Client action promise (subject at start OR after object):
    #     "Main raw footage provide kar dunga" OR "Figma design main bhej dunga"
    _verb_map = {
        "bhej": "send",
        "bheja": "send",
        "bhejunga": "send",
        "de": "give",
        "kar": "do",
        "provide": "provide",
        "share": "share",
        "send": "send",
        "upload": "upload",
    }
    m_promise_pre = re.match(
        r"^(main|hum)\s+(.+?)\s+([a-zA-Z]+)(?:\s+kar)?\s+(?:dunga|doonga|denge|dungi|dedunga)$",
        c,
        re.IGNORECASE,
    )
    if m_promise_pre:
        subj = "We" if m_promise_pre.group(1).lower() == "hum" else "I"
        obj = m_promise_pre.group(2).strip()
        verb = _verb_map.get(m_promise_pre.group(3).lower(), m_promise_pre.group(3).lower())
        return _finish(f"{subj} will {verb} the {obj}")

    m_promise_mid = re.match(
        r"^(.+?)\s+(main|hum)\s+([a-zA-Z]+)(?:\s+kar)?\s+(?:dunga|doonga|denge|dungi|dedunga)$",
        c,
        re.IGNORECASE,
    )
    if m_promise_mid:
        obj = m_promise_mid.group(1).strip()
        obj = re.sub(r"^(Details|Images|Photos|Pictures|Content|Copy|Text|Files)\b", lambda m: m.group(1).lower(), obj)
        subj = "We" if m_promise_mid.group(2).lower() == "hum" else "I"
        verb = _verb_map.get(m_promise_mid.group(3).lower(), m_promise_mid.group(3).lower())
        return _finish(f"{subj} will {verb} the {obj}")

    # 3. Causative request with optional purpose:
    #    "(Mujhe/Humko) (apne <ctx> ke liye) (ek) <obj> (<verb>) banwani/karwani/banwana/karwana hai/hain"
    m_cause = re.match(
        r"^(?:(mujhe|humko|humein)\s+)?(?:(apne|apni|apna)\s+(.+?)\s+ke\s+liye\s+)?(ek\s+)?(.+?)\s+(?:(edit|design|build|make|create|develop|update|prepare|write|code)\s+)?(karwani|karwana|banwani|banwana|banana)\s+(?:hai|hain)$",
        c,
        re.IGNORECASE,
    )
    if m_cause:
        subj = "We" if (m_cause.group(1) or "").lower() in ("humko", "humein") else "I"
        ctx = _rewrite_hinglish_purpose_clauses((m_cause.group(3) or "").strip())
        art = "a " if m_cause.group(4) else ""
        obj = _rewrite_hinglish_purpose_clauses(m_cause.group(5).strip())
        explicit_verb = (m_cause.group(6) or "").lower()
        stem = m_cause.group(7).lower()
        pp_map = {"edit": "edited", "design": "designed", "build": "built", "make": "made", "create": "created"}
        if explicit_verb:
            pp = pp_map.get(explicit_verb, f"{explicit_verb}ed")
        elif stem.startswith("ban"):
            pp = "built"
        else:
            pp = "done"
        for_part = f" for my {ctx}" if ctx else ""
        return _finish(f"{subj} want to get {art}{obj} {pp}{for_part}")

    # 4. "(Mujhe/Humko) (thode/thoda/ek) <items> chahiye" -> "I/We need <items>"
    m_need = re.match(
        r"^(?:(mujhe|humko|humein)\s+)?(?:(?:thode|thoda|thodi)\s+)?(.+?)\s+(?:jaldi\s+)?(?:chahiye)$",
        c,
        re.IGNORECASE,
    )
    if m_need:
        subj = "We" if (m_need.group(1) or "").lower() in ("humko", "humein") else "I"
        items = _rewrite_hinglish_purpose_clauses(m_need.group(2).strip())
        urgently = " urgently" if re.search(r"\bjaldi\s+chahiye$", c, re.I) else ""
        return _finish(f"{subj} need {items}{urgently}")

    # 5. Copula declarative: "(<poss>) <subject> (<degree>) <predicate> hai/hain"
    m_copula = re.match(
        r"^(?:(hamara|hamari|hamare|apna|apni|apne|mera|meri|mere|tumhara|aapka|ye|yeh)\s+)?"
        r"([a-zA-Z][a-zA-Z0-9_-]{1,25})\s+"
        r"(?:(thoda|thodi|thode|bahut|kaafi|ekdum)\s+)?"
        r"(.+?)\s+(hai|hain)$",
        c,
        re.IGNORECASE,
    )
    if m_copula and (
        m_copula.group(1)
        or (
            not re.search(
                r"\b(?:lag|rahe|raha|rahi|kar|chahiye|rakhna|aaye|pasand|ban|jo|tumne|matlab|overall|bas)\b",
                c,
                re.IGNORECASE,
            )
            and len(m_copula.group(4).strip().split()) <= 4
        )
    ):
        poss_map = {
            "hamara": "our ", "hamari": "our ", "hamare": "our ",
            "apna": "our ", "apni": "our ", "apne": "our ",
            "mera": "my ", "meri": "my ", "mere": "my ",
            "tumhara": "your ", "aapka": "your ", "ye": "this ", "yeh": "this ",
        }
        deg_map = {"thoda": "a bit ", "thodi": "a bit ", "thode": "a bit ", "bahut": "very ", "ekdum": "very ", "kaafi": "quite "}
        poss = poss_map.get((m_copula.group(1) or "").lower(), "")
        subj_w = m_copula.group(2).strip()
        deg = deg_map.get((m_copula.group(3) or "").lower(), "")
        pred = _normalize_hinglish_time(m_copula.group(4).strip())
        be = "are" if m_copula.group(5).lower() == "hain" else "is"
        return _finish(f"{poss}{subj_w} {be} {deg}{pred}")

    # 6. Look/style comma modifier following a build clause: "clean and modern look" -> "with a clean and modern look"
    if (
        re.match(r"^(?:a\s+)?[a-z0-9 ,&-]{2,40}\s+look$", c, re.IGNORECASE)
        and not re.search(r"\b(?:i|we|need|want|mujhe|humko|chahiye)\b", c, re.IGNORECASE)
    ):
        clean_look = re.sub(r"^with\s+", "", c, flags=re.IGNORECASE)
        art = "" if re.match(r"^(?:a|an)\s+", clean_look, re.IGNORECASE) else "a "
        return _finish(f"with {art}{clean_look}")

    out = _rewrite_hinglish_purpose_clauses(c)
    for src, eng in _OFFLINE_PHRASE_FALLBACK:
        out = re.sub(rf"(?<!\w){re.escape(src)}(?!\w)", eng, out, flags=re.IGNORECASE)
    return _finish(out) if out != c or lead or greeting else c


def _offline_hinglish_to_english(text: str) -> str:
    """Split text into sentences and sub-clauses for grammar-aware Hinglish-to-English conversion."""
    norm_text = _normalize_roman_hinglish_variants(text)
    sent_parts = re.split(r"([.!?\n]+)", norm_text)
    rebuilt: list[str] = []
    for idx in range(0, len(sent_parts), 2):
        seg = sent_parts[idx]
        punct = sent_parts[idx + 1] if idx + 1 < len(sent_parts) else ""
        if not seg.strip():
            rebuilt.append(punct)
            continue
        # Preserve leading greeting (e.g. "Hey, ") attached to its first clause; strip bare filler vocatives ("Yaar, ")
        lead_greet = ""
        m_g = re.match(r"^(\s*(?:hey|hi|hello),\s+)(.+)$", seg, re.IGNORECASE)
        if m_g:
            lead_greet = f"{m_g.group(1).strip().capitalize()} "
            seg = m_g.group(2)
        seg = re.sub(r"^\s*(?:yaar|bhai|dekho|suno),\s+", "", seg, flags=re.IGNORECASE)
        # Split sub-clauses on commas, semicolons, or contrastive conjunctions ("but", "lekin", "par", "magar")
        sub_parts = re.split(r"(,\s*(?![a-z]+\s+and\b)|;\s*|\s+(?=(?:but|lekin|par|magar)\b))", seg, flags=re.IGNORECASE)
        translated_subs: list[str] = []
        for s_idx in range(0, len(sub_parts), 2):
            sub = sub_parts[s_idx]
            sep = sub_parts[s_idx + 1] if s_idx + 1 < len(sub_parts) else ""
            if not sub.strip():
                translated_subs.append(sep)
                continue
            translated = _translate_clause_offline(sub)
            if translated_subs and re.match(r"^(?:are|is)\s+overall\b", translated, re.IGNORECASE):
                translated_subs[-1] = re.sub(r",\s*$", " ", translated_subs[-1])
            elif translated_subs and translated.lower().startswith("but ") and not translated_subs[-1].rstrip().endswith(","):
                translated_subs[-1] = translated_subs[-1].rstrip() + ", "
            translated_subs.append(translated + sep)
        rebuilt.append(lead_greet + "".join(translated_subs) + punct)
    return _polish_english_grammar("".join(rebuilt))


_TRANSLATOR_TIMEOUT_LLM_VERIFY = 4.0

_LLM_TRANSLATE_SYSTEM = (
    "Translate the client message faithfully into clean, natural English. "
    "Do NOT invent, guess, or distort time/launch/action phrases into unrelated billing or fee concepts not present in the source. "
    "Preserve placeholders like [PHONE_1], [EMAIL_1], [PRICE_1] verbatim. "
    "Output ONLY the translated English text."
)

_LLM_VERIFY_SYSTEM = (
    "You are Check 2 of a strict two-check client-brief translation verifier. "
    "Given ORIGINAL_INPUT and DRAFT_ENGLISH:\n"
    "1. Verify NO key nouns, deliverables, numbers, timelines, or negations (don't/not/no/without) were dropped, added, or flipped (I vs you).\n"
    "2. Fix stiff or literal phrasing (Hinglish, Tamil, Marathi, Chinese, Spanish, French) into clear, grammatical, natural English.\n"
    "3. Preserve placeholders like [PHONE_1], [EMAIL_1], [PRICE_1] verbatim and NEVER invent facts or currency units not present in ORIGINAL_INPUT.\n"
    "Output ONLY the verified English text."
)


def _call_configured_llm(system_prompt: str, prompt_user: str, timeout_s: float = _TRANSLATOR_TIMEOUT_LLM) -> str | None:
    """Call the configured LLM provider (Anthropic, OpenAI, Groq, or Gemini) with a strict timeout."""
    anthropic_key = os.getenv("ANTHROPIC_API_KEY")
    if anthropic_key:
        base = os.getenv("ANTHROPIC_BASE_URL", "https://api.anthropic.com").rstrip("/")
        model = os.getenv("ANTHROPIC_MODEL", "claude-haiku-4-5-20251001")
        payload = json.dumps(
            {
                "model": model,
                "max_tokens": 800,
                "system": system_prompt,
                "messages": [{"role": "user", "content": prompt_user}],
            }
        ).encode("utf-8")
        req = urllib.request.Request(
            f"{base}/v1/messages",
            data=payload,
            headers={
                "content-type": "application/json",
                "x-api-key": anthropic_key,
                "anthropic-version": "2023-06-01",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout_s) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            blocks = data.get("content", [])
            text_out = " ".join(b.get("text", "") for b in blocks if b.get("type") == "text").strip()
            if text_out:
                return text_out
        except Exception:
            pass

    for key_env, base_env, default_base, model_env, default_model in (
        ("OPENAI_API_KEY", "OPENAI_BASE_URL", "https://api.openai.com", "OPENAI_MODEL", "gpt-4o-mini"),
        ("GROQ_API_KEY", "GROQ_BASE_URL", "https://api.groq.com/openai", "GROQ_MODEL", "llama-3.3-70b-versatile"),
    ):
        api_key = os.getenv(key_env)
        if not api_key:
            continue
        base = os.getenv(base_env, default_base).rstrip("/")
        model = os.getenv(model_env, default_model)
        payload = json.dumps(
            {
                "model": model,
                "temperature": 0,
                "messages": [
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": prompt_user},
                ],
            }
        ).encode("utf-8")
        req = urllib.request.Request(
            f"{base}/v1/chat/completions",
            data=payload,
            headers={
                "content-type": "application/json",
                "authorization": f"Bearer {api_key}",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout_s) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            text_out = (data.get("choices", [{}])[0].get("message", {}).get("content") or "").strip()
            if text_out:
                return text_out
        except Exception:
            pass

    gemini_key = os.getenv("GEMINI_API_KEY")
    if gemini_key:
        model = os.getenv("GEMINI_MODEL", "gemini-2.0-flash")
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={gemini_key}"
        payload = json.dumps(
            {
                "contents": [{"parts": [{"text": f"{system_prompt}\n\n{prompt_user}"}]}],
                "generationConfig": {"temperature": 0},
            }
        ).encode("utf-8")
        req = urllib.request.Request(url, data=payload, headers={"content-type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=timeout_s) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            parts = data.get("candidates", [{}])[0].get("content", {}).get("parts", [])
            text_out = " ".join(p.get("text", "") for p in parts).strip()
            if text_out:
                return text_out
        except Exception:
            pass

    return None


def _try_llm_translate(text: str, source_lang: str) -> str | None:
    """Optional LLM translation when ANTHROPIC_API_KEY, OPENAI_API_KEY, GROQ_API_KEY, or GEMINI_API_KEY is set."""
    prompt_user = f"Source language hint: {source_lang}\n\n{text}"
    return _call_configured_llm(_LLM_TRANSLATE_SYSTEM, prompt_user, timeout_s=_TRANSLATOR_TIMEOUT_LLM)


def _try_llm_verify_translation(source_text: str, draft_en: str, source_lang: str) -> str | None:
    """Check 2 LLM verifier comparing source_text and draft_en with a strict 4s timeout."""
    prompt_user = (
        f"Source language hint: {source_lang}\n"
        f"ORIGINAL_INPUT:\n{source_text}\n\n"
        f"DRAFT_ENGLISH:\n{draft_en}"
    )
    return _call_configured_llm(_LLM_VERIFY_SYSTEM, prompt_user, timeout_s=_TRANSLATOR_TIMEOUT_LLM_VERIFY)


_MYMEMORY_LOCALES: dict[str, str] = {
    "hi": "hi-IN",
    "hinglish": "hi-IN",
    "mr": "mr-IN",
    "ta": "ta-IN",
    "gu": "gu-IN",
    "es": "es-ES",
    "fr": "fr-FR",
    "zh": "zh-CN",
    "zh-cn": "zh-CN",
}

_SCRIPT_DEFAULT_LOCALES: dict[str, str] = {
    "devanagari": "hi-IN",
    "chinese": "zh-CN",
    "gujarati": "gu-IN",
    "tamil": "ta-IN",
    "roman_hinglish": "hi-IN",
    "roman_marathi": "mr-IN",
    "roman_tamil": "ta-IN",
    "roman_gujarati": "gu-IN",
    "spanish": "es-ES",
    "french": "fr-FR",
}

_DEVANAGARI_WORD_GLOSSARY: list[tuple[str, str]] = [
    ("हमें", "we"), ("हम", "we"), ("अपने", "our"), ("अपनी", "our"), ("अपना", "our"),
    ("मुझे", "I"), ("मैं", "I"), ("मला", "I"), ("आम्हाला", "we"), ("मी", "I"),
    ("आमच्या", "our"), ("माझ्या", "my"), ("के लिए", "for"), ("साठी", "for"), ("रेस्टोरेंट", "restaurant"),
    ("कोचिंग क्लाससाठी", "for coaching class"), ("कोचिंग क्लास", "coaching class"),
    ("कोचिंग", "coaching"), ("क्लाससाठी", "for class"), ("क्लास", "class"),
    ("लँडिंग पेज", "landing page"), ("कोर्सचे तपशील", "course details"),
    ("कोर्सची माहिती", "course details"), ("कोर्स", "course"), ("तपशील", "details"), ("माहिती", "details"),
    ("फायनल लॉन्च", "final launch"), ("पुढच्या महिन्यात", "next month"), ("पुढच्या आठवड्यात", "next week"),
    ("डिलिव्हरी", "delivery"), ("करूया", "let's do"), ("करू", "will do"), ("सुरू", "start"), ("पूर्ण", "complete"),
    ("एक", "a"), ("सिंपल", "simple"), ("मेन्यू", "menu"), ("और", "and"), ("आणि", "and"),
    ("टेबल बुकिंग पेज", "table booking page"), ("टेबल", "table"), ("बुकिंग", "booking"),
    ("पेज", "page"), ("चाहिए", "need"), ("पाहिजे", "need"), ("हवे आहे", "need"),
    ("बनवायचे आहे", "want built"), ("बनवायचा आहे", "want built"), ("बनवायची आहे", "want built"),
    ("देईन", "will provide"), ("पाठवीन", "will send"), ("पाठवेन", "will send"),
    ("फोटो", "photos"), ("देंगे", "will provide"), ("देऊ", "will provide"),
    ("लेकिन", "but"), ("पण", "but"), ("अभी", "right now"), ("कोई", "any"), ("पेमेंट", "payment"),
    ("एडवांस", "advance"), ("नहीं करेंगे", "will not make"), ("नहीं", "not"), ("नाही", "not"),
    ("जब तक", "until"), ("डेमो", "demo"), ("न दिखे", "is shown"), ("दिखे", "is shown"),
    ("वेबसाइट", "website"), ("ऐप", "app"), ("बजट", "budget"), ("कल", "tomorrow"), ("उद्या", "tomorrow"),
    ("शाम", "evening"), ("सुबह", "morning"), ("डिजाइन", "design"), ("कॉपी", "copy"),
]

_SPANISH_OFFLINE_REPLACEMENTS: list[tuple[str, str]] = [
    (r"\bcu[aá](?:nto|nd[oa])\s+cobrar[ií]a[s]?\b", "How much would you charge"),
    (r"\buna\s+landing\s+page\s+sencilla\b", "a simple landing page"),
    (r"\buna\s+p[aá]gina\s+web\s+sencilla\b", "a simple website"),
    (r"\bmarca\s+de\s+caf[eé]\b", "coffee brand"),
    (r"\byo\s+env[ií]o\b", "I will send"),
    (r"\byo\s+proporciono\b", "I will provide"),
    (r"\bel\s+logo\s+y\s+las\s+fotos\b", "the logo and the photos"),
    (r"\blas\s+fotos\b", "the photos"),
    (r"\bel\s+logo\b", "the logo"),
    (r"\bpero\s+no\s+quiero\b", "but I don't want"),
    (r"\bno\s+quiero\b", "I don't want"),
    (r"\banimaci(?:ones\s+pesadas|[oó]n\s+espesadas)\b", "heavy animations"),
    (r"\b(?:ni|mi)\s+(?:login|logo\s+en)\s+de\s+usuarios\b", "or user logins"),
    (r"\blogin\s+de\s+usuarios\b", "user logins"),
    (r"\bsencill[oa]\b", "simple"),
    (r"\bnecesito\b", "I need"),
    (r"\bnecesitamos\b", "we need"),
    (r"\bquiero\b", "I want"),
    (r"\bqueremos\b", "we want"),
    (r"\bpara\s+mi\b", "for my"),
    (r"\bpara\b", "for"),
    (r"\bpágina\s+web\b", "website"),
    (r"\bsitio\s+web\b", "website"),
    (r"\buna\b", "a"),
    (r"\bun\b", "a"),
    (r"\bcon\b", "with"),
    (r"\bdiseño\b", "design"),
    (r"\bpresupuesto\b", "budget"),
    (r"\brestaurante\b", "restaurant"),
    (r"\breservas\s+de\s+mesa\b", "table bookings"),
    (r"\bmenú\b", "menu"),
    (r"\bmañana\b", "tomorrow"),
    (r"\bviernes\b", "Friday"),
    (r"\blunes\b", "Monday"),
    (r"\bpor\s+favor\b", "please"),
    (r"\bpero\b", "but"),
    (r"\by\b", "and"),
]

_FRENCH_OFFLINE_REPLACEMENTS: list[tuple[str, str]] = [
    (r"\bj['’]ai\s+besoin\s+d['’](?:un|une)\b", "I need a"),
    (r"\bj['’]ai\s+besoin\s+de\b", "I need"),
    (r"\bje\s+veux\b", "I want"),
    (r"\bje\s+voudrais\b", "I would like"),
    (r"\bsite\s+vitrine\s+moderne\b", "modern showcase website"),
    (r"\bsite\s+vitrine\b", "showcase website"),
    (r"\bsite\s+web\b", "website"),
    (r"\bpage\s+d['’]accueil\b", "landing page"),
    (r"\bpour\s+mon\b", "for my"),
    (r"\bpour\s+ma\b", "for my"),
    (r"\bpour\s+notre\b", "for our"),
    (r"\bmarque\s+de\s+caf[eé]\b", "coffee brand"),
    (r"\brestaurant\b", "restaurant"),
    (r"\bje\s+(?:vais\s+)?fournir(?:ai)?\b", "I will provide"),
    (r"\bj['’]enverrai\b", "I will send"),
    (r"\ble\s+logo\s+et\s+les\s+photos\b", "the logo and the photos"),
    (r"\bles\s+photos\b", "the photos"),
    (r"\ble\s+logo\b", "the logo"),
    (r"\bmais\s+je\s+ne\s+veux\s+pas\s+(?:d['’])?\b", "but I don't want "),
    (r"\banimations?\s+lourdes?\b", "heavy animations"),
    (r"\bni\s+(?:de\s+)?connexion\s+utilisateur\b", "or user logins"),
    (r"\bquel\s+est\s+votre\s+tarif\b", "What is your rate"),
    (r"\bcombien\s+factureriez[- ]vous\b", "How much would you charge"),
    (r"\bmerci\b", "thank you"),
    (r"\bavec\b", "with"),
    (r"\bune\b", "a"),
    (r"\bun\b", "a"),
    (r"\bet\b", "and"),
]

_CHINESE_OFFLINE_PHRASES: list[tuple[str, str]] = [
    ("我需要一个", "I need a "),
    ("我想要一个", "I want a "),
    ("简单的", "simple "),
    ("简单", "simple "),
    ("现代的", "modern "),
    ("现代", "modern "),
    ("咖啡品牌", "coffee brand "),
    ("展示网站", "showcase website"),
    ("着陆页", "landing page"),
    ("网站", "website"),
    ("我会提供", "I will provide "),
    ("我将提供", "I will provide "),
    ("标志和照片", "the logo and photos"),
    ("和照片", "and photos"),
    ("标志", "the logo"),
    ("照片", "photos"),
    ("但我不想要", "but I don't want "),
    ("我不想要", "I don't want "),
    ("我不需要", "I don't need "),
    ("复杂的动画", "complex animations "),
    ("沉重的动画", "heavy animations "),
    ("动画", "animations "),
    ("或用户登录", "or user logins"),
    ("用户登录", "user logins"),
    ("你收费多少", "How much do you charge"),
    ("多少钱", "How much does it cost"),
    ("预算", "budget "),
]


# Remote answers for the same text are cached: one audio clip asks Google/MyMemory the same sentence up to three times
# (primary, Check 2 and the cross-check re-run), which cost ~2.5 s per Hinglish clip. Failures are not cached.
_REMOTE_CACHE: dict[tuple, str] = {}
_REMOTE_CACHE_MAX = 256


def _cached_remote(key: tuple, fn: Callable[[], str | None]) -> str | None:
    if key in _REMOTE_CACHE:
        return _REMOTE_CACHE[key]
    out = fn()
    if out:
        if len(_REMOTE_CACHE) >= _REMOTE_CACHE_MAX:
            _REMOTE_CACHE.pop(next(iter(_REMOTE_CACHE)))
        _REMOTE_CACHE[key] = out
    return out


def _try_mymemory_translate(text: str, source_code: str, detected_script: str | None) -> str | None:
    return _cached_remote(("mymemory", text, source_code, detected_script), lambda: _try_mymemory_translate_uncached(text, source_code, detected_script))


def _try_mymemory_translate_uncached(text: str, source_code: str, detected_script: str | None) -> str | None:
    """Free secondary translator (deep_translator.MyMemoryTranslator) when GoogleTranslator is rate-limited."""
    if MyMemoryTranslator is None:
        return None
    src_locale = _MYMEMORY_LOCALES.get(source_code) or _SCRIPT_DEFAULT_LOCALES.get(detected_script or "")
    if not src_locale:
        return None
    # Translate sentence-by-sentence to stay safely within MyMemory's 500-char limit
    sentences = re.split(r"(?<=[.!?\n।])\s+", text.strip())
    chunks: list[str] = []
    cur = ""
    for sent in sentences:
        if cur and len(cur) + len(sent) + 1 > 400:
            chunks.append(cur)
            cur = sent
        else:
            cur = f"{cur} {sent}".strip() if cur else sent
    if cur:
        chunks.append(cur)

    translator = MyMemoryTranslator(source=src_locale, target="en-US")

    def _run() -> str:
        out_parts: list[str] = []
        for ch in chunks:
            res = translator.translate(ch)
            if not res or not isinstance(res, str):
                return ""
            out_parts.append(res.strip())
        return " ".join(out_parts).strip()

    try:
        return _run() or None
    except Exception:
        return None


def _try_google_gtx_translate(text: str, source_code: str) -> str | None:
    """Fast HTTP fallback when deep_translator's Google scrape hits HTTP 429 rate limits."""
    return _cached_remote(("gtx", text, source_code), lambda: _try_google_gtx_translate_uncached(text, source_code))


def _try_google_gtx_translate_uncached(text: str, source_code: str) -> str | None:
    sl = source_code if source_code and source_code != "auto" else "auto"
    url = (
        "https://translate.googleapis.com/translate_a/single?client=gtx"
        f"&sl={urllib.parse.quote(sl)}&tl=en&dt=t&q={urllib.parse.quote(text)}"
    )
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})

    try:
        with urllib.request.urlopen(req, timeout=_TRANSLATOR_TIMEOUT_GOOGLE) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        if isinstance(data, list) and data and isinstance(data[0], list):
            out = "".join(str(seg[0]) for seg in data[0] if isinstance(seg, list) and seg and seg[0]).strip()
        else:
            out = ""
        return out or None
    except Exception:
        return None


def _offline_devanagari_fallback(text: str) -> str:
    """Offline fallback for Devanagari text if remote translators fail/rate-limit (never emits mixed-case ITRANS)."""
    out = text.replace("।", ".")
    for src, eng in _DEVANAGARI_WORD_GLOSSARY:
        out = out.replace(src, f" {eng} ")
    # Fix Devanagari SOV clauses (Hindi & Marathi)
    out = re.sub(r"\bwe\s+our\s+([a-z0-9 ,-]+?)\s+for\s+(?:a\s+)?(.+?)\s+need\b", r"We need \2 for our \1", out, flags=re.IGNORECASE)
    out = re.sub(r"\b(?:I|our)\s+(?:for\s+)?([^.,;!?]+?)\s+(?:a|an)\s+([^.,;!?]+?)\s+want built\b", r"We want a \2 built for \1", out, flags=re.IGNORECASE)
    out = re.sub(r"\b([^.,;!?]+?)\s+I\s+will\s+(provide|send)\b", r"I will \2 \1", out, flags=re.IGNORECASE)
    out = re.sub(r"\bbut\s+([^.,;!?]+?)\s+will do\b", r"but we will do \1", out, flags=re.IGNORECASE)
    out = re.sub(r"\bphotos\s+we\s+will\s+provide\b", "We will provide photos", out, flags=re.IGNORECASE)
    out = re.sub(r"\bany\s+payment\s+advance\s+will not make\b", "will not make any advance payment", out, flags=re.IGNORECASE)
    return _polish_english_grammar(out)


def _offline_spanish_fallback(text: str) -> str:
    out = text.replace("¿", "").replace("¡", "")
    for pat, eng in _SPANISH_OFFLINE_REPLACEMENTS:
        out = re.sub(pat, eng, out, flags=re.IGNORECASE)
    return _polish_english_grammar(out)


def _offline_french_fallback(text: str) -> str:
    out = text
    for pat, eng in _FRENCH_OFFLINE_REPLACEMENTS:
        out = re.sub(pat, eng, out, flags=re.IGNORECASE)
    return _polish_english_grammar(out)


def _offline_chinese_fallback(text: str) -> str:
    out = (
        text.replace("。", ". ")
        .replace("，", ", ")
        .replace("？", "? ")
        .replace("！", "! ")
        .replace("、", ", ")
    )
    out = re.sub(r"为(?:我的)?([^.,!?]+?)设计的\s*([^.,!?]+)", r"\2 for my \1", out)
    for src, eng in _CHINESE_OFFLINE_PHRASES:
        out = out.replace(src, eng)
    return _polish_english_grammar(out)


_ROMAN_MARATHI_TO_DEVANAGARI: dict[str, str] = {
    "mala": "मला",
    "majhya": "माझ्या",
    "maazhya": "माझ्या",
    "mazya": "माझ्या",
    "amchya": "आमच्या",
    "aamchya": "आमच्या",
    "amcha": "आमचा",
    "aamcha": "आमचा",
    "amhala": "आम्हाला",
    "tumhala": "तुम्हाला",
    "tumchya": "तुमच्या",
    "mi": "मी",
    "aamhi": "आम्ही",
    "amhi": "आम्ही",
    "tumhi": "तुम्ही",
    "sathi": "साठी",
    "ek": "एक",
    "banvaychi": "बनवायची",
    "banvaycha": "बनवायचा",
    "banvayche": "बनवायचे",
    "karaychi": "करायची",
    "karaycha": "करायचा",
    "karayche": "करायचे",
    "karu": "करू",
    "karun": "करून",
    "aahe": "आहे",
    "ahe": "आहे",
    "aahet": "आहेत",
    "ahet": "आहेत",
    "pahije": "पाहिजे",
    "pahijet": "पाहिजेत",
    "hava": "हवा",
    "havi": "हवी",
    "chi": "ची",
    "cha": "चा",
    "che": "चे",
    "mahiti": "माहिती",
    "tapshil": "तपशील",
    "nantar": "नंतर",
    "pathven": "पाठवेन",
    "pathvin": "पाठवीन",
    "dein": "देईन",
    "denar": "देणार",
    "gheu": "घेऊ",
    "shakal": "शकाल",
    "ka": "का",
    "pan": "पण",
    "ani": "आणि",
    "donhi": "दोन्ही",
    "var": "वर",
    "zali": "झाली",
    "jhali": "झाली",
    "astil": "असतील",
    "asel": "असेल",
    "pudhchya": "पुढच्या",
    "mahinyat": "महिन्यात",
    "udya": "उद्या",
    "sakali": "सकाळी",
    "sandhyakali": "संध्याकाळी",
    "kalva": "कळवा",
    "dya": "द्या",
    "ha": "हा",
    "magchya": "मागच्या",
    "hote": "होते",
    "ajun": "अजून",
    "nahi": "नाही",
    "kiti": "किती",
}

_ROMAN_REGIONAL_WORD_MAPS: dict[str, dict[str, str]] = {
    "roman_tamil": {
        "enakku": "எனக்கு", "ennaku": "எனக்கு", "oru": "ஒரு", "chinna": "சின்ன",
        "venum": "வேண்டும்", "vendum": "வேண்டும்", "irukkanum": "இருக்கணும்",
        "irukanum": "இருக்கணும்", "irukku": "இருக்கு", "sollunga": "சொல்லுங்க",
        "pannanum": "பண்ணணும்", "eppo": "எப்போ", "evlo": "எவ்வளவு",
        "romba": "ரொம்ப", "kammi": "கம்மி", "illai": "இல்லை", "illa": "இல்லை",
        "vendam": "வேண்டாம்", "aana": "ஆனால்", "aanaal": "ஆனால்", "podhum": "போதும்",
        "inaiyathalam": "இணையதளம்",
    },
    "roman_gujarati": {
        "mare": "મારે", "amare": "અમારે", "ek": "એક", "nani": "નાની",
        "nanu": "નાનું", "joiye": "જોઈએ", "banavvi": "બનાવવી", "banavvu": "બનાવવું",
        "ketla": "કેટલા", "aapso": "આપશો", "ochhu": "ઓછું", "chhe": "છે",
        "che": "છે", "nathi": "નથી", "pan": "પણ", "hovi": "હોવી",
        "hovu": "હોવું", "vadhare": "વધારે", "saru": "સારું",
    },
}


def _roman_marathi_to_devanagari(text: str) -> str:
    """Convert common Romanized Marathi grammar tokens to Devanagari while keeping English loanwords intact."""
    protected, pii_map = _protect_pii_tokens(text)

    def _repl(m: re.Match[str]) -> str:
        w = m.group(0)
        low = w.lower()
        if low in _ENGLISH_PRESERVE or low in _DOMAIN_LOANWORDS:
            return w
        return _ROMAN_MARATHI_TO_DEVANAGARI.get(low, w)

    converted = re.sub(r"\b[a-zA-Z]+\b", _repl, protected)
    return _restore_pii_tokens(converted, pii_map)


def _make_roman_regional_prep(script_key: str) -> Callable[[str], str]:
    word_map = _ROMAN_REGIONAL_WORD_MAPS.get(script_key, {})

    def _prep(text: str) -> str:
        protected, pii_map = _protect_pii_tokens(text)

        def _repl(m: re.Match[str]) -> str:
            w = m.group(0)
            low = w.lower()
            if low in _ENGLISH_PRESERVE or low in _DOMAIN_LOANWORDS:
                return w
            return word_map.get(low, w)

        converted = re.sub(r"\b[a-zA-Z]+\b", _repl, protected)
        return _restore_pii_tokens(converted, pii_map)

    return _prep


def _offline_roman_regional_to_english(text: str) -> str:
    """Offline fallback for Romanized Tamil/Gujarati requests."""
    out = text
    for pat, eng in (
        (r"\b(?:enakku|ennaku|mare|amare)\s+(?:oru|ek)\s+", "I need a "),
        (r"\b(?:enakku|ennaku|mare|amare)\b", "I need"),
        (r"\b(?:chinna|nani|nanu)\b", "small"),
        (r"\b(I need\s+[^.,;!?]+?)\s+(?:venum|vendum|joiye)(?:\s+(?:chhe|che))?\b", r"\1"),
        (r"\b(?:vendam|illai|illa)\b", "is not needed"),
        (r"\bhovi\s+joiye\b", "should be"),
        (r"\b(?:aana|aanaal|pan)\b", "but"),
        (r"\b(?:venum|vendum|joiye)\b", "is needed"),
        (r"\birukkanum\b", "are needed"),
        (r"\b(?:romba|bahu)\s+(?:kammi|ochhu)\b", "is very low"),
        (r"\b(?:kammi|ochhu)\b", "is low"),
        (r"\b(?:chhe|che)\b", ""),
        (r"\boru\b", "a"),
        (r"\binaiyathalam\b", "website"),
    ):
        out = re.sub(pat, eng, out, flags=re.IGNORECASE)
    return _polish_english_grammar(out)


def _offline_roman_marathi_to_english(text: str) -> str:
    out = _normalize_phonetic_audio_indic(text)
    out = re.sub(r"\bani\b", "and", out, flags=re.IGNORECASE)
    out = re.sub(r"\bpan\b", "but", out, flags=re.IGNORECASE)
    out = re.sub(r"\b(?:majhya|maazhya|mazya)\s+", "my ", out, flags=re.IGNORECASE)
    out = re.sub(r"\b(?:aamchya|amchya)\s+", "our ", out, flags=re.IGNORECASE)
    out = re.sub(r"\btumchya\s+", "your ", out, flags=re.IGNORECASE)
    for pat, eng in (
        (r"\bmala\s+([^.,;!?]+?)\s+sathi\s+(?:ek\s+)?([^.,;!?]+?)\s+(?:banvaych[aei]|karaych[aei])\s+(?:ahe|aahe)\b", r"I want to build a \2 for \1"),
        (r"\bmala\s+(?:ek\s+)?([^.,;!?]+?)\s+(?:banvaych[aei]|karaych[aei])\s+(?:ahe|aahe)\b", r"I want to get a \1 built"),
        (r"\bamhala\s+([^.,;!?]+?)\s+sathi\s+(?:ek\s+)?([^.,;!?]+?)\s+(?:pahije|havi|hava)\b", r"We need a \2 for \1"),
        (r"\bamhala\s+(?:ek\s+)?([^.,;!?]+?)\s+(?:pahije|havi|hava)\b", r"We need a \1"),
        (r"\bmala\s+(?:ek\s+)?([^.,;!?]+?)\s+(?:pahije|havi|hava)\b", r"I need a \1"),
        (r"\btumhi\s+(?:ha|haa)\s+([^.,;!?]+?)\s+gheu\s+shakal\s+ka\s*\??", r"Would you be able to take on this \1?"),
        (r"\btumhi\s+([^.,;!?]+?)\s+gheu\s+shakal\s+ka\s*\??", r"Would you be able to take on \1?"),
        (r"\b([a-z0-9 ,&-]+?)\s+donhi\s+var\s+(?:properly\s+)?work\s+(?:zali|jhali|vhavi)\s+pahije\b", r"should work properly on both \1"),
        (r"\bdonhi\s+var\b", "on both"),
        (r"\bwork\s+(?:zali|jhali)\s+pahije\b", "should work"),
        (r"\b([a-z0-9 -]+?)\s+(?:chi|cha|che)\s+(details|mahiti|tapshil)\s+(?:mi|me)\s+nantar\s+pathv[ie]n\b", lambda m: f"I will send the {m.group(1).lower()} details later"),
        (r"\b([a-z0-9 -]+?)\s+(?:chi|cha|che)\s+(details|mahiti|tapshil)\b", lambda m: f"the {m.group(1).lower()} details"),
        (r"\b(?:mi|me)\s+nantar\s+(?:pathv[ie]n|dein)\b", "I will send it later"),
        (r"\bpudhchya\s+mahinyat\s+(?:karaych[aei]\s+(?:ahe|aahe)|karu)\b", "we should do next month"),
        (r"\bkaraych[aei]\s+(?:ahe|aahe)\b", "needs to be done"),
        (r"\bpudhchya\s+mahinyat\b", "next month"),
        (r"\b([^.,;!?]+?)\s+pahije\b", r"\1 is needed"),
        (r"\b([^.,;!?]+?)\s+(?:astil|asel)\b", r"There will be \1"),
        (r"\b([^.,;!?]+?)\s+(?:mi|me)\s+(?:dein|denar)\b", r"I will provide \1"),
        (r"\b([^.,;!?]+?)\s+(?:mi|me)\s+pathven\b", r"I will send \1"),
        (r"\b([^.,;!?]+?)\s+kalva\b", r"Please let me know the \1"),
        (r"\b([^.,;!?]+?)\s+dya\b", r"Please provide \1"),
        (r"\bmahiti\b|\btapshil\b", "details"),
        (r"\budya\s+sandhyakali\b", "tomorrow evening"),
        (r"\budya\s+sakali\b", "tomorrow morning"),
        (r"\budya\b", "tomorrow"),
        (r"\b(?:ahe|aahe|ahet|aahet)\b", ""),
    ):
        out = re.sub(pat, eng, out, flags=re.IGNORECASE)
    return _polish_english_grammar(out)


def _needs_further_translation(text: str) -> bool:
    if detect_script(text, allow_extended_latin=True) or _has_roman_hinglish_cue(text) or ROMAN_MARATHI_RE.search(text):
        return True
    return any(pat.search(text) for _s, _c, pat in _ROMAN_REGIONAL_DETECTORS)


def _already_clean_english(text: str) -> bool:
    """True when text has zero non-English script/Roman markers and looks like standard ASCII English."""
    if detect_script(text) is not None:
        return False
    if re.search(r"[^\x00-\x7F]", text):
        # Allow standard typographic quotes/dashes/rupee/euro symbols in ASCII English
        non_ascii_letters = re.findall(r"[^\x00-\x7F\u2013\u2014\u2018\u2019\u201c\u201d\u2026\u20b9\u20ac\u00a3]", text)
        if non_ascii_letters:
            return False
    words = re.findall(r"[a-zA-Z]+", text)
    anchors = _ENGLISH_ANCHOR_RE.findall(text)
    if not anchors:
        return False
    return len(anchors) >= 2 or (len(words) <= 4 and (len(anchors) / max(len(words), 1)) >= 0.45)


@dataclass(frozen=True)
class LanguageRule:
    """Declarative per-language dispatch rule unifying script prep, remote locale, and offline fallback."""

    script_tag: str
    translator_source: str
    mymemory_locale: str
    prepare_fn: Callable[[str], str] | None = None
    offline_fn: Callable[[str], str] | None = None


_MR_DEVANAGARI_HINT_RE = re.compile(
    r"(?:आहे|आहोत|साठी|पण|आमच्या|माझ्या|मी|आम्ही|बनवायच[ेाी]|पाठव[ीे]न|पुढच्या|महिन्यात|करू|पाहिजे|ळ)"
)

_ROMAN_TO_SCRIPT_BRIDGES: dict[str, Callable[[str], str]] = {
    "roman_marathi": _roman_marathi_to_devanagari,
    "roman_tamil": _make_roman_regional_prep("roman_tamil"),
    "roman_gujarati": _make_roman_regional_prep("roman_gujarati"),
}

LANGUAGE_RULES: dict[str, LanguageRule] = {
    "roman_hinglish": LanguageRule("roman_hinglish", "hi", "hi-IN", _roman_hinglish_to_devanagari, _offline_hinglish_to_english),
    "roman_marathi": LanguageRule("roman_marathi", "mr", "mr-IN", None, _offline_roman_marathi_to_english),
    "roman_tamil": LanguageRule("roman_tamil", "ta", "ta-IN", None, _offline_roman_regional_to_english),
    "roman_gujarati": LanguageRule("roman_gujarati", "gu", "gu-IN", None, _offline_roman_regional_to_english),
    "devanagari": LanguageRule("devanagari", "hi", "hi-IN", None, _offline_devanagari_fallback),
    "tamil": LanguageRule("tamil", "ta", "ta-IN", None, None),
    "gujarati": LanguageRule("gujarati", "gu", "gu-IN", None, None),
    "spanish": LanguageRule("spanish", "es", "es-ES", None, _offline_spanish_fallback),
    "french": LanguageRule("french", "fr", "fr-FR", None, _offline_french_fallback),
    "chinese": LanguageRule("chinese", "zh-CN", "zh-CN", None, _offline_chinese_fallback),
}


def detect_language_rule(text: str, spec: LanguageSpec, detected_script: str | None) -> tuple[LanguageRule | None, str, str]:
    """Resolve the active LanguageRule, prepared text, and translator source for uniform dispatch."""
    rule = LANGUAGE_RULES.get(detected_script or "")
    prepared = rule.prepare_fn(text) if (rule and rule.prepare_fn) else text
    translator_source = spec.translator_source
    if translator_source == "auto" and rule:
        if detected_script == "devanagari" and _MR_DEVANAGARI_HINT_RE.search(text):
            translator_source = "mr"
        else:
            translator_source = rule.translator_source
    return rule, prepared, translator_source


def _normalize_phonetic_audio_spanish(text: str) -> str:
    """Repair common Whisper-base Spanish phonetic slips in audio transcripts before translation."""
    out = text
    for pat, repl in (
        (r"\bmarca\s+de\s+tap[eé]\b", "marca de café"),
        (r"\banimaci[oó]n\s+espesadas\b", "animaciones pesadas"),
        (r"\bmi\s+log(?:in|o)\s+(?:en\s+)?de\s+usuarios\b", "ni login de usuarios"),
        (r"\bcu[aá]nd[oa]\s+cobrar[ií]a[s]?\b", "cuánto cobrarías"),
    ):
        out = re.sub(pat, repl, out, flags=re.IGNORECASE)
    return out


def reconcile_hindi_audio_translation(english_text: str, raw_native_transcript: str) -> str:
    """Reconcile Pass-2 Whisper-translate English against Pass-1 Hindi/Urdu acoustic tokens.

    Resolves specific homophone/negation drops in WHISPER_MODEL=base only when corroborated by Pass-1 cues:
    - 'लोगो'/'لوگوں' + design context when 'logo' collapsed into 'new business' or 'people'.
    - Tight budget paired with contradictory positive expense consequence ('मत बताइएगा' drop).
    - 'पहली बार'/'پہلی بھار' confused with 'bahar' ('outside').
    """
    out = english_text
    raw = raw_native_transcript or ""

    has_logo_cue = bool(re.search(r"(?:لوگو[ں]?|کلو\s*گو|लोगो[ं]?)", raw))
    has_design_cue = bool(re.search(r"(?:دیزائ|ٹیزائ|ڈیزائ|डिजाय|डिज़ाइ|डिजाइ)", raw)) or bool(
        re.search(r"\bdesign\b", out, re.IGNORECASE)
    )
    if has_logo_cue and has_design_cue:
        out = re.sub(
            r"\b(need|want)\s+(?:a\s+new\s+business(?:\s+for\s+(?:this|my\s+business))?|people\s+for\s+(?:my|our)\s+new\s+business)\b",
            r"\1 a logo for my new business",
            out,
            flags=re.IGNORECASE,
        )

    out = re.sub(
        r"\bIf\s+(?:the\s+budget\s+is\s+(?:a\s+)?(?:little|bit)\s+tight),?\s+then\s+"
        r"(?:there\s+will\s+be\s+a\s+lot\s+of\s+(?:money|trouble)|it\s+will\s+be\s+much\s+more\s+expensive)\b",
        "The budget is a bit tight right now, so don't quote something too expensive",
        out,
        flags=re.IGNORECASE,
    )
    out = re.sub(
        r"\bIf\s+the\s+budget\s+is\s+(?:a\s+)?(?:little|bit)\s+tight,?\s+then\s+"
        r"don't\s+tell\s+me\s+(?:that\s+)?it\s+will\s+be\s+too\s+expensive\b",
        "The budget is a bit tight right now, so don't quote something too expensive",
        out,
        flags=re.IGNORECASE,
    )
    out = re.sub(
        r"\bbudget\s+is\s+(?:a\s+)?little\s+expensive,?\s+so\s+don't\s+tell\s+me\s+it'?s\s+too\s+expensive\b",
        "The budget is a bit tight right now, so don't quote something too expensive",
        out,
        flags=re.IGNORECASE,
    )

    if re.search(r"(?:پہلی\s+بھ?ار|पहली\s+(?:बार|बहर))", raw):
        out = re.sub(
            r"\bIf\s+I\s+don't\s+like\s+something\s+for\s+the\s+first\s+time,?\s+(?:then\s+)?"
            r"I\s+won't\s+be\s+able\s+to\s+(?:change\s+it|make\s+any\s+changes)\b",
            "If something isn't right on the first try, small changes can be made",
            out,
            flags=re.IGNORECASE,
        )
        out = re.sub(
            r"\b(?:anything|something)\s+outside\b",
            "something on the first try",
            out,
            flags=re.IGNORECASE,
        )
        out = re.sub(
            r"\bthen\s+you\s+will\s+(?:get|have)\s+(?:a\s+)?small\s+changes?\b",
            "small changes can be made",
            out,
            flags=re.IGNORECASE,
        )

    if re.search(r"(?:بار\s+بھ?ر|बार[- ]बार)", raw) or "on the first try" in out.lower():
        out = re.sub(
            r"\bI\s+don'?t\s+want\s+a\s+new\s+design\.?\s*I\s+just\s+need\s+to\s+adjust\.?",
            "I don't want repeated new designs; just minor adjustments might be needed.",
            out,
            flags=re.IGNORECASE,
        )
        out = re.sub(
            r"\bI\s+don'?t\s+want\s+a\s+new\s+design(?:\s+again\s+and\s+again)?[,.]?\s+"
            r"I\s+just\s+need\s+to\s+adjust(?:\s+(?:it|a\s+little))?\b",
            "I don't want repeated new designs; I just need minor adjustments.",
            out,
            flags=re.IGNORECASE,
        )

    # Smooth literal Whisper-translate calques for conversational Hinglish audio
    out = re.sub(
        r"\bwhatever\s+([a-z0-9 ]+?\s+posts?)\s+you\s+send,?\s+the\s+overall\s+is\s+good\b",
        r"the \1 you sent are overall good",
        out,
        flags=re.IGNORECASE,
    )
    out = re.sub(
        r"\bJust\s+a\s+little\s+(?:more|too)\s+([a-z-]+)\s+is\s+looking\s+like\b",
        lambda m: f"They just look a bit too {m.group(1).lower()}",
        out,
        flags=re.IGNORECASE,
    )
    out = re.sub(
        r"\b(?:I\s+don'?t\s+want\s+to\s+waste\s+any|you\s+shouldn'?t\s+(?:post|waste)\s+any)\s+([a-z][a-z -]{2,30}?)\s+posting\b",
        lambda m: f"it shouldn't look like a {m.group(1).strip().lower()} is posting",
        out,
        flags=re.IGNORECASE,
    )
    if re.search(r"\bwording\b", raw, re.IGNORECASE):
        out = re.sub(
            r"\bchange\s+the\s+overall\s+vibe\b",
            "change the wording and overall vibe",
            out,
            flags=re.IGNORECASE,
        )

    if _SOURCE_COLOUR_CUE_RE.search(raw) and not _EN_COLOUR_WORD_RE.search(out):
        if _MISHEARD_CLASSINESS_RE.search(out):
            out = re.sub(
                r"\b(?:and\s+)?I\s+really\s+liked\s+the\s+class(?:iness|y|es)(?:\s*,?\s*though)?\b",
                "And keep the colours the same, I really liked them",
                out,
                flags=re.IGNORECASE,
            )
            out = re.sub(
                r"\bkeep\s+(?:the\s+)?class(?:iness|y|es)\s+the\s+same\b",
                "keep the colours the same",
                out,
                flags=re.IGNORECASE,
            )
            if not _EN_COLOUR_WORD_RE.search(out):
                out = _MISHEARD_CLASSINESS_RE.sub("colours", out)
        elif re.search(r"(?:सेम|वही|वैसा|rakh\w*|रख\w*|\bsame\b)", raw, re.IGNORECASE):
            if re.search(r"\bI\s+really\s+liked\s+(?:them|it|that)\b", out, re.IGNORECASE):
                out = re.sub(
                    r"\b(?:and\s+)?(I\s+really\s+liked\s+(?:them|it|that))\b",
                    lambda m: f"And keep the colours the same, {m.group(1)}",
                    out,
                    count=1,
                    flags=re.IGNORECASE,
                )
            else:
                out = f"{out.rstrip('. ')}. Keep the colours the same."

    return _polish_english_grammar(out)


def _strip_invented_currency(translated: str, original: str) -> str:
    """Prevent translators from hallucinating 'Rs' when the source only stated a bare number."""
    if re.search(r"(?:\brs\.?\b|\brupees?\b|\binr\b|₹|\$|€|£)", original, re.IGNORECASE):
        return translated
    return re.sub(r"\bRs\.?\s+(?=\d)", "", translated)


_SOURCE_NEGATION_RE = re.compile(
    r"(?:\b(?:no|not|never|without|don'?t|doesn'?t|didn'?t|won'?t|can'?t|cannot|"
    r"mat|nahi|nahin|nhi|bina|ni|pas|sans|jamais|"
    r"illai|illa|vendam|nathi|nai)\b|"
    r"(?:^|[\s,;.!?])(?:नहीं|नाही|नहीत|मत|नको|बिन|बगैर|न)(?=[\s,;.!?]|$)|"
    r"(?:இல்லை|வேண்டாம்|નથી|不|沒|没有|別))",
    re.IGNORECASE,
)
_EN_NEGATION_RE = re.compile(
    r"\b(?:no|not|n't|never|none|nothing|neither|nor|without|avoid|don't|doesn't|didn't|won't|can't|cannot|shouldn't|wouldn't|couldn't)\b",
    re.IGNORECASE,
)
_CALQUE_TRIGGER_RE = re.compile(
    r"(?:\bis\s+looking\s+like\b|\bshould\s+be\s+needed\b|\bturn\s+over\s+one\s+board\b|"
    r"\bwebsite\s*,?\s*mobile\s+or\s+laptop\b|\bin\s+both\s+of\s+them\b|"
    r"\bdon'?t\s+tell\s+me\s+about\s+the\s+price\b|\bhave\s+just\s+received\s+a\s+budget\b|"
    r"\bno\s+video\b|\bcan\s+i\s+finish\b|\boverall\s+is\s+good\b|\bdesign\s+clean\s+should\s+be\b|"
    r"\bthere\s+should\s+be\s+online\s+payment\b|\bkripp?ya\b|"
    r"\bbison'?s?\s+legs?\b|\bmistakes\s+will\s+get\s+worse\b|\bcolour\s+of\s+the\s+mark\b|"
    r"\bin\s+the\s+same\s+month\b|\bphoto\s+is\s+not\s+finished\s+yet\b|"
    r"\bi\s+really\s+liked\s+the\s+classiness\b|"
    r"\bplease\s+tell\s+me\s+something\s+very\s+expensive\b|\bcomplete\s+your\s+prize\s+trade\b)",
    re.IGNORECASE,
)
_SOURCE_COLOUR_CUE_RE = re.compile(
    r"(?:रंग(?:ों|त)?|कलर(?:्स|स)?|\bcolou?rs?\b|\bsame\s+(?:rakh\w*|rakhiye)\b)",
    re.IGNORECASE,
)
_EN_COLOUR_WORD_RE = re.compile(r"\bcolou?rs?\b", re.IGNORECASE)
_EN_KEEP_COLOURS_SAME_RE = re.compile(r"\bkeep\s+(?:the\s+)?colou?rs?\s+the\s+same\b", re.IGNORECASE)
_MISHEARD_CLASSINESS_RE = re.compile(r"\bclass(?:iness|y|es)\b", re.IGNORECASE)
_DOMAIN_PARITY_PAIRS: tuple[tuple[re.Pattern[str], re.Pattern[str]], ...] = (
    (re.compile(r"(?:लोगो[ं]?|\blogo\b)", re.IGNORECASE), re.compile(r"\blogo\b", re.IGNORECASE)),
    (re.compile(r"(?:वेबसाइट|\bwebsite\b)", re.IGNORECASE), re.compile(r"\bwebsite\b", re.IGNORECASE)),
    (re.compile(r"(?:वीडियो|வீடியோ|\bvideo\b)", re.IGNORECASE), re.compile(r"\bvideo\b", re.IGNORECASE)),
    (re.compile(r"(?:पोस्टर|पोस्टर्स?|\bposter\b)", re.IGNORECASE), re.compile(r"\bposters?\b", re.IGNORECASE)),
    (re.compile(r"(?:लँडिंग\s*पेज|लै?ंडिंग\s*पेज|\blanding\s+page\b)", re.IGNORECASE), re.compile(r"\blanding\s+page\b", re.IGNORECASE)),
    (re.compile(r"(?:रंग(?:ों|त)?|कलर(?:्स|स)?|\bcolou?rs?\b)", re.IGNORECASE), _EN_COLOUR_WORD_RE),
)


def _extract_bare_numbers(text: str) -> set[str]:
    stripped = re.sub(r"\[(?:PHONE|EMAIL|PRICE)_\d+\]", " ", text)
    return set(re.findall(r"\d+(?:[.,]\d+)?", stripped))


def _needs_cross_check(source_text: str, draft_en: str, low_confidence: bool = False) -> bool:
    """True when Check 2 should cross-check draft_en for dropped numbers/terms, negation flips, or stiff calques."""
    if low_confidence:
        return True
    src_nums = _extract_bare_numbers(source_text)
    if src_nums:
        draft_nums = _extract_bare_numbers(draft_en)
        if not src_nums.issubset(draft_nums):
            return True
    src_neg = bool(_SOURCE_NEGATION_RE.search(source_text))
    draft_neg = bool(_EN_NEGATION_RE.search(draft_en))
    if src_neg != draft_neg:
        return True
    if _SOURCE_COLOUR_CUE_RE.search(source_text):
        if not _EN_COLOUR_WORD_RE.search(draft_en) or _MISHEARD_CLASSINESS_RE.search(draft_en):
            return True
    for src_pat, en_pat in _DOMAIN_PARITY_PAIRS:
        if src_pat.search(source_text) and not en_pat.search(draft_en):
            return True
    if _CALQUE_TRIGGER_RE.search(draft_en):
        return True
    return False


needs_translation_cross_check = _needs_cross_check


def _score_english_faithfulness(source_text: str, candidate_en: str) -> float:
    """Score translation candidates deterministically without inventing content."""
    clean = candidate_en.strip()
    if not clean:
        return -100.0
    score = 0.0
    if not _needs_further_translation(clean):
        score += 3.0
    elif re.search(r"[\u0900-\u0D7F\u0600-\u06FF\u4e00-\u9fff]", clean):
        score -= 4.0
    else:
        score -= 1.5
    src_nums = _extract_bare_numbers(source_text)
    if src_nums:
        draft_nums = _extract_bare_numbers(clean)
        score += 1.5 * len(src_nums & draft_nums) - 2.0 * len(src_nums - draft_nums)
    src_neg = bool(_SOURCE_NEGATION_RE.search(source_text))
    cand_neg = bool(_EN_NEGATION_RE.search(clean))
    if src_neg == cand_neg:
        score += 2.0
    else:
        score -= 3.5
    if _SOURCE_COLOUR_CUE_RE.search(source_text):
        if _EN_KEEP_COLOURS_SAME_RE.search(clean):
            score += 3.0
        elif _EN_COLOUR_WORD_RE.search(clean):
            score += 2.0
        else:
            score -= 3.5
        if _MISHEARD_CLASSINESS_RE.search(clean):
            score -= 4.0
    for src_pat, en_pat in _DOMAIN_PARITY_PAIRS:
        if src_pat.search(source_text):
            score += 2.5 if en_pat.search(clean) else -3.0
    score -= 2.0 * len(_CALQUE_TRIGGER_RE.findall(clean))
    # Preserve brief domain terms & concise completeness
    src_words = max(1, len(source_text.split()))
    cand_words = len(clean.split())
    if cand_words < max(3, src_words * 0.35):
        score -= 2.5
    score += min(1.5, cand_words * 0.05)
    return score


def _verify_translation_two_check(
    *,
    source_text: str,
    draft_en: str,
    raw_original: str,
    source_lang: str,
    input_mode: Literal["typed", "audio"],
    secondary_translation: str | None = None,
    low_confidence: bool = False,
    protected_prep: str = "",
    prep_map: dict[str, str] | None = None,
    detected_script: str | None = None,
    mymemory_used: bool = False,
    skip_remote_secondary: bool = False,
) -> tuple[str, str]:
    """Run Check 2 verification over Check 1's draft_en, returning (verified_en, verification_method)."""
    clean_draft = _strip_invented_currency(sanitize_text_output(_polish_english_grammar(draft_en)), raw_original)
    p_map = prep_map or {}

    # Track A: LLM Two-Check Verifier when any LLM API key is configured (strict 4s timeout)
    if any(os.getenv(k) for k in ("GROQ_API_KEY", "GEMINI_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY")):
        prot_src, src_pii = _protect_pii_tokens(source_text)
        prot_draft, draft_pii = _protect_pii_tokens(clean_draft)
        llm_verified = _try_llm_verify_translation(prot_src, prot_draft, source_lang)
        if llm_verified:
            merged_map = {**src_pii, **draft_pii}
            restored = _strip_invented_currency(
                sanitize_text_output(_polish_english_grammar(_restore_pii_tokens(llm_verified, merged_map))),
                raw_original,
            )
            if restored and not _needs_further_translation(restored):
                return restored, "llm_two_check"

    # Track B: Offline / free triggered cross-check
    if not _needs_cross_check(source_text, clean_draft, low_confidence=low_confidence) and not secondary_translation:
        return clean_draft, "primary_only"

    candidates: list[str] = [clean_draft]
    checked_alternate = False

    if secondary_translation and secondary_translation.strip():
        sec_base = secondary_translation.strip()
        if input_mode == "audio" and _SOURCE_COLOUR_CUE_RE.search(source_text):
            sec_base = reconcile_hindi_audio_translation(sec_base, source_text)
        sec_clean = _strip_invented_currency(
            sanitize_text_output(_polish_english_grammar(sec_base)),
            raw_original,
        )
        if sec_clean and sec_clean != clean_draft:
            candidates.append(sec_clean)
            checked_alternate = True

    if (
        input_mode == "audio"
        and _SOURCE_COLOUR_CUE_RE.search(source_text)
        and (not _EN_COLOUR_WORD_RE.search(clean_draft) or _MISHEARD_CLASSINESS_RE.search(clean_draft))
    ):
        reconciled_draft = _strip_invented_currency(
            sanitize_text_output(_polish_english_grammar(reconcile_hindi_audio_translation(clean_draft, source_text))),
            raw_original,
        )
        if reconciled_draft and reconciled_draft != clean_draft and reconciled_draft not in candidates:
            candidates.append(reconciled_draft)
            checked_alternate = True

    if (
        len(candidates) == 1
        and not mymemory_used
        and not skip_remote_secondary
        and protected_prep
    ):
        mm_future = _TRANSLATION_HTTP_EXECUTOR.submit(
            _try_mymemory_translate, protected_prep, source_lang, detected_script
        )
        gtx_future = _TRANSLATION_HTTP_EXECUTOR.submit(_try_google_gtx_translate, protected_prep, source_lang)
        done, pending = wait((mm_future, gtx_future), timeout=_TRANSLATOR_TIMEOUT_GOOGLE)
        alt_mm = mm_future.result() if mm_future in done else None
        alt_gtx = gtx_future.result() if gtx_future in done else None
        for future in pending:
            future.cancel()

        for alt in (alt_mm, alt_gtx):
            if alt:
                alt_clean = _strip_invented_currency(
                    sanitize_text_output(_polish_english_grammar(_restore_pii_tokens(alt, p_map))),
                    raw_original,
                )
                if alt_clean and alt_clean != clean_draft:
                    candidates.append(alt_clean)
                    checked_alternate = True

    if not checked_alternate:
        return clean_draft, "primary_only"

    best = max(candidates, key=lambda cand: _score_english_faithfulness(source_text, cand))
    return best, "cross_check"


def dispatch_translation(
    text: str,
    source_lang: str = "auto",
    input_mode: Literal["typed", "audio"] = "audio",
    *,
    secondary_translation: str | None = None,
    low_confidence: bool = False,
) -> dict:
    """Universal translation dispatcher + two-check verifier across all supported languages."""
    spec = resolve_language_spec(source_lang)
    raw_sanitized = sanitize_text_output(text)
    if input_mode == "audio":
        if _has_phonetic_indic_audio_cues(raw_sanitized):
            sanitized_input = _normalize_phonetic_audio_indic(raw_sanitized)
        elif spec.code in ("auto", "es"):
            sanitized_input = _normalize_phonetic_audio_spanish(raw_sanitized)
        else:
            sanitized_input = raw_sanitized
    else:
        sanitized_input = raw_sanitized
    allow_extended = spec.code != "en"
    detected_script = detect_script(sanitized_input, allow_extended_latin=allow_extended)

    if detected_script in UNSUPPORTED_SCRIPTS and spec.code in ("auto", "en", "hinglish") and input_mode == "typed":
        # Bengali, Telugu and Urdu are not supported languages; leave such text untouched rather than guess.
        return {
            "original_text": text,
            "translated_text": text.strip(),
            "translation_applied": False,
            "detected_script": detected_script,
            "source_language": spec.code,
            "verification_method": "unsupported_language",
        }

    if input_mode == "typed" and spec.code in ("auto", "en") and detected_script is None:
        # Typed English is analysed exactly as written (no dedup, no trailing-clause trimming, no MT).
        return {
            "original_text": text,
            "translated_text": text.strip(),
            "translation_applied": False,
            "detected_script": None,
            "source_language": spec.code,
            "verification_method": "primary_only",
        }

    if not sanitized_input:
        return {
            "original_text": text,
            "translated_text": "",
            "translation_applied": False,
            "detected_script": detected_script,
            "source_language": spec.code,
            "verification_method": "primary_only",
        }

    # Genuine English briefs skip MT (unless Check 2 audio/LLM verifier applies)
    if spec.code in ("auto", "en") and detected_script is None:
        out_en = _polish_english_grammar(sanitized_input) if input_mode == "audio" else sanitized_input
        if secondary_translation or (
            input_mode == "audio" and _needs_cross_check(sanitized_input, out_en, low_confidence=low_confidence)
        ):
            verified_en, v_method = _verify_translation_two_check(
                source_text=sanitized_input,
                draft_en=out_en,
                raw_original=text,
                source_lang=spec.code,
                input_mode=input_mode,
                secondary_translation=secondary_translation,
                low_confidence=low_confidence,
                skip_remote_secondary=True,
            )
            out_en = verified_en
        else:
            v_method = "primary_only"
        return {
            "original_text": text,
            "translated_text": out_en,
            "translation_applied": out_en.strip() != raw_sanitized.strip(),
            "detected_script": None,
            "source_language": spec.code,
            "verification_method": v_method,
        }

    # Typed plain-Latin text is English unless a supported non-English cue was detected.
    if spec.code not in ("auto", "en") and input_mode == "typed" and detected_script is None:
        return {
            "original_text": text,
            "translated_text": sanitized_input,
            "translation_applied": sanitized_input.strip() != raw_sanitized.strip(),
            "detected_script": None,
            "source_language": spec.code,
            "verification_method": "primary_only",
        }

    # Already clean English (e.g. post-Whisper translate) while source_lang is non-English
    if spec.code not in ("auto", "en") and _already_clean_english(sanitized_input):
        verified_en, v_method = _verify_translation_two_check(
            source_text=sanitized_input,
            draft_en=sanitized_input,
            raw_original=text,
            source_lang=spec.code,
            input_mode=input_mode,
            secondary_translation=secondary_translation,
            low_confidence=low_confidence,
            skip_remote_secondary=True,
        )
        return {
            "original_text": text,
            "translated_text": verified_en,
            "translation_applied": verified_en.strip() != raw_sanitized.strip(),
            "detected_script": None,
            "source_language": spec.code,
            "verification_method": v_method,
        }

    # 1. Optional LLM primary translation when configured
    protected, pii_map = _protect_pii_tokens(sanitized_input)
    llm_out = _try_llm_translate(protected, spec.code)
    if llm_out:
        restored = sanitize_text_output(_polish_english_grammar(_restore_pii_tokens(llm_out, pii_map)))
        verified_llm, v_method = _verify_translation_two_check(
            source_text=sanitized_input,
            draft_en=restored,
            raw_original=text,
            source_lang=spec.code,
            input_mode=input_mode,
            secondary_translation=secondary_translation,
            low_confidence=low_confidence,
            skip_remote_secondary=True,
        )
        return {
            "original_text": text,
            "translated_text": verified_llm,
            "translation_applied": verified_llm.strip() != raw_sanitized.strip(),
            "detected_script": detected_script,
            "source_language": spec.code,
            "verification_method": v_method,
        }

    # 2. Check 1 (Google primary + domain loanwords) -> Check 2 verification
    rule, prepared, translator_source = detect_language_rule(sanitized_input, spec, detected_script)
    protected_prep, prep_map = _protect_pii_tokens(prepared)
    candidates: list[str] = []
    google_echoed_untranslated = False
    mymemory_used = False

    def _finish_checked(draft: str) -> dict:
        final_text, v_method = _verify_translation_two_check(
            source_text=sanitized_input,
            draft_en=draft,
            raw_original=text,
            source_lang=spec.code,
            input_mode=input_mode,
            secondary_translation=secondary_translation,
            low_confidence=low_confidence,
            protected_prep=protected_prep,
            prep_map=prep_map,
            detected_script=detected_script,
            mymemory_used=mymemory_used,
            skip_remote_secondary=google_echoed_untranslated,
        )
        return {
            "original_text": text,
            "translated_text": final_text,
            "translation_applied": final_text.strip() != raw_sanitized.strip(),
            "detected_script": detected_script,
            "source_language": spec.code,
            "verification_method": v_method,
        }

    # Same Google engine, two clients: the direct gtx endpoint answered in 0.2-0.5 s on every real clip, while
    # deep_translator's scrape returned HTTP 429 after 1.2-1.7 s on every one of them. Ask gtx first.
    gtx_tried = False
    if _REAL_GOOGLE_TRANSLATOR is not None and GoogleTranslator is _REAL_GOOGLE_TRANSLATOR:
        gtx_tried = True
        gtx_first = _call_with_translation_timeout(
            _try_google_gtx_translate,
            protected_prep,
            translator_source,
            timeout=_TRANSLATOR_TIMEOUT_GOOGLE,
        )
        if gtx_first:
            restored_first = _strip_invented_currency(
                sanitize_text_output(_polish_english_grammar(_restore_pii_tokens(gtx_first, prep_map))),
                text,
            )
            if not _needs_further_translation(restored_first):
                return _finish_checked(restored_first)
            if restored_first.strip().lower() == prepared.strip().lower():
                google_echoed_untranslated = True
            candidates.append(restored_first)

    if GoogleTranslator is not None and not candidates:
        try:
            translator = GoogleTranslator(source=translator_source, target="en")
            translated = _call_with_translation_timeout(
                translator.translate,
                protected_prep,
                timeout=_TRANSLATOR_TIMEOUT_GOOGLE,
            )
            if translated and isinstance(translated, str) and translated.strip():
                restored = _strip_invented_currency(
                    sanitize_text_output(_polish_english_grammar(_restore_pii_tokens(translated.strip(), prep_map))),
                    text,
                )
                if not _needs_further_translation(restored):
                    return _finish_checked(restored)
                if restored.strip().lower() == prepared.strip().lower():
                    google_echoed_untranslated = True
                candidates.append(restored)
        except (FuturesTimeoutError, Exception):
            pass

    if not candidates and not gtx_tried and _REAL_GOOGLE_TRANSLATOR is not None and GoogleTranslator is _REAL_GOOGLE_TRANSLATOR:
        gtx_translated = _call_with_translation_timeout(
            _try_google_gtx_translate,
            protected_prep,
            translator_source,
            timeout=_TRANSLATOR_TIMEOUT_GOOGLE,
        )
        if gtx_translated:
            restored_gtx = _strip_invented_currency(
                sanitize_text_output(_polish_english_grammar(_restore_pii_tokens(gtx_translated, prep_map))),
                text,
            )
            if not _needs_further_translation(restored_gtx):
                return _finish_checked(restored_gtx)
            if restored_gtx.strip().lower() == prepared.strip().lower():
                google_echoed_untranslated = True
            candidates.append(restored_gtx)

    if not google_echoed_untranslated:
        mymemory_used = True
        mm_translated = _call_with_translation_timeout(
            _try_mymemory_translate,
            protected_prep,
            spec.code,
            detected_script,
            timeout=_TRANSLATOR_TIMEOUT_MYMEMORY,
        )
        if mm_translated:
            restored_mm = _strip_invented_currency(
                sanitize_text_output(_polish_english_grammar(_restore_pii_tokens(mm_translated, prep_map))),
                text,
            )
            if not _needs_further_translation(restored_mm):
                return _finish_checked(restored_mm)
            candidates.append(restored_mm)

    # Bridge Romanized regional text (mr/ta/te/bn/gu) to native script once when remote MT left Roman tokens raw
    if rule and rule.script_tag in _ROMAN_TO_SCRIPT_BRIDGES and GoogleTranslator is not None:
        bridged_prep = _ROMAN_TO_SCRIPT_BRIDGES[rule.script_tag](sanitized_input)
        if bridged_prep != sanitized_input:
            b_prot, b_map = _protect_pii_tokens(bridged_prep)
            try:
                # direct gtx first: deep_translator's scrape returned HTTP 429 here on every real Marathi clip (1.5-1.9 s)
                b_out = _call_with_translation_timeout(
                    _try_google_gtx_translate,
                    b_prot,
                    translator_source,
                    timeout=_TRANSLATOR_TIMEOUT_GOOGLE,
                ) or _call_with_translation_timeout(
                    GoogleTranslator(source=translator_source, target="en").translate,
                    b_prot,
                    timeout=_TRANSLATOR_TIMEOUT_GOOGLE,
                )
                if b_out and isinstance(b_out, str) and b_out.strip():
                    b_restored = _strip_invented_currency(
                        sanitize_text_output(_polish_english_grammar(_restore_pii_tokens(b_out.strip(), b_map))),
                        text,
                    )
                    if not _needs_further_translation(b_restored):
                        return _finish_checked(b_restored)
                    candidates.append(b_restored)
            except (FuturesTimeoutError, Exception):
                pass

    if rule and rule.offline_fn:
        use_candidate = (
            bool(candidates)
            and rule.script_tag in ("spanish", "french", "roman_hinglish", "roman_marathi")
            and not (
                rule.script_tag in ("roman_hinglish", "roman_marathi")
                and re.search(r"[\u0900-\u0D7F]", candidates[0])
            )
        )
        base_input = candidates[0] if use_candidate else sanitized_input
        fallback = sanitize_text_output(rule.offline_fn(base_input))
    elif candidates:
        fallback = candidates[0]
    else:
        fallback = sanitized_input

    return _finish_checked(fallback)


def translate_to_clean_english(
    text: str,
    source_lang: str = "auto",
    input_mode: Literal["typed", "audio"] = "audio",
    *,
    secondary_translation: str | None = None,
    low_confidence: bool = False,
) -> dict:
    """Unified translation entry point backed by `LANGUAGE_RULES` and `dispatch_translation`."""
    result = dispatch_translation(
        text,
        source_lang=source_lang,
        input_mode=input_mode,
        secondary_translation=secondary_translation,
        low_confidence=low_confidence,
    )
    translated = result.get("translated_text")
    if isinstance(translated, str):
        translated = _drop_verb_as_skip(text, translated)
        if result.get("detected_script") == "roman_hinglish" or _has_roman_hinglish_cue(text or ""):
            translated = _fix_hinglish_calques(text, translated)
        result["translated_text"] = translated
    return result


_HI_TAK_RE = re.compile(r"\b(?:tak|tk)\b|तक", re.IGNORECASE)
_HI_POLITE_ASK_RE = re.compile(
    r"\b(?:aap|aapko|tum|tumhe)\b[^,.;!?\n]{0,40}?\b(?:de\s*dena|dena|dedo|de\s*do|dijiye|dijie|lena|lijiye|kar\s*do|kardo|karo|kariye|kijiye)\b"
    r"|\b(?:de\s*dena|dena|dijiye|lena|lijiye|kar\s*do|kariye|kijiye)\b[^,.;!?\n]{0,40}?\b(?:aap|tum)\b",
    re.IGNORECASE,
)
_HI_ABILITY_RE = re.compile(r"\bsak(?:te|ta|ti|oge|ogi|enge)\b|\bpaoge\b|\bpayenge\b", re.IGNORECASE)
_HI_WITHIN_RE = re.compile(
    r"\b(?:\d+|ek|do|teen|char|paanch)\s*(?:din|dino|dinon|haft\w*|mahin\w*|days?|weeks?|months?)\s+(?:ke\s+)?(?:andar|mein|me|main|bhitar)\b",
    re.IGNORECASE,
)
_DEADLINE_AFTER_TILL = (
    r"(?:the\s+)?(?:day\s+after\s+tomorrow|tomorrow|today|tonight|this\s+evening|next\s+(?:week|month|monday|tuesday|wednesday|"
    r"thursday|friday|saturday|sunday)|this\s+(?:week|month)|the\s+end\s+of|end\s+of|monday|tuesday|wednesday|thursday|friday|"
    r"saturday|sunday|\d)"
)


def _format_thousands(match: re.Match[str]) -> str:
    value = float(match.group(1)) * 1000
    return f"{int(value):,}" if value.is_integer() else f"{value:,.0f}"


def _fix_hinglish_calques(source: str, english: str) -> str:
    """Repair Google's literal renderings of Hinglish brief phrases where they change who does what, or when."""
    out = english
    # "50 hazaar" is left untranslated by every remote translator
    out = re.sub(r"\b(\d+(?:\.\d+)?)\s*(?:hazaar|hazar|hajar|hazzar|hzr)\b", _format_thousands, out, flags=re.IGNORECASE)
    # "photos aap arrange kar dena" is a request ("please arrange the photos"), not an option ("you can arrange")
    if _HI_POLITE_ASK_RE.search(source) and not _HI_ABILITY_RE.search(source):
        out = re.sub(r"(^|[.!?]\s+)you\s+can\s+(?=[a-z])", lambda m: m.group(1) + "Please ", out, flags=re.IGNORECASE)
        out = re.sub(r"(?<=[,;:]\s)you\s+can\s+(?=[a-z])", "please ", out, flags=re.IGNORECASE)
        out = re.sub(r"\b([a-z]+)\s+you\s+take\s+care\b(?!\s+of)", r"please take care of the \1", out, flags=re.IGNORECASE)
    # "kal tak / Monday tak" is a deadline: "by tomorrow", not "till tomorrow"
    if _HI_TAK_RE.search(source):
        out = re.sub(rf"\b(?:till|until)\s+(?={_DEADLINE_AFTER_TILL})", "by ", out, flags=re.IGNORECASE)
    # "3 din mein" is a deadline window: "within 3 days"
    if _HI_WITHIN_RE.search(source):
        out = re.sub(r"\bin\s+(?=(?:\d+|one|two|three|four|five|a)\s+(?:days?|weeks?|months?)\b)", "within ", out, flags=re.IGNORECASE)
    # "prices badalte rehte hain" means they keep changing, not "subject to change"
    if re.search(r"\breh(?:te|ta|ti)\b|रहते|रहता|रहती", source, re.IGNORECASE):
        out = re.sub(r"\bare\s+subject\s+to\s+change\b", "keep changing", out, flags=re.IGNORECASE)
    # the day before tomorrow is today; "parso se pehle" means before the day after tomorrow
    out = re.sub(r"\bthe\s+day\s+before\s+tomorrow\b", "before the day after tomorrow", out, flags=re.IGNORECASE)
    out = re.sub(r"\b(by|before|till|until|on)\s+day\s+after\s+tomorrow\b", r"\1 the day after tomorrow", out, flags=re.IGNORECASE)
    return out


# Hindi "छोड़ देना" / "chhod do" (Gujarati "છોડી દો", Tamil "விட்டுவிடு") means drop it; MT renders it "leave the X", which reads as keep-it-as-is in a brief.
_HINDI_DROP_VERB_RE = re.compile(r"छोड़|छोड|છોડ|விட்டுவிடு|விட்டு விடு|\bchh?od(?:o|na|iye|\s*d[eoi])?\b", re.IGNORECASE)
_LEAVE_OBJECT_RE = re.compile(r"\b(leave|leaving)(\s+(?:out\s+)?(?:the|this|that|it|its|a|an)\b)", re.IGNORECASE)


def _drop_verb_as_skip(source: str, english: str) -> str:
    if not _HINDI_DROP_VERB_RE.search(source or "") or re.search(r"\b(?:skip|drop|omit|remove)\b", english, re.IGNORECASE):
        return english
    return _LEAVE_OBJECT_RE.sub(lambda m: ("Skip" if m.group(1)[0].isupper() else "skip") + m.group(2).replace(" out", ""), english, count=1)


# Backwards-compatible alias
def translate_to_english(text: str, source_language: str = "auto") -> dict:
    return translate_to_clean_english(text, source_lang=source_language)
