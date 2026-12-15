import { useRef, useState, type DragEvent } from "react";
import { DEFAULT_AUDIO_ENDPOINT, transcribeAudioFile } from "./transcribeClient";

export interface AudioCaptureWidgetProps {
  endpoint?: string;
  onTranscriptReady?: (transcript: string, detectedLanguage: string) => void;
  className?: string;
}

const ACCEPTED_AUDIO = ".mp3,.wav,.m4a,.ogg,.webm,audio/*";

export function AudioCaptureWidget({
  endpoint = DEFAULT_AUDIO_ENDPOINT,
  onTranscriptReady,
  className = "",
}: AudioCaptureWidgetProps) {
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [status, setStatus] = useState("Ready to upload audio.");
  const [isError, setIsError] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [copied, setCopied] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleUpload = async (file: Blob | File, filename: string) => {
    setIsTranscribing(true);
    setIsError(false);
    setStatus("Transcribing audio...");
    try {
      const result = await transcribeAudioFile(file, filename, { language: "auto", endpoint });
      if (result.transcript) {
        setTranscript((prev) => (prev.trim() ? `${prev.trim()} ${result.transcript}` : result.transcript));
        setStatus(`Transcribed (${result.detected_language}).`);
        onTranscriptReady?.(result.transcript, result.detected_language);
      } else {
        setStatus("No speech detected in audio.");
      }
    } catch (err) {
      setIsError(true);
      setStatus(err instanceof Error ? err.message : "Transcription failed.");
    } finally {
      setIsTranscribing(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) void handleUpload(file, file.name);
  };

  return (
    <div className={`rounded-2xl border border-[color:var(--br-line)] bg-[color:var(--br-surface)] p-4 text-[color:var(--br-ink)] ${className}`}>
      <div className="flex flex-wrap items-center gap-2">
        <div
          role="button"
          tabIndex={0}
          onClick={() => {
            if (!isTranscribing) fileInputRef.current?.click();
          }}
          onKeyDown={(event) => {
            if ((event.key === "Enter" || event.key === " ") && !isTranscribing) {
              event.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          onDragOver={(event) => {
            event.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={onDrop}
          className={`cursor-pointer rounded-xl border border-dashed px-3 py-2 text-xs font-medium transition ${
            isDragging
              ? "border-[color:var(--br-orange)] bg-orange-50 text-[color:var(--br-ink)]"
              : "border-[color:var(--br-line)] text-[color:var(--br-ink)]/70"
          } ${isTranscribing ? "pointer-events-none opacity-50" : ""}`}
        >
          Drop or Upload Audio (.mp3, .wav, .m4a, .ogg, .webm)
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPTED_AUDIO}
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void handleUpload(file, file.name);
          }}
        />
      </div>

      {status && (
        <p role="status" className={`mt-2 text-xs ${isError ? "font-medium text-red-600" : "text-[color:var(--br-ink)]/65"}`}>
          {status}
        </p>
      )}

      {transcript && (
        <div className="mt-3">
          <textarea
            value={transcript}
            onChange={(event) => setTranscript(event.target.value)}
            className="min-h-28 w-full resize-y rounded-xl border border-[color:var(--br-line)] p-3 text-sm outline-none"
            aria-label="Transcribed audio"
          />
          <button
            type="button"
            onClick={async () => {
              await navigator.clipboard.writeText(transcript);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1200);
            }}
            className="mt-2 rounded-xl bg-[color:var(--br-ink)] px-3.5 py-2 text-xs font-semibold text-[color:var(--br-on-ink)]"
          >
            {copied ? "Copied!" : "Copy Transcript"}
          </button>
        </div>
      )}
    </div>
  );
}
