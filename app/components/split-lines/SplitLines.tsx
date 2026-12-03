"use client";

import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";

/**
 * Dzieli tekst na WIERSZE tak, jak przeglądarka go złamała, i każdy wiersz
 * zamyka w .tb-line > .tb-line-in. Po to, żeby nagłówki mogły wjeżdżać
 * wiersz po wierszu tak samo jak PORT/FOLIO w scenie: spod linii (maska
 * na .tb-line), rozjechane w poziomie na przemian, ze zjazdem na miejsce.
 *
 * Łamanie mierzymy na niewidocznej, płaskiej kopii (te same słowa, ta sama
 * szerokość – absolutnie w tym samym pudełku), czytając offsetTop każdego
 * słowa. ResizeObserver powtarza pomiar przy zmianie szerokości. Przed
 * pierwszym pomiarem (SSR) renderuje się zwykły tekst – bez skoku layoutu.
 *
 * "\n" w tekście = wymuszony koniec wiersza. Samo nic nie animuje; kto
 * ustawi --tb-rise / --tb-slide (sekcja sceny z pętli, Reveal przez
 * [data-in]), ten odpala klatki z globals.scss.
 */
export default function SplitLines({ text, className }: { text: string; className?: string }) {
  const box = useRef<HTMLSpanElement | null>(null);
  const [lines, setLines] = useState<string[] | null>(null);
  const paras = text.split("\n");

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const words = el.querySelectorAll<HTMLElement>("[data-w]");
      const out: string[] = [];
      let cur: string[] = [];
      let top: number | null = null;
      let para = -1;
      words.forEach((w) => {
        const p = Number(w.dataset.p);
        const t = w.offsetTop;
        if (top === null || t !== top || p !== para) {
          if (cur.length) out.push(cur.join(" "));
          cur = [];
          top = t;
          para = p;
        }
        cur.push(w.textContent ?? "");
      });
      if (cur.length) out.push(cur.join(" "));
      setLines((prev) => (prev && prev.length === out.length && prev.every((l, i) => l === out[i]) ? prev : out));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // fonty z next/font dochodzą po pierwszym renderze – inna szerokość słów
    document.fonts?.ready.then(measure);
    return () => ro.disconnect();
  }, [text]);

  return (
    <span ref={box} className={className} style={{ position: "relative", display: "block" }}>
      {/* kopia pomiarowa: te same słowa, ta sama szerokość, niewidoczna */}
      <span aria-hidden="true" style={{ position: "absolute", inset: 0, visibility: "hidden", pointerEvents: "none" }}>
        {paras.map((p, pi) => (
          <span key={pi} style={{ display: "block" }}>
            {p.split(/\s+/).filter(Boolean).map((w, wi) => (
              <span key={wi} data-w="" data-p={pi}>
                {w}{" "}
              </span>
            ))}
          </span>
        ))}
      </span>
      {lines
        ? lines.map((l, i) => (
            <span key={i} className="tb-line" style={{ "--i": i, "--dir": i % 2 ? 1 : -1 } as CSSProperties}>
              <span className="tb-line-in">{l}</span>
            </span>
          ))
        : paras.map((p, i) => (
            <span key={i} style={{ display: "block" }}>
              {p}
            </span>
          ))}
    </span>
  );
}
