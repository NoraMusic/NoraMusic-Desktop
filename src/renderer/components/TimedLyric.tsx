import React, { useEffect, useRef } from 'react';
import type { LyricLine } from '../../shared';

export interface TimedLyricProps {
  line: LyricLine;
  nextStartMs?: number;
  positionMs: number;
  playing?: boolean;
  enabled: boolean;
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function resolveLineEndMs(line: LyricLine, nextStartMs?: number): number {
  const candidate = line.endMs ?? nextStartMs;
  if (candidate !== undefined && candidate > line.startMs) {
    return Math.min(line.startMs + 12_000, Math.max(line.startMs + 600, candidate));
  }
  return line.startMs + 4_500;
}

export function TimedLyric({
  line,
  nextStartMs,
  positionMs,
  playing = false,
  enabled,
}: TimedLyricProps) {
  const words = line.words;
  const hasWords = Boolean(words && words.length > 0);
  const wordRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const lineRef = useRef<HTMLSpanElement | null>(null);
  const syncRef = useRef({ baseMs: positionMs, syncedAt: performance.now() });

  syncRef.current = { baseMs: positionMs, syncedAt: performance.now() };

  useEffect(() => {
    if (!enabled) return;

    const lineEndMs = resolveLineEndMs(line, nextStartMs);
    const reducedMotion = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

    const applyProgress = (ms: number) => {
      if (hasWords && words) {
        for (let i = 0; i < words.length; i++) {
          const el = wordRefs.current[i];
          if (!el) continue;
          const word = words[i];
          const fraction = clamp01((ms - word.startMs) / Math.max(1, word.endMs - word.startMs));
          el.style.setProperty('--lyric-progress', `${(fraction * 100).toFixed(2)}%`);
          if (fraction > 0 && fraction < 1) {
            el.setAttribute('data-active', 'true');
          } else {
            el.removeAttribute('data-active');
          }
        }
      } else if (lineRef.current) {
        const fraction = clamp01((ms - line.startMs) / Math.max(1, lineEndMs - line.startMs));
        lineRef.current.style.setProperty('--lyric-progress', `${(fraction * 100).toFixed(2)}%`);
      }
    };

    applyProgress(positionMs);

    if (!playing || reducedMotion) return;

    let rafId = 0;
    const tick = () => {
      const elapsed = Math.min(350, Math.max(0, performance.now() - syncRef.current.syncedAt));
      applyProgress(syncRef.current.baseMs + elapsed);
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [enabled, hasWords, line, nextStartMs, playing, positionMs, words]);

  if (!enabled) return <>{line.text}</>;

  if (hasWords && words) {
    return (
      <span className="timed-lyric-group" aria-label={line.text}>
        {words.map((word, index) => {
          const fraction = clamp01((positionMs - word.startMs) / Math.max(1, word.endMs - word.startMs));
          return (
            <span
              key={index}
              ref={(el) => {
                wordRefs.current[index] = el;
              }}
              aria-hidden="true"
              className="timed-lyric-word"
              data-active={fraction > 0 && fraction < 1 ? 'true' : undefined}
              style={{ '--lyric-progress': `${(fraction * 100).toFixed(2)}%` } as React.CSSProperties}
            >
              {word.text}
            </span>
          );
        })}
      </span>
    );
  }

  const lineEndMs = resolveLineEndMs(line, nextStartMs);
  const fraction = clamp01((positionMs - line.startMs) / Math.max(1, lineEndMs - line.startMs));

  return (
    <span
      ref={lineRef}
      className="timed-lyric-line"
      style={{ '--lyric-progress': `${(fraction * 100).toFixed(2)}%` } as React.CSSProperties}
    >
      {line.text}
    </span>
  );
}
