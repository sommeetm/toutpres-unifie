"use client";

import { Mic, Square, Volume2 } from "lucide-react";
import { useVoice } from "@/lib/useVoice";

const focusClass =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

export function VoiceMicButton({
  onTranscript,
  label = "Rechercher à la voix",
  className = "",
}: {
  onTranscript: (text: string) => void;
  label?: string;
  className?: string;
}) {
  const { sttSupported, listening, startListening } = useVoice();

  if (!sttSupported) return null;

  return (
    <button
      type="button"
      onClick={() => startListening(onTranscript)}
      aria-pressed={listening}
      aria-label={listening ? "Arrêter la dictée vocale" : label}
      title={listening ? "Arrêter la dictée" : label}
      className={`min-h-10 min-w-10 rounded-full inline-flex items-center justify-center transition cursor-pointer ${focusClass} ${
        listening
          ? "bg-danger/15 text-danger animate-pulse"
          : "text-ink-soft hover:text-primary hover:bg-primary-tint/60"
      } ${className}`}
    >
      {listening ? (
        <Square className="w-3.5 h-3.5 fill-current" aria-hidden />
      ) : (
        <Mic className="w-4 h-4" aria-hidden />
      )}
    </button>
  );
}

export function VoiceReadButton({
  text,
  label = "Écouter",
  compact = false,
}: {
  text: string;
  label?: string;
  compact?: boolean;
}) {
  const { ttsSupported, speaking, speak } = useVoice();

  if (!ttsSupported || !text.trim()) return null;

  return (
    <button
      type="button"
      onClick={() => speak(text)}
      aria-pressed={speaking}
      aria-label={speaking ? "Arrêter la lecture" : label}
      className={`rounded-full border text-xs font-display font-bold inline-flex items-center gap-1.5 transition cursor-pointer ${focusClass} ${
        compact ? "min-h-9 px-2.5" : "min-h-10 px-3.5"
      } ${
        speaking
          ? "bg-primary text-white border-primary"
          : "bg-sable border-line text-ink hover:border-primary/50 hover:text-primary"
      }`}
    >
      {speaking ? (
        <>
          <Square className="w-3.5 h-3.5 fill-current" aria-hidden />
          <span>Stop</span>
        </>
      ) : (
        <>
          <Volume2 className="w-3.5 h-3.5" aria-hidden />
          <span>{label}</span>
        </>
      )}
    </button>
  );
}
