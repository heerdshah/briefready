export type AudioLanguageMode = "auto" | "en" | "hi";

export interface TranscribeResponse {
  transcript: string;
  detected_language: string;
  original_transcript: string;
  quality_flags: string[];
}

export interface TranscribeOptions {
  language?: AudioLanguageMode;
  endpoint?: string;
}

export const DEFAULT_AUDIO_ENDPOINT =
  import.meta.env.VITE_AUDIO_API_URL ?? "/api/audio/transcribe";

export async function transcribeAudioFile(
  fileOrBlob: Blob | File,
  filename = "recording.webm",
  options: TranscribeOptions = {},
): Promise<TranscribeResponse> {
  const formData = new FormData();
  formData.append("file", fileOrBlob, filename);
  formData.append("language", options.language ?? "auto");

  const endpoint = options.endpoint ?? DEFAULT_AUDIO_ENDPOINT;
  const res = await fetch(endpoint, {
    method: "POST",
    body: formData,
  });

  const rawBody = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
  } catch {
    parsed = { detail: rawBody };
  }

  if (!res.ok) {
    const detail = typeof parsed.detail === "string" && parsed.detail ? parsed.detail : `HTTP ${res.status}`;
    throw new Error(detail);
  }

  return {
    transcript: typeof parsed.transcript === "string" ? parsed.transcript.trim() : "",
    detected_language: typeof parsed.detected_language === "string" ? parsed.detected_language : "auto",
    original_transcript: typeof parsed.original_transcript === "string" ? parsed.original_transcript.trim() : "",
    quality_flags: Array.isArray(parsed.quality_flags) ? parsed.quality_flags.filter((f): f is string => typeof f === "string") : [],
  };
}
