"""Standalone FastAPI app mounting the BriefReady audio transcription router."""

from __future__ import annotations

from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse

from .router import router as audio_router


STATIC_HTML = Path(__file__).resolve().parent / "static" / "audio_recorder.html"

app = FastAPI(
    title="BriefReady Audio Service",
    description="Self-contained local audio recording & faster-whisper transcription endpoint.",
    version="0.1.0",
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
