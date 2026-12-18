import { useEffect, useRef, useState, type DragEvent } from "react";
import {
  DEFAULT_AUDIO_ENDPOINT,
  transcribeAudioFile,
} from "./transcribeClient";

export interface InlineAudioBarProps {
  endpoint?: string;
  disabled?: boolean;
  /** english: what the brief is built from; original: what was said, in its own language (same as english for English). */
  onTranscribed: (english: string, original: string) => void;
  externalFile?: File | null;
  onExternalFileHandled?: () => void;
}

const ACCEPTED_AUDIO = ".mp3,.wav,.m4a,.ogg,.webm,audio/*";

/** Shown while the audio service works; the service reports no progress, so the label follows elapsed time. */
const LOADING_STEPS: { after: number; label: string }[] = [
  { after: 0, label: "Reading the recording" },
  { after: 3, label: "Writing down what was said" },
  { after: 9, label: "Putting it into clear English" },
  { after: 16, label: "Almost there" },
];
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

function TranscribingCard({ elapsed }: { elapsed: number }) {
  const step = [...LOADING_STEPS].reverse().find((x) => elapsed >= x.after) ?? LOADING_STEPS[0];
  return (
    <div
      role="status"
      aria-live="polite"
      className="mt-2 rounded-xl border border-[color:var(--br-line)] bg-[color:var(--br-surface)] px-3.5 py-3"
    >
      <div className="flex items-center justify-between gap-3 text-[12.5px]">
        <span key={step.label} className="t-think-shimmer br-fade-in font-semibold" data-text={`${step.label}...`}>
          {step.label}...
        </span>
        <span className="shrink-0 font-mono text-[11.5px] tabular-nums text-[color:var(--br-ink)]/50">{clock(elapsed)}</span>
      </div>
      <div className="br-audio-progress mt-2.5" aria-hidden="true" />
      <p className="mt-2 text-[11.5px] text-[color:var(--br-ink)]/55">Usually takes 10 to 15 seconds.</p>
    </div>
  );
}

export function InlineAudioBar({
  endpoint = DEFAULT_AUDIO_ENDPOINT,
  disabled = false,
  onTranscribed,
  externalFile,
  onExternalFileHandled,
}: InlineAudioBarProps) {
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [status, setStatus] = useState("");
  const [isError, setIsError] = useState(false);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!isTranscribing) return;
    setElapsed(0);
    const started = Date.now();
    const id = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 500);
    return () => window.clearInterval(id);
  }, [isTranscribing]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const uploadAndTranscribe = async (
    fileOrBlob: Blob | File,
    filename: string,
    pendingText: string,
  ) => {
    setIsTranscribing(true);
    setIsError(false);
    setStatus(pendingText);
    try {
      const result = await transcribeAudioFile(fileOrBlob, filename, {
        language: "auto",
        endpoint,
      });
      if (result.transcript) {
        onTranscribed(result.transcript, result.original_transcript || result.transcript);
        const unreliable = result.quality_flags.includes("source_transcript_unreliable");
        const lost = result.quality_flags.some((f) => f.endsWith("_missing_in_translation"));
        setIsError(unreliable || lost);
        setStatus(
          unreliable
            ? "Speech recognition was unsure of this recording. Check the English translation against the audio before analyzing."
            : lost
              ? "The English may have lost a number or a negation. Check it against the audio before analyzing."
              : "Transcribed — review before submitting",
        );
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

  useEffect(() => {
    if (externalFile) {
      void uploadAndTranscribe(externalFile, externalFile.name, "Transcribing audio...");
      onExternalFileHandled?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalFile]);

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void uploadAndTranscribe(file, file.name, "Transcribing audio...");
  };

  return (
    <div className="mt-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <div
          role="button"
          tabIndex={0}
          onClick={() => {
            if (!disabled && !isTranscribing) fileInputRef.current?.click();
          }}
          onKeyDown={(e) => {
            if ((e.key === "Enter" || e.key === " ") && !disabled && !isTranscribing) {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          aria-disabled={disabled || isTranscribing}
          className={`inline-flex items-center gap-1.5 rounded-full border border-dashed px-3.5 py-1.5 text-[12.5px] font-medium transition-colors ${
            isTranscribing
              ? "cursor-wait border-[color:var(--br-orange)] bg-[color:var(--br-surface)] text-[color:var(--br-ink)]/75"
              : isDragging
              ? "border-[color:var(--br-orange)] bg-orange-50 text-[color:var(--br-ink)]"
              : "border-[color:var(--br-line)] bg-[color:var(--br-surface)] text-[color:var(--br-ink)]/75 hover:border-[color:var(--br-orange)]"
          }`}
          title="Drop or click to upload .mp3, .wav, .m4a, .ogg, or .webm"
        >
          {isTranscribing ? (
            <>
              <span className="br-spinner" aria-hidden="true" />
              Transcribing...
            </>
          ) : (
            "📁 Drop or Upload Audio"
          )}
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPTED_AUDIO}
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void uploadAndTranscribe(file, file.name, "Transcribing audio...");
          }}
        />
      </div>

      {isTranscribing && <TranscribingCard elapsed={elapsed} />}

      {status && !isTranscribing && (
        <p
          role="status"
          className={`mt-1.5 text-[12.5px] ${
            isError ? "font-medium text-red-600" : "text-[color:var(--br-ink)]/65"
          }`}
        >
          {status}
        </p>
      )}
    </div>
  );
}
