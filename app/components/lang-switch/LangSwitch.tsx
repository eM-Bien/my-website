"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type CSSProperties } from "react";
import { localeFromPath, locales, type Locale } from "@/app/locales";
import s from "./LangSwitch.module.scss";

/**
 * Przełącznik języka jako "liquid glass" switch: szklana szyna, po której
 * ślizga się szklana gałka. Siedzi w root layoucie – nad segmentem [lang] –
 * więc nie przechodzi przez animację podmiany tekstów. Bieżący język czyta
 * ze ścieżki, bo root layout go nie zna.
 *
 * Gałka rusza od razu po kliknięciu (stan `pending`), a nie dopiero gdy Next
 * dowiezie nową ścieżkę – inaczej switch wyglądałby na zacięty przez kilkaset
 * ms. Gdy ścieżka się zmieni, `pending` wraca do null i prawdę ma znów URL.
 *
 * scroll={false}: Next domyślnie przewija do góry po nawigacji. Scena liczy
 * progress ze scrolla – skok na górę cofnąłby kamerę na start.
 */
export default function LangSwitch() {
  const current = localeFromPath(usePathname()) ?? locales[0];
  const [pending, setPending] = useState<Locale | null>(null);
  const [moving, setMoving] = useState(false);

  useEffect(() => setPending(null), [current]);

  // Krótki "rozciąg" gałki w trakcie ślizgu – to on daje wrażenie płynu,
  // a nie sztywnej kostki. Zdejmowany timerem, nie transitionend, żeby
  // nie zależeć od tego, która z kilku własności skończy się ostatnia.
  useEffect(() => {
    if (!moving) return;
    const t = setTimeout(() => setMoving(false), 520);
    return () => clearTimeout(t);
  }, [moving]);

  const active = pending ?? current;
  const index = Math.max(0, locales.indexOf(active));

  return (
    <nav
      className={s.switch}
      aria-label="Język / Language"
      data-moving={moving || undefined}
      style={{ "--i": index, "--n": locales.length } as CSSProperties}
    >
      {/* Filtr "załamania" tła pod gałką – używany przez backdrop-filter: url().
          Przeglądarki bez wsparcia odrzucą tę deklarację i zostaną przy blur. */}
      <svg className={s.defs} aria-hidden="true" focusable="false">
        <filter id="lang-glass-refract" x="-20%" y="-20%" width="140%" height="140%" colorInterpolationFilters="sRGB">
          <feTurbulence type="fractalNoise" baseFrequency="0.9 0.5" numOctaves="2" seed="7" result="n" />
          <feGaussianBlur in="n" stdDeviation="1.2" result="nb" />
          <feDisplacementMap in="SourceGraphic" in2="nb" scale="10" xChannelSelector="R" yChannelSelector="G" />
          <feGaussianBlur stdDeviation="3" />
        </filter>
      </svg>

      <span className={s.knob} aria-hidden="true" />

      {locales.map((l) => (
        <Link
          key={l}
          href={`/${l}`}
          scroll={false}
          hrefLang={l}
          lang={l}
          aria-current={l === current ? "page" : undefined}
          data-active={l === active || undefined}
          className={s.link}
          onClick={() => {
            if (l === active) return;
            setPending(l);
            setMoving(true);
          }}
        >
          {l.toUpperCase()}
        </Link>
      ))}
    </nav>
  );
}
