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

/** Length of an audio file in seconds, read by the browser; null if it cannot tell. */
function readDuration(blob: Blob): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const audio = new Audio();
    const done = (v: number | null) => { URL.revokeObjectURL(url); resolve(v); };
    audio.preload = "metadata";
    audio.onloadedmetadata = () => done(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null);
    audio.onerror = () => done(null);
    setTimeout(() => done(null), 3000);
    audio.src = url;
  });
}

const ACCEPTED_AUDIO = ".mp3,.wav,.m4a,.ogg,.webm,audio/*";

/** Shown while the audio service works. The service reports no progress, so steps and bar follow elapsed time. */
const LOADING_STEPS: { after: number; label: string; doing: string }[] = [
  { after: 0, label: "Listen", doing: "Listening to the recording" },
  { after: 3, label: "Transcribe", doing: "Writing down what was said" },
  { after: 8, label: "Translate", doing: "Putting it into clear English" },
];
const EXPECTED_SECONDS = 12;
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s) % 60).padStart(2, "0")}`;
/** Estimated progress: eases toward 95% and never claims to be done before the answer arrives. */
const estimate = (s: number) => Math.min(0.95, 1 - Math.exp(-s / (EXPECTED_SECONDS * 0.55)));

function Waveform() {
  return (
    <span className="br-wave" aria-hidden="true">
      {Array.from({ length: 5 }, (_, i) => <i key={i} style={{ animationDelay: `${[0, 180, 360, 120, 300][i]}ms` }} />)}
    </span>
  );
}

function TranscribingCard({ elapsed, fileName, duration }: { elapsed: number; fileName: string; duration: number | null }) {
  const active = LOADING_STEPS.reduce((acc, x, i) => (elapsed >= x.after ? i : acc), 0);
  const overdue = elapsed > EXPECTED_SECONDS + 6;
  const doing = overdue ? "Almost there, finishing up" : LOADING_STEPS[active].doing;
  return (
    <div role="status" aria-live="polite" aria-label={`Transcribing ${fileName}. ${doing}.`} className="br-transcribe-card mt-2.5">
      <div className="flex items-center gap-3">
        <span className="br-wave-badge"><Waveform /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-semibold text-[color:var(--br-ink)]" title={fileName}>{fileName}</p>
          <p className="text-[11.5px] text-[color:var(--br-ink)]/55">
            {duration ? `${clock(duration)} of audio` : "Audio recording"} · usually 10 to 15 seconds
          </p>
        </div>
        <span className="shrink-0 rounded-full bg-[color:var(--br-ink)]/[0.05] px-2 py-0.5 font-mono text-[11.5px] tabular-nums text-[color:var(--br-ink)]/60">
          {clock(elapsed)}
        </span>
      </div>

      <div className="br-est-track mt-3" aria-hidden="true">
        <span className="br-est-fill" style={{ transform: `scaleX(${estimate(elapsed)})` }} />
      </div>

      <div className="mt-3 flex items-center justify-between gap-2">
        <span key={doing} className="t-think-shimmer br-fade-in text-[12.5px] font-medium" data-text={`${doing}...`}>
          {doing}...
        </span>
        <ol className="flex shrink-0 items-center gap-1.5" aria-hidden="true">
          {LOADING_STEPS.map((x, i) => (
            <li key={x.label} className={`br-step ${i < active ? "is-done" : i === active ? "is-active" : ""}`}>
              <span className="br-step-dot">
                {i < active && (
                  <svg viewBox="0 0 12 12" width="8" height="8"><path d="M2.5 6.2 5 8.5 9.5 3.8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                )}
              </span>
              <span className="hidden sm:inline">{x.label}</span>
            </li>
          ))}
        </ol>
      </div>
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
  const [current, setCurrent] = useState<{ name: string; duration: number | null }>({ name: "", duration: null });

  useEffect(() => {
    if (!isTranscribing) return;
    setElapsed(0);
    const started = Date.now();
    const id = window.setInterval(() => setElapsed((Date.now() - started) / 1000), 250);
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
    setCurrent({ name: filename || "Recording", duration: null });
    readDuration(fileOrBlob).then((d) => setCurrent((c) => (c.name === (filename || "Recording") ? { ...c, duration: d } : c)));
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

      {isTranscribing && <TranscribingCard elapsed={elapsed} fileName={current.name} duration={current.duration} />}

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
