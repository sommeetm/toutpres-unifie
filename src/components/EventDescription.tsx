"use client";

import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";

interface EventDescriptionProps {
  text: string;
  collapseThreshold?: number;
}

export default function EventDescription({
  text,
  collapseThreshold = 420,
}: EventDescriptionProps) {
  const cleanText = String(text || "").trim();
  const [expanded, setExpanded] = useState(cleanText.length <= collapseThreshold);

  if (!cleanText) return null;

  const shouldCollapse = cleanText.length > collapseThreshold;

  return (
    <div className="mt-7 pt-6 border-t border-line space-y-2">
      <h3 className="font-display text-card font-extrabold text-primary">
        Présentation
      </h3>
      <p
        className={`text-body text-ink-soft leading-relaxed whitespace-pre-line ${
          !expanded && shouldCollapse ? "line-clamp-5" : ""
        }`}
      >
        {cleanText}
      </p>

      {shouldCollapse && (
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="min-h-11 inline-flex items-center gap-1 text-small font-display font-bold text-primary hover:underline cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          <span>{expanded ? "Réduire la présentation" : "Lire toute la présentation"}</span>
          {expanded ? (
            <ChevronUp className="w-4 h-4" aria-hidden />
          ) : (
            <ChevronDown className="w-4 h-4" aria-hidden />
          )}
        </button>
      )}
    </div>
  );
}
