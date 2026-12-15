"""Single-server FastAPI app serving the full BriefReady frontend and audio/translation API."""

from __future__ import annotations

from contextlib import asynccontextmanager
import logging
import mimetypes
from pathlib import Path
import threading

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, Response

from .router import (
    get_configured_whisper_model_name,
    get_whisper_model_profile,
    prewarm_whisper_model,
    router as audio_router,
)


APP_ROOT = Path(__file__).resolve().parents[1]
DIST_DIR = APP_ROOT / "dist"
STATIC_HTML = Path(__file__).resolve().parent / "static" / "audio_recorder.html"
logger = logging.getLogger("uvicorn.error")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    model_name = get_configured_whisper_model_name()
    profile = get_whisper_model_profile(model_name)
    logger.info(
        "[briefready-audio] Startup: WHISPER_MODEL=%s (default=small; tier=%s, beam=%s, max_retries=%s, supports_translate=%s; supports base, small, medium, large-v3, large-v3-turbo)",
        model_name,
        profile["tier"],
        profile["transcribe_beam_size"],
        profile["max_retry_candidates"],
        profile["supports_translate"],
    )
    threading.Thread(target=prewarm_whisper_model, daemon=True).start()
    yield


app = FastAPI(
    title="BriefReady Full Workspace",
    description="Single-origin BriefReady app with local Whisper audio transcription & shared multi-language translation.",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(audio_router)


@app.get("/audio", response_class=HTMLResponse, include_in_schema=False)
async def serve_audio_recorder():
    """Serve the standalone audio recorder & file upload test widget."""
    if not STATIC_HTML.exists():
        raise HTTPException(status_code=404, detail="audio_recorder.html not found")
    return HTMLResponse(content=STATIC_HTML.read_text(encoding="utf-8"))


@app.get("/{full_path:path}", include_in_schema=False)
async def serve_spa(full_path: str):
    """Serve the built BriefReady Vite SPA from dist/ at a single localhost URL."""
    if full_path.startswith("api/"):
        raise HTTPException(status_code=404, detail="Not found")

    index_file = DIST_DIR / "index.html"
    if not index_file.exists():
        raise HTTPException(
            status_code=503,
            detail="Frontend bundle dist/ not built yet. Run: npm run build",
        )

    if full_path:
        candidate = (DIST_DIR / full_path).resolve()
        if candidate.is_file() and DIST_DIR.resolve() in candidate.parents:
            media_type, _ = mimetypes.guess_type(str(candidate))
            return Response(
                content=candidate.read_bytes(),
                media_type=media_type or "application/octet-stream",
            )

    # index.html names the current hashed bundle; never let a browser keep an old one after a rebuild
    return HTMLResponse(
        content=index_file.read_text(encoding="utf-8"),
        headers={"Cache-Control": "no-store, must-revalidate"},
    )
