"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { GlobeSimpleIcon } from "@phosphor-icons/react";
import type { Locale } from "../lib/i18n";
import { useLocale, useMessages } from "../lib/i18n/react";
import { prefersReducedMotion } from "./loading-ui";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

type ThumbRect = {
  x: number;
  width: number;
  ready: boolean;
  animate: boolean;
};

/**
 * Crafted tactile language switch with a GPU-composited sliding obsidian thumb.
 * Instant switch with zero layout shift; preserves typed form input and honors
 * `prefers-reduced-motion`.
 */
export function LanguageSwitch({
  variant = "compact",
  className,
  onSwitched,
}: {
  variant?: "compact" | "full";
  className?: string;
  onSwitched?: (locale: Locale) => void;
}) {
  const { locale, setLocale } = useLocale();
  const common = useMessages();
  const trackRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<Record<Locale, HTMLButtonElement | null>>({
    th: null,
    en: null,
  });
  const prevLocaleRef = useRef<Locale>(locale);
  const measuredRef = useRef(false);
  const [pulseKey, setPulseKey] = useState(0);
  const [thumb, setThumb] = useState<ThumbRect>({
    x: 0,
    width: 0,
    ready: false,
    animate: false,
  });

  const measure = useCallback((target: Locale) => {
    const track = trackRef.current;
    const btn = btnRefs.current[target];
    if (!track || !btn) return null;
    const tRect = track.getBoundingClientRect();
    const bRect = btn.getBoundingClientRect();
    if (tRect.width === 0 || bRect.width === 0) return null;
    return {
      x: bRect.left - tRect.left - track.clientLeft,
      width: bRect.width,
    };
  }, []);

  useIsomorphicLayoutEffect(() => {
    const next = measure(locale);
    const changed = prevLocaleRef.current !== locale;
    prevLocaleRef.current = locale;
    if (!next) return;
    const animate = measuredRef.current && changed && !prefersReducedMotion();
    measuredRef.current = true;
    setThumb({ ...next, ready: true, animate });
  }, [locale, variant, measure]);

  useEffect(() => {
    const sync = () => {
      const next = measure(prevLocaleRef.current);
      if (!next) return;
      measuredRef.current = true;
      setThumb((prev) =>
        prev.ready &&
        Math.abs(prev.x - next.x) < 0.25 &&
        Math.abs(prev.width - next.width) < 0.25
          ? prev
          : { ...next, ready: true, animate: false },
      );
    };
    window.addEventListener("resize", sync);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(sync);
      if (trackRef.current) observer.observe(trackRef.current);
      if (btnRefs.current.th) observer.observe(btnRefs.current.th);
      if (btnRefs.current.en) observer.observe(btnRefs.current.en);
    }
    let cancelled = false;
    if (typeof document !== "undefined" && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled) sync();
      });
    }
    return () => {
      cancelled = true;
      window.removeEventListener("resize", sync);
      observer?.disconnect();
    };
  }, [measure]);

  const handleSelect = (next: Locale) => {
    if (next === locale) return;
    setLocale(next);
    setPulseKey((k) => k + 1);
    onSwitched?.(next);
  };

  const options: { value: Locale; label: string; badge?: string }[] =
    variant === "full"
      ? [
          { value: "th", label: "ภาษาไทย", badge: "พ.ศ." },
          { value: "en", label: "English", badge: "CE" },
        ]
      : [
          { value: "th", label: common.language.shortTh },
          { value: "en", label: common.language.shortEn },
        ];

  return (
    <div
      className={[
        "pulse-lang-switch",
        variant === "full" ? "pulse-lang-switch-full" : "pulse-lang-switch-compact",
        className ?? "",
      ]
        .filter(Boolean)
        .join(" ")}
      role="group"
      aria-label={common.language.ariaGroup}
    >
      <span
        key={pulseKey}
        className="pulse-lang-globe"
        data-spun={pulseKey > 0 ? "true" : undefined}
        aria-hidden="true"
      >
        <GlobeSimpleIcon size={variant === "full" ? 18 : 15} weight="bold" />
      </span>
      <div
        ref={trackRef}
        className="pulse-lang-track"
        data-thumb-ready={thumb.ready || undefined}
      >
        <span
          className="pulse-lang-thumb"
          aria-hidden="true"
          data-ready={thumb.ready || undefined}
          data-animate={thumb.animate || undefined}
          style={{
            transform: `translate3d(${thumb.x}px, 0, 0)`,
            width: `${thumb.width}px`,
          }}
        />
        {options.map((opt) => {
          const active = locale === opt.value;
          return (
            <button
              key={opt.value}
              ref={(el) => {
                btnRefs.current[opt.value] = el;
              }}
              type="button"
              className="pulse-lang-btn"
              aria-pressed={active}
              lang={opt.value}
              onClick={() => handleSelect(opt.value)}
            >
              <span>{opt.label}</span>
              {opt.badge && <span className="pulse-lang-badge">{opt.badge}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
