"""Audio decoding helpers producing 16 kHz mono float32 NumPy arrays for faster-whisper."""

from __future__ import annotations

from pathlib import Path
import shutil
import subprocess
import wave

import numpy as np


TARGET_SAMPLE_RATE = 16000


def resample_to_16k(audio: np.ndarray, src_rate: int) -> np.ndarray:
    """Resample a 1D float32 audio signal to 16 kHz."""
    if src_rate == TARGET_SAMPLE_RATE or audio.size == 0:
        return audio.astype(np.float32, copy=False)
    target_len = max(1, int(round(len(audio) * TARGET_SAMPLE_RATE / src_rate)))
    x_old = np.linspace(0.0, 1.0, num=len(audio), endpoint=False)
    x_new = np.linspace(0.0, 1.0, num=target_len, endpoint=False)
    return np.interp(x_new, x_old, audio).astype(np.float32)


def decode_wav_float32(file_path: str) -> np.ndarray:
    """Decode PCM WAV via Python's built-in wave module + numpy into 16 kHz mono float32."""
    with wave.open(file_path, "rb") as wf:
        nchannels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        framerate = wf.getframerate()
        raw_frames = wf.readframes(wf.getnframes())

    if not raw_frames:
        return np.zeros(0, dtype=np.float32)

    if sampwidth == 1:
        audio = (np.frombuffer(raw_frames, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    elif sampwidth == 2:
        audio = np.frombuffer(raw_frames, dtype="<i2").astype(np.float32) / 32768.0
    elif sampwidth == 3:
        raw_u8 = np.frombuffer(raw_frames, dtype=np.uint8).reshape(-1, 3)
        padded = np.zeros((raw_u8.shape[0], 4), dtype=np.uint8)
        padded[:, 1:] = raw_u8
        audio = padded.view("<i4").reshape(-1).astype(np.float32) / 2147483648.0
    elif sampwidth == 4:
        audio = np.frombuffer(raw_frames, dtype="<i4").astype(np.float32) / 2147483648.0
    else:
        raise ValueError(f"Unsupported WAV sample width: {sampwidth} bytes")

    if nchannels > 1:
        audio = audio.reshape(-1, nchannels).mean(axis=1)

    return np.clip(resample_to_16k(audio, framerate), -1.0, 1.0).astype(np.float32)


def find_ffmpeg_binary() -> str | None:
    """Locate ffmpeg via PATH or optional imageio-ffmpeg."""
    ffmpeg_bin = shutil.which("ffmpeg")
    if ffmpeg_bin:
        return ffmpeg_bin
    try:
        import imageio_ffmpeg  # type: ignore

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None


def load_audio_float32(file_path: str) -> np.ndarray:
    """Decode audio file to 16 kHz mono float32 ndarray without av.open(..., metadata_errors=...)."""
    ext = Path(file_path).suffix.lower()
    if ext == ".wav":
        audio = decode_wav_float32(file_path)
    else:
        ffmpeg_bin = find_ffmpeg_binary()
        if ffmpeg_bin:
            proc = subprocess.run(
                [
                    ffmpeg_bin,
                    "-nostdin",
                    "-threads",
                    "0",
                    "-i",
                    file_path,
                    "-f",
                    "s16le",
                    "-ac",
                    "1",
                    "-acodec",
                    "pcm_s16le",
                    "-ar",
                    str(TARGET_SAMPLE_RATE),
                    "-",
                ],
                capture_output=True,
                check=True,
            )
            audio = np.frombuffer(proc.stdout, dtype="<i2").astype(np.float32) / 32768.0
        else:
            import av  # type: ignore

            chunks: list[np.ndarray] = []
            with av.open(file_path) as container:
                if not container.streams.audio:
                    raise ValueError("No audio stream found in uploaded file")
                audio_stream = container.streams.audio[0]
                resampler = av.audio.resampler.AudioResampler(
                    format="fltp",
                    layout="mono",
                    rate=TARGET_SAMPLE_RATE,
                )
                for frame in container.decode(audio_stream):
                    for resampled in resampler.resample(frame):
                        chunks.append(resampled.to_ndarray().reshape(-1))
                try:
                    for flushed in resampler.resample(None):
                        chunks.append(flushed.to_ndarray().reshape(-1))
                except Exception:
                    pass
            if not chunks:
                audio = np.zeros(0, dtype=np.float32)
            else:
                audio = np.concatenate(chunks).astype(np.float32)

    if audio.size == 0:
        raise ValueError("Uploaded audio contains no decodable audio samples")
    return np.clip(audio, -1.0, 1.0).astype(np.float32)
