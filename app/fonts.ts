import { Fraunces, Inter, Montserrat, Unbounded } from "next/font/google";

/**
 * Fonty w jednym miejscu, bo root layouty są dwa – (site) i (lab) – i oba
 * muszą wystawić te same zmienne CSS. next/font wymaga wywołania na poziomie
 * modułu, więc to nie może być funkcja.
 */

/** Unbounded – szeroki, gruby grotesk; główny font portfolio. Font zmienny 200–900. */
const display = Unbounded({
  variable: "--font-display",
  subsets: ["latin", "latin-ext"], // latin-ext = polskie ą, ę, ś, ż
});

/** Tytuł w scenie 3D i nagłówki – Fraunces: serif o dużym kontraście,
 *  font zmienny 100–900 z osiami SOFT (miękkość) i opsz (rozmiar optyczny).
 *  Okładkowy, elegancki – pasuje do nocnej sceny, nie kłóci się z neonem. */
const title = Fraunces({
  variable: "--font-title",
  subsets: ["latin", "latin-ext"],
  axes: ["SOFT", "opsz"],
});

/** Montserrat – podpisy i bloki tekstu. Font zmienny, cała oś 100–900. */
const caption = Montserrat({
  variable: "--font-caption",
  subsets: ["latin", "latin-ext"],
});

/** Zapasowy bezszeryfowy do drobnego tekstu. */
const body = Inter({
  variable: "--font-body",
  subsets: ["latin", "latin-ext"],
});

/** Do className na <html>. */
export const fontVariables = [display, title, caption, body]
  .map((f) => f.variable)
  .join(" ");
