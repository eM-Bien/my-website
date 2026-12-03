'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import s from './TreeScene.module.css';

/**
 * Drzewo w three.js, kamera na torze sterowanym scrollem.
 *
 * Tor jest w KEYS – jedna tabela, którą się stroi. Nie rozrzucaj tych liczb
 * po kodzie.
 *
 * Bez GSAP-a: pętla rAF i tak chodzi co klatkę, więc progress scrolla liczy
 * się z getBoundingClientRect. ScrollTrigger nic by tu nie dodał poza
 * kolejną zależnością.
 *
 * Model jest wymienny – scena nie wie nic o tym, skąd pochodzi tree.glb.
 * Podmienisz plik na lepszy model i nic tutaj nie trzeba ruszać, o ile pivot
 * siedzi u podstawy pnia, a drzewo rośnie w +Y.
 */

type Key = {
  at: number;      // progress scrolla 0..1
  angle: number;   // kąt orbity w radianach
  radius: number;  // odległość kamery od osi drzewa (× wysokość drzewa)
  height: number;  // wysokość kamery (× wysokość drzewa)
  look: number;    // punkt patrzenia (× wysokość drzewa)
  shiftX: number;  // przesunięcie drzewa w kadrze: 0 = środek, 1 = w prawo
};

/**
 * PALETA — trzy kolory wiodące, wszystko inne jest z nich wyprowadzone.
 *   INK   – świat: niebo, woda, góry, chmury. Prawie czerń z zimnym odcieniem.
 *   PINK  – drzewo: płatki, korona, blask, opadłe płatki.
 *   CYAN  – światło: księżyc, smuga na wodzie, światełka w koronie, gwiazdy.
 * Poprzednia wersja miała wszystko w jednej rodzinie magenty/czerwieni –
 * księżyc, woda, góry i korona konkurowały ze sobą i nic się nie odcinało.
 * Zasada: ciepły akcent tylko na drzewie, zimny tylko na źródłach światła,
 * reszta sceny ciemna i zimna. Zmieniasz kolor – zmieniasz tutaj, nie w kodzie.
 */
/**
 * Motywy: każdy to trzy kolory wiodące (baza / drzewo / światło), reszta
 * odcieni jest z nich wyliczana. Przełącza się jedną linijką – THEME.
 *   cyan/gold/silver – czerń + neonowy róż, różni się tylko kolor światła.
 *   navy             – Midnight Navy 60% (tło), Electric Fuchsia 30%
 *                      (drzewo), Electric Orange 10% (światła, akcenty).
 *                      Ma własne niebo: ustawia zmienne CSS przy starcie,
 *                      więc sekcje pod sceną dostają tę samą paletę.
 * Księżyc jest szarym obrazkiem barwionym materiałem – motyw nie wymaga
 * osobnych tekstur.
 */
type SceneTheme = {
  ink: number; pink: number; light: number; lightSoft: number;
  inkHaze?: number; inkMid?: number;
  sky?: [string, string, string, string, string, string];   // --night … --pink-purple
};
const SCENE_THEMES: Record<string, SceneTheme> = {
  cyan:   { ink: 0x04060f, inkHaze: 0x0b1a2a, inkMid: 0x163044, pink: 0xff2d95, light: 0x2ee6ff, lightSoft: 0xa6f3ff },
  gold:   { ink: 0x04060f, inkHaze: 0x0b1a2a, inkMid: 0x163044, pink: 0xff2d95, light: 0xffb347, lightSoft: 0xffe0a6 },
  silver: { ink: 0x04060f, inkHaze: 0x0b1a2a, inkMid: 0x163044, pink: 0xff2d95, light: 0xc9d9ff, lightSoft: 0xf0f4ff },
  navy:   { ink: 0x10152f, pink: 0xe60069, light: 0xff7900, lightSoft: 0xffc27a,
            sky: ['#070a1a', '#10152f', '#1a2250', '#3a0f3a', '#8a0a4a', '#e60069'] },
};
const THEME = 'navy';

/** Operacje na 0xRRGGBB bez THREE.Color (ten przepuszcza przez ColorManagement). */
const hexScale = (hex: number, k: number) => {
  const c = (v: number) => Math.min(255, Math.round(v * k));
  return (c((hex >> 16) & 255) << 16) | (c((hex >> 8) & 255) << 8) | c(hex & 255);
};
const hexMix = (a: number, b: number, t: number) => {
  const m = (x: number, y: number) => Math.round(x + (y - x) * t);
  return (m((a >> 16) & 255, (b >> 16) & 255) << 16)
       | (m((a >> 8) & 255, (b >> 8) & 255) << 8)
       |  m(a & 255, b & 255);
};

const T = SCENE_THEMES[THEME];

/** HSL koloru drzewa – płatki losują odcień WOKÓŁ niego, nie z gołego 'różu'. */
const hexToHsl = (hex: number): [number, number, number] => {
  const r = ((hex >> 16) & 255) / 255, g = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (d < 1e-6) return [0, 0, l];
  const sat = d / (1 - Math.abs(2 * l - 1));
  let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = ((h / 6) + 1) % 1;
  return [h, sat, l];
};
const PINK_HSL = hexToHsl(T.pink);
const PALETTE = {
  ink: T.ink,                                   // baza
  inkDeep: hexScale(T.ink, 0.55),               // dno wody, krawędź tła
  inkHaze: T.inkHaze ?? hexScale(T.ink, 1.7),   // mgiełka przy horyzoncie, zbocze wyspy
  inkMid: T.inkMid ?? hexScale(T.ink, 2.6),     // jaśniejsze partie: chmury
  pink: T.pink,                                 // korona
  pinkSoft: hexMix(T.pink, 0xffffff, 0.35),     // blask za koroną
  pinkDeep: hexScale(T.pink, 0.55),             // opadłe płatki, grzbiet wyspy
  cyan: T.light,                                // nazwa historyczna: „kolor światła"
  cyanSoft: T.lightSoft,
  white: 0xffffff,
};

/** 0xRRGGBB → 'r,g,b' do rgba() w canvasie. */
const rgb = (hex: number) => `${(hex >> 16) & 255},${(hex >> 8) & 255},${hex & 255}`;

const KEYS: Key[] = [
  { at: 0.0,  angle: 0,              radius: 2.3,  height: 0.58, look: 0.42, shiftX: 0 },
  { at: 0.30, angle: Math.PI,        radius: 1.55, height: 0.56, look: 0.44, shiftX: 0 },
  { at: 0.60, angle: Math.PI * 2,    radius: 1.40, height: 0.50, look: 0.42, shiftX: 0 },
  // dojazd i przekadrowanie: korona ucieka w prawo, lewa strona zostaje pusta
  { at: 1.0,  angle: Math.PI * 2.25, radius: 0.80, height: 0.82, look: 0.86, shiftX: 0.72 },
];

// Korona: kwiaty sadzone w kodzie na wierzchołkach gałęzi modelu.
const BLOSSOMS   = 5000;    // ile kart; od wejścia obłoków (PUFFS) kwiaty to rzadka posypka na sylwetce
/**
 * Korona z obłoków – kierunek "filmowa animacja" zamiast fotorealizmu.
 * Zamiast dziesiątek tysięcy kwiatów: ~150 miękkich, nierównych brył
 * (ikosfera + unia paru kul + szum), toon shading w trzech progach i rim
 * w fuksji od strony światła. Kwiaty zostają jako rzadka posypka.
 */
const PUFFS = {
  enabled: true,
  count: 10000,        // ile obłoków (w tym czapki na końcach gałęzi); dużo małych czyta się jak kępy kwiatów
  size: 0.03,          // średni promień × wysokość drzewa
  jitter: 0.4,         // rozrzut rozmiaru (±)
  outerBoost: 0.3,     // obłoki na obrzeżu korony większe o tyle (× rad)
  detail: 1,           // podział ikosfery (1 = 80 tri na obłok; przy tysiącach małych to wystarcza)
  noise: 0.24,         // nierówność powierzchni
  bands: [0.1, 0.72],  // progi toon po N·L: poniżej 1. = cień, między = półcień, powyżej = światło (wysoki 2. = wąska plama światła)
  soft: 0.06,          // miękkość krawędzi progów
  toon: 0.15,          // 0 = gładki gradient (jak w animacjach 3D), 1 = twarde progi (komiks)
  wrap: 0.3,           // owinięcie światła (half-Lambert): wyżej = cień zaczyna się dalej za grzbietem
  rim: 0.45,           // siła obwódki od strony światła
  rimPow: 3.0,         // zwężenie obwódki (wyżej = cieńsza)
  bottomDark: 0.35,    // ściemnienie spodu obłoku (udawane AO)
  grain: 0.05,         // drobne ziarno, żeby płaskie plamy nie były plastikiem
  massNormal: 0.55,    // ile normalnej całej korony w cieniowaniu (0 = każda kulka świeci osobno, 1 = jedna bryła)
  depthDark: 0.55,     // ściemnienie obłoków w głębi korony (blisko jej środka)
  tintVar: 0.08,       // losowa wariacja jasności per obłok
  sway: 1.0,           // kołysanie na wietrze (× WIND)
  minGap: 0.3,         // min odległość środków (× suma promieni) – mają na siebie nachodzić w zwartą masę
  lit: 0.0, mid: 0.0, shadow: 0.0, rimCol: 0.0,   // nadpisywane niżej z palety
};
PUFFS.lit = hexMix(hexMix(PALETTE.pink, 0xffffff, 0.38), 0xffe0b0, 0.2);   // światło: jaśniejszy róż, lekko ciepły, bez bieli
/**
 * Korona jako obłok/mgła – "baśniowo, mistycznie". Kształt zostaje (punkty z
 * generatora), ale zamiast twardych kulek: miękkie, zaszumione sprite'y
 * świecące addytywnie, cieniowane po bryle całej korony, z lekkim dryfem.
 * Pod spodem rdzeń z przyciemnionych obłoków (PUFFS) daje głębię i zasłania.
 */
const MIST = {
  enabled: true,
  scale: 2.4,          // promień sprite'a × promień obłoku, na którym siedzi
  alpha: 0.085,        // krycie jednego sprite'a (addytywnie – sumuje się warstwami)
  drift: 0.35,         // dryf w czasie (× promień)
  driftSpeed: 0.25,
  glow: 1.0,           // ogólna jasność mgły
  coreScale: 0.7,      // rdzeń: obłoki mniejsze…
  coreDim: 0.45,       // …i ciemniejsze (mnożnik kolorów PUFFS)
  edge: 1.0,           // ile mgły na obrzeżu korony vs w środku (1 = równo, 2 = brzeg mocniej)
};
PUFFS.mid = hexMix(hexMix(PALETTE.pink, 0xffffff, 0.2), PALETTE.ink, 0.15);   // półcień: róż przygaszony granatem
PUFFS.shadow = hexMix(hexMix(PALETTE.pink, PALETTE.ink, 0.7), 0x2a1050, 0.35);   // cień: głęboki chłodny fiolet
PUFFS.rimCol = hexMix(PALETTE.pink, 0xffffff, 0.15);
const PETAL_SIZE = 0.028;   // bok karty × wysokość drzewa
const BLOSSOM_FROM = 0.34;  // od jakiej wysokości drzewa zaczyna się korona
/**
 * Naturalność korony. Prawdziwa sakura to kępy na gałęziach z przerwami,
 * przez które widać gałęzie – nie równomierna kula z waty. Każdy płatek ma
 * w kępie swoje miejsce: na końcu gałązki pąki (małe, nasycone), głębiej
 * kwiaty otwarte (większe, bledsze), w środku korony ciemniej (zacienienie).
 */
const CROWN = {
  clumpScale: 0.55,   // rozmiar kęp (× wysokość drzewa); mniej = drobniejsze kępy
  clumpGap: 0.28,     // ile korony to przerwy (0 = pełna kula, 0.6 = rzadko)
  topBias: 1.0,       // dociążenie góry korony przy losowaniu miejsc (1 = bez); 1.4 spłaszczało czubek w pudełko
  fill: 0.0,          // ile miejsc losować z obwiedni korony zamiast z gałęzi; 0.5 robiło z korony kulę – kształt ma iść za gałęziami
  shell: 0.55,        // od jakiej głębokości obwiedni (0 środek … 1 skorupa) sadzić – kwiaty rosną na zewnątrz
  widen: 0.22,        // rozszerzenie korony na boki (0 = jak model); mocniej nisko, słabiej u góry
  droop: 0.14,        // opadanie: kwiaty na obrzeżu wiszą niżej (× wysokość drzewa na pełnym promieniu)
  budFrac: 0.3,       // ile płatków to pąki (małe, nasycone)
  depthDark: 0.45,    // ile ciemniej w głębi korony niż na zewnątrz
  backlight: 0.6,     // prześwit od strony światła (płatek jak bibuła)
  emissive: 0.1,      // resztka emisji – 0.5 robiło neonową kulę
  grain: 0.0,         // ziarno na płatkach (0 = brak, 0.3 = wyraźne)
};
// Blask za koroną: miękka plama za drzewem (od strony przeciwnej do kamery),
// płatki zasłaniają jej środek i zostaje obwódka. Odcina drzewo od gór,
// chmur i księżyca, które są w tej samej palecie.
const CROWN_GLOW = 1.1;     // siła
const CROWN_GLOW_SIZE = 1.6;   // średnica × szerokość korony
// Kora: mnożnik na teksturze (1 = jak w modelu). Domyślna jest jasnoszara
// i przy różowej koronie wygląda wypłowiale.
const BARK_DARKEN = 0.5;
// Wiatr: amplituda kołysania × wysokość drzewa. 0 = korona stoi.
const WIND = 0.014;
// Światło jedzie z kamerą, nie stoi w scenie: przy pełnej orbicie stałe
// źródło raz oświetla przód, raz tył i drzewo w połowie drogi robi się
// płaskie. Te dwie liczby to odsunięcie na bok i w górę, w promieniach orbity.
const LIGHT_SIDE = 0.9;
const LIGHT_UP = 0.55;
// Kontrast korony: ile zostaje w cieniu i ile dokłada strona oświetlona.
const SHADE_MIN = 0.42;    // ile korony zostaje w cieniu – wyżej = jaśniejsza strona nieoświetlona
const SHADE_GAIN = 1.2;
// Podłoże: miękka poświata pod koroną i opadłe płatki. Bez tego drzewo
// wisi w próżni — pień kończy się w połowie kadru i nie ma się o co oprzeć.
const GROUND_PETALS = 350;
const FLOAT_PETALS = 120;   // płatki dryfujące po wodzie
const FLOAT_DRIFT = 0.012;  // zasięg dryfu × wysokość drzewa
// Gwiazdy: kopuła daleko za drzewem, poniżej horyzontu chowa je woda.
const STARS = 900;
const STAR_SIZE = 1.5;      // mnożnik wielkości
const STAR_TWINKLE = 2.6;   // tempo migotania
// Świecące motyle: krążą wokół korony, wchodzą w trakcie scrolla.
const BUTTERFLIES = 14;
const BUTTERFLY_FROM = 0.03;   // progress, od którego się pojawiają
const BUTTERFLY_SIZE = 0.085;  // rozpiętość × wysokość drzewa
const MOUND_H = 0.17;       // wysokość pagórka × wysokość drzewa
const MOUND_R = 0.56;       // promień pagórka × rozmiar drzewa
// Szczyt fizycznie ten sam co przy promieniu 0.30 (0.38 × 0.30 = 0.26 × 0.44);
// zmienia się tylko długość zbocza — łagodnie wchodzi w wodę.
const MOUND_TOP = 0.3;      // jaka część promienia jest płaskim szczytem
const MOUND_STRETCH = 1.0;  // rozciągnięcie wyspy wzdłuż X, 1 = koło
// Woda: poziom liczony od szczytu pagórka, więc zmiana MOUND_H nie zatapia
// wyspy. Rozdzielczość odbicia to osobny render sceny co klatkę — 512 px
// wystarcza, bo i tak rozmywają je zmarszczki.
const WATER_LEVEL = 0.30;   // ile pagórka zostaje nad wodą liczone od dołu
const WATER_RES = 512;
// Falowanie tafli: odbicie jest zniekształcane szumem tego samego rodzaju,
// co powierzchnia bloba – wolne, miękkie garby, nie zmarszczki. Zero
// geometrii: przesuwamy tylko próbkowanie tekstury odbicia.
const WATER_WAVE = {
  amp: 0.012,     // amplituda w jednostkach ekranu (0.01 = subtelnie, 0.03 = sztorm)
  freq: 0.22,     // fal na jednostkę świata; mniej = szersze fale
  speed: 0.12,    // tempo
};
// Góry: walec z teksturą dookoła sceny, u podstawy schowany za wodą.
const MOUNTAIN_H = 3.0;     // wysokość × wysokość drzewa (wersja z teksturą)
const MOUNTAIN_REPEAT = 7;  // ile lustrzanych powtórzeń dookoła (wersja z teksturą)
/**
 * Góry 3D: pierścień z Blendera (public/scene/mountains.glb, promień 1 =
 * horyzont, trzy pasma szczytów). Cieniowanie w kodzie, nie w pliku:
 * kolor z palety, mgła do horyzontu, krawędzie od strony księżyca. Brak
 * pliku = walec z teksturą jak dotąd.
 */
const MOUNTAINS_3D = {
  enabled: true,
  src: '/scene/mountains.glb',
  height: 1.0,       // mnożnik wysokości (1 = jak w pliku)
  rotate: 0.6,       // obrót dookoła (rad) – ustawia, który szczyt stoi za drzewem
  fog: 0.35,         // ile gór tonie w mgle przy horyzoncie (0 = czyste)
  moonRim: 1.2,      // podświetlenie krawędzi od księżyca
  lift: 1.9,         // ogólna jasność (1 = kolory palety bez zmian)
  sky: 0.45,         // ile światła z góry (nieba) łapią szczyty i zbocza
  depth: 0.8,        // rozwarstwienie pasm: bliższe ciemniejsze, dalsze jaśniejsze i w mgle
  moonDip: 0.5,      // o ile obniżyć szczyty w stronę księżyca (0 = bez), żeby nie zasłaniały tarczy
  moonDipWidth: 0.6, // szerokość tego obniżenia (rad)
};
// Chmury: drugi walec za górami, kształt liczony szumem w shaderze.
const CLOUDS = false;       // chmury wyłączone: wchodziły na księżyc, a sufit pod nim ich nie uratował
const CLOUD_H = 3.2;        // wysokość × wysokość drzewa
const CLOUD_COVER = 0.42;   // próg szumu: niżej = więcej chmur
const CLOUD_SOFT = 0.22;    // miękkość krawędzi
const CLOUD_DRIFT = 0.012;  // obrót dookoła, rad/s
const CLOUD_EVOLVE = 0.03;  // jak szybko zmieniają kształt
const CLOUD_OPACITY = 0.85;
// Księżyc: wielka różowa tarcza za górami, świeci na chmury i na wodę.
// Księżyc jedzie z kamerą (zawsze za drzewem), a w kadrze wędruje
// z prawej na lewą w miarę scrolla. Kąty w radianach od osi patrzenia:
// ujemne = prawa strona kadru, dodatnie = lewa.
const MOON_FROM = -0.3;
const MOON_TO = 0.9;
// Pod koniec scrolla księżyc gaśnie – zostaje kadr z koroną i tekstem.
const MOON_FADE_FROM = 0.7;    // progress, od którego księżyc wychodzi z kadru
const MOON_FADE_SPAN = 0.18;   // w jakiej części scrolla trwa wyjście
// Wyjście: tarcza NIE blednie, tylko wznosi się nad górną krawędź kadru.
// Wysokość w ułamku odległości od kamery, bo to daje kąt: 0.75 × dystans to
// ~37° nad poziomem, a górna krawędź kadru przy FOV 45° i kamerze patrzącej
// lekko w górę (ostatni klucz) leży ~30° nad poziomem. Wychodzi z zapasem.
const MOON_EXIT = 0.75;
const MOON_AZIMUTH = Math.PI - 0.5;  // pozycja startowa (nadpisywana w pętli)
const MOON_SIZE = 0.44;        // promień tarczy = MOON_SIZE × wysokość drzewa × 5
const MOON_ELEV = 0.55;        // ile tarczy wystaje ponad szczyty na starcie (0..1)
const MOON_RISE = 0.5;         // o ile średnic wznosi się do końca scrolla
const MOON_RISE_SPAN = 0.7;    // w jakiej części scrolla trwa wznoszenie
const MOON_COLOR = PALETTE.cyan;
const MOON_GLOW = 0.5;         // siła poświaty wokół tarczy
const MOON_GLOW_SPREAD = 4.2;  // zasięg poświaty: mniejsza liczba = szersza (wykładnik exp)
const MOON_DISC = 1.0;         // jasność samej tarczy (1 = pełny kolor motywu)
const MOON_RING = 0.0;         // pierścień przy brzegu tarczy (0 = brak)
/**
 * Blob zamiast tarczy: kula falowana szumem, lakierowana tęczowo – kolor
 * zależy od kąta patrzenia (fresnel) i płynie w czasie przez trzy kolory
 * motywu. Zostaje na miejscu księżyca, ze wszystkim, co z niego korzysta
 * (smuga na wodzie, halo, wędrówka przy scrollu).
 */
const BLOB = {
  enabled: true,
  wobble: 0.16,      // amplituda dużych garbów × promień
  speed: 0.18,       // tempo dużych garbów
  ripple: 0.045,     // amplituda fal na krawędzi × promień
  rippleFreq: 2.2,   // ile fal na obwodzie: mało = nierówna krawędź, dużo = pomarszczona
  rippleSpeed: 0.3,  // tempo drobnych fal
  shift: 0.25,       // tempo przepływu kolorów
  gloss: 1.0,        // siła odblasku
  scale: 1.3,        // × rozmiar księżyca
  // Tarcza księżyca ZA blobem – wystaje zza niego jak w zaćmieniu, więc
  // całość dalej czyta się jako księżyc.
  moonBehind: 0,     // osobna tarcza ZA blobem (0 = bez; struktura jest na samej kuli)
  moonDim: 0.75,     // jasność tej tarczy
  // Struktura księżyca na samej kuli: zdjęcie tarczy rzutowane na bryłę
  // od strony kamery (mapowanie sferyczne po normalnej widoku), więc
  // morza i kratery zawsze patrzą w kadr, a brzeg kuli trafia w brzeg tarczy.
  moonSurface: 0.85, // ile struktury (0 = gładka perła, 1 = pełny księżyc)
  moonContrast: 1.3, // kontrast mórz/kraterów
  // pastele z motywu: róż, brzoskwinia, krem, lawenda (navy rozjaśnione)
  colors: [0xffb3d6, 0xffd4a3, 0xfff1c2, 0xc3c8ff] as [number, number, number, number],
};
const MOUND_BUMP = 0.34;    // ile nierówności (0 = gładka kopuła)

/**
 * Tło ze zdjęcia zamiast proceduralnego nieba, gór, chmur i księżyca.
 * Płaszczyzna zawsze ZA drzewem, zwrócona do kamery – przy pełnej orbicie
 * jedno zdjęcie nie może stać w świecie (kamera obeszłaby je i zobaczyła
 * krawędź), więc jedzie z kamerą jak wcześniej księżyc. Przesuw UV przy
 * scrollu robi za wędrówkę księżyca w lewo. Odbicie w wodzie wychodzi z
 * Reflectora samo. Wyłączone = wraca wersja proceduralna.
 */
const BACKDROP = {
  enabled: false,
  src: '/scene/backdrop.webp',
  aspect: 2.468,     // szerokość / wysokość pliku
  horizon: 0.19,     // gdzie w obrazku (od dołu) jest linia lasu – ląduje na tafli
  moonX: 0.515,      // x księżyca w obrazku (0..1) – dla smugi na wodzie
  drift: 0.16,       // o ile szerokości obrazka przesuwa się tło do końca scrolla
  overscan: 1.18,    // zapas poza kadr: na dryf i na skraje przy obrocie
};

// Tytuł wyłaniający się z wody na starcie; znika przy pierwszym scrollu.
const TITLE_OUT = 0.10;        // progress, przy którym tytuł jest już schowany

/**
 * Tytuł jako obiekt w scenie, nie element DOM.
 *
 * Tylko tak pień może go naprawdę zasłonić: napis stoi za drzewem, nad taflą,
 * a bufor głębokości robi resztę – z korą, gałęziami i płatkami. DOM leżał
 * nad canvasem i żadna maska nie oddawała sylwetki. Bonus: Reflector renderuje
 * scenę drugi raz od spodu, więc odbicie w wodzie wychodzi samo.
 */
const TITLE = {
  width: 1.9,       // szerokość najdłuższej linijki (× rozmiar drzewa); rośnie z trackingiem, bo inaczej litery maleją
  leading: 0.95,    // odstęp między linijkami (× wysokość fontu)
  dist: 0.42,       // jak daleko ZA osią drzewa, w stronę od kamery (× rozmiar drzewa)
  // Głębokość każdej linijki osobno (× rozmiar drzewa, dodatnie = za
  // drzewem, ujemne = przed nim, w stronę kamery). Pozycja i rozmiar w
  // KADRZE zostają takie, jakby wszystkie stały na `dist` – zmienia się
  // tylko to, co je zasłania: PORT chowa się za pień, FOLIO leży na drzewie.
  lineDepth: [0.42, -0.55],
  side: 1.4,        // przesunięcie środka napisu w LEWO kadru (× rozmiar drzewa); kadr i tak go przytnie
  margin: 0.05,     // minimalny odstęp od lewej krawędzi ekranu (ułamek szerokości)
  maxScreen: 0.45,  // napis zajmuje najwyżej tyle szerokości ekranu; węższy ekran = mniejszy napis
  lift: 0.12,       // dolna krawędź napisu względem tafli (× wysokość napisu); ujemne = w wodzie
  // Pion w KADRZE: środek bloku napisu na tej wysokości NDC (0 = środek
  // ekranu, 1 = górna krawędź). null = zostaw na tafli wg `lift`. Z kotwicą
  // do tafli napis siedział wysoko i wędrował z każdą zmianą kadru.
  screenY: 0 as number | null,
  rise: 1500,       // ms wynurzania na starcie
  spread: 0.5,      // start: linijki rozjechane w poziomie (PORT w lewo, FOLIO w prawo; × rozmiar drzewa)
  pause: -450,      // ms przerwy po wynurzeniu, zanim linijki ruszą do siebie; ujemne = zjazd rusza jeszcze w trakcie wynurzania
  gather: 700,      // ms zjeżdżania się w poziomie
  stagger: 160,     // ms opóźnienia zjazdu każdej kolejnej linijki (FOLIO rusza chwilę po PORT)
  overshoot: 1.6,   // przestrzelenie easingu (back-out): 0 = sztywne dociągnięcie, ~1 = wyraźne odbicie
  anticipate: 0.3,  // zamach przed zjazdem: linijki najpierw odjeżdżają o tyle (× rozjazd), potem strzelają do środka
  idle: 0.02,       // kołysanie po dojechaniu (× wysokość linijki); 0 = zamarza
  color: '#ffffff',
  // Poświata: szeroka, słaba i BIAŁA. Kolorowa, ciasna obwódka (poprzednio
  // kolor motywu, blur 0.3em, dwa przebiegi) wyglądała jak text-shadow z
  // 2005 – litery mają świecić same, jak neon w mgle, a nie mieć obrys.
  glow: 'rgba(255, 255, 255, 0.22)',
  glowSize: 0,      // promień rozmycia w em; 0 = bez poświaty
  font: '--font-title',   // zmienna CSS z layout.tsx; zapas: --font-display
  weight: 600,      // Fraunces: 600 – elegancki, nie plakatowy
  tracking: 0.04,   // światło międzyliterowe w em; wersaliki serifu lubią odrobinę
};

/**
 * Warstwy kamery dla trybu fluid. Napis nie może przejść przez postprocessing
 * (smuga by go rozmazała), więc rysujemy go osobno, NA gotowym kadrze – ale
 * wtedy pień musi go zasłaniać na nowo, bo bufor głębokości kadru już nie
 * istnieje. Stąd osobny, tani przebieg samych zasłaniaczy do głębi.
 */
const LAYER_OCCLUDER = 1;   // pień, gałęzie, pagórek: tylko głębia, bez koloru
const LAYER_TITLE = 2;      // napis: rysowany po composite

/**
 * Łamanie tytułu na linijki. Kilka słów – każde w osobnej linii; jedno długie
 * słowo – na pół (PORTFOLIO → PORT / FOLIO).
 */
function titleLines(text: string): string[] {
  const words = text.trim().split(/\s+/);
  if (words.length > 1) return words;
  const word = words[0];
  if (word.length < 7) return [word];
  const cut = Math.floor(word.length / 2);
  return [word.slice(0, cut), word.slice(cut)];
}

/**
 * Napis wypalony na canvasie 2D. Font bierzemy ze zmiennej CSS, bo next/font
 * nadaje mu zahaszowaną nazwę rodziny – "Unbounded" w ctx.font
 * trafiłoby w pustkę i dostalibyśmy Arial.
 */
function titleTexture(text: string, only?: number): { tex: THREE.CanvasTexture; aspect: number; textFrac: number; count: number; widths: number[] } {
  const PX = 256;
  const css = getComputedStyle(document.documentElement);
  const family =
    css.getPropertyValue(TITLE.font).trim() ||
    css.getPropertyValue('--font-display').trim() ||
    'Arial, sans-serif';
  const font = `${TITLE.weight} ${PX}px ${family}`;
  const allLines = titleLines(text.toUpperCase());
  const lines = only === undefined ? allLines : [allLines[only]];
  const LINE_H = PX * TITLE.leading;

  const c = document.createElement('canvas');
  const ctx = c.getContext('2d') as CanvasRenderingContext2D & { letterSpacing?: string };
  const setFont = () => {
    ctx.font = font;
    // starsze Firefoksy nie znają letterSpacing – wtedy po prostu bez trackingu
    ctx.letterSpacing = `${PX * TITLE.tracking}px`;
  };

  setFont();
  const allWidths = allLines.map((l) => ctx.measureText(l).width);
  const widest = Math.max(...allWidths);   // wszystkie linijki w tej samej szerokości canvasu – spójna skala
  const w = Math.ceil(widest + PX * (0.8 + TITLE.glowSize));
  const textH = Math.ceil(LINE_H * (lines.length - 1) + PX * 1.5);
  // Napis nad wodą: zamiast podnosić płaszczyznę, dokładamy pusty pas pod
  // tekstem. Dolna krawędź płaszczyzny zostaje na tafli, więc zatapianie
  // (uSink) dalej ucina napis równo na linii wody, a nie w powietrzu.
  const pad = Math.ceil(textH * Math.max(TITLE.lift, 0));
  const h = textH + pad;
  c.width = w;
  c.height = h;
  setFont();   // zmiana rozmiaru canvasu zeruje cały stan kontekstu

  ctx.textAlign = 'left';   // linijki wyrównane do lewej
  ctx.textBaseline = 'middle';
  ctx.fillStyle = TITLE.color;
  const x = PX * (0.4 + TITLE.glowSize * 0.5);
  const top = textH / 2 - (LINE_H * (lines.length - 1)) / 2;
  // 1. sama poświata: rozmyte litery daleko poza obrys
  ctx.shadowColor = TITLE.glow;
  ctx.shadowBlur = PX * TITLE.glowSize;
  lines.forEach((l, i) => ctx.fillText(l, x, top + i * LINE_H));
  // 2. ostre litery na wierzchu, bez cienia
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  lines.forEach((l, i) => ctx.fillText(l, x, top + i * LINE_H));

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;   // napis stoi pod kątem do kamery, bez tego się rozmywa
  return { tex, aspect: w / h, textFrac: textH / h, count: allLines.length, widths: allWidths };
}

/**
 * Rozciągnięcie drzewa w pionie. Celowo NIE wchodzi do treeHeight ani fitSize:
 * kamera, woda, pagórek i tytuł są liczone względem nich, więc gdyby weszło,
 * kamera odjechałaby proporcjonalnie i drzewo w kadrze wyglądałoby tak samo.
 * Skalujemy sam model, a to, co czyta jego geometrię (kwiaty, światełka,
 * środek korony), dostaje ten sam mnożnik.
 */
const TREE_STRETCH = 1.12;

/**
 * Podpisy przy drzewie, sterowane scrollem. Każdy ma okno [from, to] w
 * progressie: wjeżdża przez CAPTION_FADE na początku i gaśnie przez
 * CAPTION_FADE przed końcem. Treść siedzi w JSX (żeby dało się dać markup
 * i kiedyś tłumaczenie) – tu tylko kiedy i po której stronie.
 *
 * Pierwszy zaczyna zaraz po TITLE_OUT (tytuł już pod wodą), ostatni kończy
 * przed COPY_FROM (blok końcowy po przekadrowaniu).
 */
const CAPTION_FADE = 0.05;
const CAPTIONS = [
  { from: 0.12, to: 0.36 },   // lewa: powitanie
  { from: 0.40, to: 0.64 },   // prawa: zaproszenie
];

/**
 * Ogon toru: po przekadrowaniu kamera schodzi do tafli na zbliżenie płatka.
 *
 * TAIL to ułamek CAŁEGO scrolla sekcji zarezerwowany na ten zjazd. Reszta osi
 * czasu – KEYS, tytuł, podpisy, blok końcowy, księżyc, motyle – dostaje
 * progress przeskalowany tak, że kończy się na 1 dokładnie tam, gdzie zaczyna
 * się ogon. Dzięki temu żadnej z tamtych liczb nie trzeba było ruszać, a
 * sekcja urosła o tyle samo (420vh → 540vh), więc tempo scrolla jest to samo.
 */
const TAIL = 0.22;
const HERO_PETAL = {
  azimuth: Math.PI * 0.25,  // kąt na tafli; ten sam, z którego patrzy ostatni klucz
  offshore: 0.45,           // odległość od brzegu wyspy (× rozmiar drzewa)
  size: 2.2,                // × rozmiar zwykłego płatka
  tilt: 0.16,               // uniesienie płatka ku kamerze, w radianach od pionu; 0.6 było pod płaską kartę – płatek 3D ma własne wygięcie i przy 0.6 stał dęba
  camDist: 2.4,             // odległość kamery od płatka (× jego rozmiar)
  camHeight: 0.55,          // wysokość kamery nad taflą (× rozmiar płatka)
  swing: 0.5,               // kamera odchylona od linii płatek–drzewo, w radianach
  shiftX: 0.55,             // płatek w kadrze: 0 = środek, 1 = przy prawej krawędzi
  bob: 0.12,                // amplituda kołysania (× rozmiar płatka)
  /**
   * Grupa. Pierwszy to ten, na który patrzy kamera. Przesunięcia w rozmiarach
   * głównego płatka: dx w bok (+ = w prawo patrząc od drzewa), dz od drzewa
   * (+ = bliżej kamery). phase rozjeżdża kołysanie, żeby nie falowały chórem.
   */
  group: [
    { dx: 0.0,  dz: 0.0,  size: 1.0,  tilt: 1.0,  phase: 0.0 },
    // Oba w lewo od głównego: on siedzi przy prawej krawędzi przez shiftX,
    // więc dodatnie dx wypada poza kadr. Różne dz = różne odległości od
    // kamery, żeby nie stały w jednym rzędzie.
    { dx: -1.5, dz: -0.7, size: 0.75, tilt: 0.8,  phase: 2.1 },
    { dx: -2.6, dz: 0.4,  size: 0.6,  tilt: 1.15, phase: 4.0 },
  ],
};

/**
 * Zanurzenie: za końcem sekcji sceny (overscroll) kamera schodzi z pozycji
 * przy płatkach pod taflę. Pod wodą: mgła (FogExp2) na materiałach sceny,
 * niebo zamienione na toń z poświatą u góry, tint i winieta w composite.
 */
const DIVE = {
  screens: 1.6,   // ile ekranów scrolla za sekcją trwa zejście
  depth: 0.22,    // jak głęboko pod taflę (× rozmiar drzewa)
  murk: 1.4,      // gęstość mgły pod wodą (÷ rozmiar drzewa → density FogExp2)
  cross: 1.0,     // grubość przejścia pod taflą (× rozmiar płatka): tint, mgła
                  // i toń dochodzą do pełni dopiero tyle poniżej powierzchni.
                  // Przy 0.15 wszystko wskakiwało w dwie klatki – czkawka.
  petalsOut: 0.4, // w jakiej części zejścia płatki z pierwszego planu znikają (0 = od razu)
};

const COPY_FROM = 0.72;   // od którego progressu wchodzi tekst
const COPY_SPAN = 0.18;

/**
 * Smuga za kursorem – uproszczona wersja efektu z leoparpeix.com.
 *
 * Tam siedzi pełna symulacja Naviera-Stokesa (adwekcja → dywergencja →
 * iteracje ciśnienia). Tutaj jest flowmap: mysz maluje plamę prędkości
 * w jedną teksturę, tekstura wygasa co klatkę, a jej wartości przesuwają
 * UV gotowego kadru. Jeden pass zamiast dwudziestu kilku.
 *
 * Czego flowmap NIE ma: wirów i zawijasów. Płyn ma je stąd, że pole
 * prędkości oddziałuje samo na siebie. Tu smuga tylko płynie i gaśnie.
 */
const FLUID = {
  size: 256,          // rozdzielczość pola przepływu (i tak jest rozmyte – nie musi być duża)
  dissipation: 0.94,  // ile smugi zostaje z poprzedniej klatki: 0.9 = krótka, 0.98 = leniwa
  falloff: 0.22,      // promień plamy malowanej przez kursor, w UV
  // Uwaga na kumulację: pole to flow = flow*dissipation + nowa plama, więc
  // przy ciągłym ruchu ustala się na ok. 1/(1-dissipation) = 17x tego, co
  // wstrzykujemy. Pierwsza wersja miała gain 14, czyli realnie ~230x – obraz
  // wyjeżdżał pół ekranu w bok i nie dało się tego odczytać jako smugi.
  gain: 2.5,          // ile prędkości myszy wchodzi w pole
  clamp: 1.2,         // twardy sufit na długość wektora – bez tego pole rośnie bez końca
  strength: 0.16,     // jak mocno pole przesuwa obraz
  split: 0.8,         // rozjechanie kanałów RGB na krawędziach smugi
  ink: 0.5,           // rozjaśnienie wzdłuż smugi (patrz komentarz w COMPOSITE_FRAG)
};

/** Wspólny vertex shader dla wszystkich passów pełnoekranowych. */
const QUAD_VERT = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }`;

/** Ping-pong: poprzednia klatka razy dissipation + nowa plama pod kursorem. */
const FLOW_FRAG = `
  uniform sampler2D tPrev;
  uniform vec2 uMouse;
  uniform vec2 uVelocity;
  uniform float uAspect;
  uniform float uFalloff;
  uniform float uDissipation;
  uniform float uClamp;
  varying vec2 vUv;
  void main() {
    vec2 flow = texture2D(tPrev, vUv).xy * uDissipation;
    vec2 d = vUv - uMouse;
    d.x *= uAspect;                                   // bez tego plama jest owalna
    float blob = smoothstep(uFalloff, 0.0, length(d));
    flow += uVelocity * blob;
    // sufit na długość wektora, nie na składowe – clamp per-oś wykrzywiałby
    // kierunek smugi po skosie
    float len = length(flow);
    if (len > uClamp) flow *= uClamp / len;
    gl_FragColor = vec4(flow, 0.0, 1.0);
  }`;

/** Kadr sceny próbkowany z UV przesuniętym o pole przepływu. */
const COMPOSITE_FRAG = `
  uniform sampler2D tScene;
  uniform sampler2D tFlow;
  uniform float uStrength;
  uniform float uSplit;
  uniform float uInk;
  uniform float uLine;   // linia wody w kadrze (0 = dół, 1 = góra); <0 = brak
  uniform float uTime;
  varying vec2 vUv;

  // Falująca linia wody. Ta sama formuła w shaderze nieba – muszą się
  // pokrywać co do piksela.
  float waterline(vec2 uv, float base, float t) {
    return base
      + 0.012 * sin(uv.x * 18.0 + t * 2.1)
      + 0.006 * sin(uv.x * 43.0 - t * 3.3);
  }

  void main() {
    // ── linia wody: wjeżdża od dołu kadru do góry, pod nią jesteśmy pod wodą
    float line = waterline(vUv, uLine, uTime);
    float under = smoothstep(line + 0.003, line - 0.003, vUv.y);

    // ── smuga od kursora + refrakcja pod wodą (obraz lekko drży)
    vec2 flow = texture2D(tFlow, vUv).xy;
    vec2 off = flow * uStrength;
    off += vec2(sin(vUv.y * 26.0 + uTime * 1.6), cos(vUv.x * 22.0 + uTime * 1.2)) * 0.0035 * under;
    float k = length(flow) * uSplit;
    float r = texture2D(tScene, vUv + off * (1.0 + k)).r;
    vec4  g = texture2D(tScene, vUv + off);
    float b = texture2D(tScene, vUv + off * (1.0 - k)).b;
    vec3 col = vec3(r, g.g, b);
    col += vec3(0.34, 0.20, 0.46) * smoothstep(0.0, 1.0, length(flow)) * uInk;

    // ── pod linią: chłodniejszy tint, winieta, smugi światła z góry
    vec3 tinted = col * vec3(0.62, 0.66, 0.95);
    float vig = 1.0 - 0.55 * smoothstep(0.35, 1.0, length(vUv - 0.5) * 1.6);
    float rays = pow(max(0.0, sin(vUv.x * 9.0 + vUv.y * 2.0 + uTime * 0.35)), 8.0)
               + 0.7 * pow(max(0.0, sin(vUv.x * 14.0 - vUv.y * 3.0 - uTime * 0.27 + 1.7)), 10.0);
    rays *= smoothstep(0.1, 0.9, vUv.y);   // z góry, gasną ku dołowi
    vec3 wet = tinted * vig + vec3(0.55, 0.45, 0.8) * rays * 0.07;
    col = mix(col, wet, under);

    // ── menisk: jasna kreska na samej linii, tylko gdy linia jest w kadrze
    float inFrame = step(-0.05, uLine) * step(uLine, 1.05);
    float edge = exp(-abs(vUv.y - line) * 260.0);
    col += vec3(0.85, 0.9, 1.0) * edge * 0.45 * inFrame;

    // ── "łyk": krótkie przyciemnienie, gdy linia jest w połowie kadru
    col *= 1.0 - 0.2 * sin(clamp(uLine, 0.0, 1.0) * 3.14159);

    gl_FragColor = vec4(col, g.a);
  }`;

/**
 * Niebo przeniesione z CSS-a do sceny.
 *
 * Musi tu być: postprocessing zniekształca wyłącznie to, co jest w WebGL.
 * Gradient na .section leży POD canvasem, shader go nie widzi – zostałby
 * nieruchomy, a falowałoby samo drzewo. Liczby 420/100 to wysokość sekcji
 * i okna z TreeScene.module.css; zmienisz tam – zmień i tutaj.
 */
/**
 * Przystanki nieba. Kolory NIE są tu wpisane – czytamy je ze zmiennych CSS,
 * żeby paleta miała jedno źródło prawdy w globals.scss. Fallback jest na
 * wypadek literówki w nazwie zmiennej: lepiej pokazać stary kolor niż czerń.
 *
 * Pozycje (`at`) odpowiadają przystankom linear-gradient w
 * TreeScene.module.css – tego akurat nie da się odczytać z CSS-u sensownie,
 * więc przy zmianie gradientu trzeba poprawić oba miejsca.
 */
const SKY = [
  { css: '--night', at: 0.0, fallback: '#000000' },
  { css: '--bg-dark', at: 0.2, fallback: '#04060f' },
  { css: '--bg-blue-dark', at: 0.46, fallback: '#07233a' },
  { css: '--purple-dark', at: 0.68, fallback: '#2a0a2e' },
  { css: '--purple', at: 0.86, fallback: '#5c1050' },
  { css: '--pink-purple', at: 1.0, fallback: '#b0206e' },
];

/**
 * Hex → 0..1, ręcznie. THREE.Color odpada: jego konstruktor przepuszcza
 * kolor przez ColorManagement i zwraca wartości liniowe, a shader nieba
 * pisze prosto do targetu w sRGB. Wyszłoby wyraźnie za ciemne.
 */
function cssColor(name: string, fallback: string): THREE.Vector3 {
  const raw = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  const m = /^#?([0-9a-f]{6})$/i.exec(raw || fallback);
  const n = parseInt(m ? m[1] : fallback.slice(1), 16);
  return new THREE.Vector3(
    ((n >> 16) & 255) / 255,
    ((n >> 8) & 255) / 255,
    (n & 255) / 255
  );
}

const SKY_FRAG = `
  uniform vec3 uSky[6];
  uniform float uStop[6];
  uniform float uScroll;
  uniform float uViewport;   // jaka część gradientu mieści się w oknie
  uniform float uSub;        // 0 = nad wodą, 1 = pod
  uniform float uHorizon;    // linia horyzontu w kadrze (0 = dół, 1 = góra)
  uniform float uHide;       // 1 = tafla schowana: pod horyzontem ma być toń
  uniform float uLine;       // linia wody w kadrze – ta sama co w composite
  uniform float uTime;
  varying vec2 vUv;

  float waterline(vec2 uv, float base, float t) {
    return base
      + 0.012 * sin(uv.x * 18.0 + t * 2.1)
      + 0.006 * sin(uv.x * 43.0 - t * 3.3);
  }

  void main() {
    // Wycinek gradientu widoczny przez sticky stage. Liczony z realnej
    // wysokości sekcji, więc zmiana 420vh w CSS nie rozjeżdża nieba.
    float t = uScroll * (1.0 - uViewport) + (1.0 - vUv.y) * uViewport;
    vec3 c = uSky[0];
    for (int i = 1; i < 6; i++) {
      c = mix(c, uSky[i], smoothstep(uStop[i - 1], uStop[i], t));
    }
    // Toń: ciemna, z poświatą u góry kadru – tam jest tafla, przez którą
    // przebija różowe niebo (uSky[5] przygaszone). Kamera patrzy poziomo,
    // więc "góra kadru" = "w stronę powierzchni".
    vec3 deep = uSky[0] * 0.8;
    vec3 glow = uSky[5] * 0.45;
    vec3 water = mix(deep, glow, pow(vUv.y, 2.2));
    // Pod horyzontem toń wchodzi już wtedy, gdy tafla i Reflector gasną
    // (tuż przed przejściem kamery) – inaczej przez te klatki widać przez
    // dziurę po wodzie jasne niebo. Po zanurzeniu uSub kryje cały kadr.
    float belowH = smoothstep(uHorizon + 0.006, uHorizon - 0.02, vUv.y);
    // Pod linią wody z composite niebo też jest tonią – inaczej przez
    // przezroczyste miejsca prześwitywałoby różowe niebo pod wodą.
    float line = waterline(vUv, uLine, uTime);
    float underLine = smoothstep(line + 0.003, line - 0.003, vUv.y);
    c = mix(c, water, max(max(uSub, belowH * uHide), underLine));
    gl_FragColor = vec4(c, 1.0);
  }`;

function sampleKeys(p: number) {
  let a = KEYS[0];
  let b = KEYS[KEYS.length - 1];
  for (let i = 0; i < KEYS.length - 1; i++) {
    if (p >= KEYS[i].at && p <= KEYS[i + 1].at) {
      a = KEYS[i];
      b = KEYS[i + 1];
      break;
    }
  }
  const span = b.at - a.at || 1;
  const t = Math.min(Math.max((p - a.at) / span, 0), 1);
  // smoothstep – liniowa interpolacja widocznie szarpie na granicach kluczy
  const e = t * t * (3 - 2 * t);
  const mix = (x: number, y: number) => x + (y - x) * e;
  return {
    angle: mix(a.angle, b.angle),
    radius: mix(a.radius, b.radius),
    height: mix(a.height, b.height),
    look: mix(a.look, b.look),
    shiftX: mix(a.shiftX, b.shiftX),
  };
}

/** Miękka kropka jako tekstura – to ona robi „świecenie", nie bloom. */
/**
 * Tekstura płatka z modelu to ATLAS: oprócz płatka (prawa część) ma brązową
 * strzałkę (lewa kolumna) i dwa kwadraty (lewy dolny róg). Każdy płatek w
 * scenie to kwadratowy quad z całą teksturą, więc bez tego rysowałby też
 * te śmieci – w koronie giną w tłumie, przy kamerze widać je gołym okiem.
 *
 * Regiony w ułamkach rozmiaru obrazka (0..1, y od góry), żeby nie zależeć
 * od rozdzielczości pliku. Dobrane pod obecny atlas; podmienisz teksturę –
 * sprawdź, czy dalej pasują.
 */
const PETAL_ATLAS_JUNK: Array<[number, number, number, number]> = [
  // Zmierzone na alfie pliku: płatek x 0.418–0.949, y 0.047–0.797;
  // strzałka x 0.004–0.375; mały kwadrat x 0.379–0.414, y 0.746–0.777;
  // rdzawy kwadrat x 0.379–0.527, y 0.805–0.949.
  [0.0, 0.0, 0.416, 1.0],   // strzałka i mały kwadrat: wszystko na lewo od płatka
  [0.0, 0.8, 0.62, 1.0],    // rdzawy kwadrat: wszystko poniżej płatka
];

function cleanPetalMap(src: THREE.Texture): THREE.Texture {
  const img = src.image as { width: number; height: number } | undefined;
  if (!img?.width || !img?.height) return src;
  const cv = document.createElement('canvas');
  cv.width = img.width;
  cv.height = img.height;
  const ctx = cv.getContext('2d');
  if (!ctx) return src;
  ctx.drawImage(src.image as CanvasImageSource, 0, 0);
  for (const [x0, y0, x1, y1] of PETAL_ATLAS_JUNK) {
    ctx.clearRect(x0 * cv.width, y0 * cv.height, (x1 - x0) * cv.width, (y1 - y0) * cv.height);
  }
  const t = new THREE.CanvasTexture(cv);
  // glTF trzyma tekstury bez odwracania Y (flipY=false); CanvasTexture
  // domyślnie odwraca – bez skopiowania UV rozjechałyby się w pionie.
  t.flipY = src.flipY;
  t.colorSpace = src.colorSpace;
  t.wrapS = src.wrapS;
  t.wrapT = src.wrapT;
  t.anisotropy = src.anisotropy;
  return t;
}

function glowTexture() {
  const S = 64;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  // cyjan: na różowej koronie świeci, różowe punkty ginęły w płatkach
  g.addColorStop(0.0, 'rgba(255,255,255,1)');
  g.addColorStop(0.25, `rgba(${rgb(PALETTE.cyanSoft)},0.85)`);
  g.addColorStop(0.55, `rgba(${rgb(PALETTE.cyan)},0.3)`);
  g.addColorStop(1.0, `rgba(${rgb(PALETTE.cyan)},0)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}


/** Czteroramienna gwiazdka: jasny rdzeń i dwa cienkie, długie promienie. */
function starTexture() {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.globalCompositeOperation = 'lighter';
  const core = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S * 0.18);
  core.addColorStop(0.0, 'rgba(255,255,255,1)');
  core.addColorStop(0.35, 'rgba(200,215,255,0.8)');
  core.addColorStop(1.0, 'rgba(120,150,255,0)');
  ctx.fillStyle = core;
  ctx.fillRect(0, 0, S, S);
  // promienie: wąskie w środku, gasnące ku końcom
  for (const rot of [0, Math.PI / 2]) {
    ctx.save();
    ctx.translate(S / 2, S / 2);
    ctx.rotate(rot);
    const g = ctx.createLinearGradient(-S / 2, 0, S / 2, 0);
    g.addColorStop(0.0, 'rgba(160,190,255,0)');
    g.addColorStop(0.5, 'rgba(240,245,255,0.95)');
    g.addColorStop(1.0, 'rgba(160,190,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(-S / 2, 0);
    ctx.quadraticCurveTo(0, -S * 0.045, S / 2, 0);
    ctx.quadraticCurveTo(0, S * 0.045, -S / 2, 0);
    ctx.fill();
    ctx.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}


/**
 * Drzewo stylizowane (kierunek "Kung Fu Panda"): zamiast skanu z Blendera –
 * pień i gałęzie generowane w kodzie z krzywych. Gruby, esowaty pień
 * przechylony w jedną stronę, kilka długich konarów rozłożonych płasko jak
 * parasol, z których najdłuższe idą w stronę przechyłu. Z tego wychodzą
 * wierzchołki do sadzenia obłoków i kwiatów (spots) oraz końcówki gałęzi
 * (tips, światełka) – reszta sceny nie wie, że to nie glb.
 */
const TREE_STYLIZED = {
  enabled: true,
  height: 10,          // wysokość pnia z konarami (jednostki sceny; model miał ~10)
  trunkR: 0.62,        // promień pnia u podstawy
  lean: -1.0,          // przechył czubka pnia w x (ujemne = w lewo kadru na starcie)
  branches: 7,         // ile konarów
  reach: 1.0,          // długość najdłuższego konaru × wysokość
  flat: 1.05,          // wysokość końców konarów × wysokość: niska = płaski parasol
  lowLimb: 0.85,       // długość niskiego konaru w stronę przechyłu × wysokość (0 = bez)
  lowLimbAt: 0.58,     // skąd z pnia wychodzi niski konar (0..1 długości pnia)
  top: 3,              // ile konarów idzie z czubka w górę (żeby na górze nie było łyso)
  gnarl: 0.14,         // sękatość (falowanie promienia wzdłuż pnia)
  bark: 0xb88a68,      // kolor kory (mnożony potem przez BARK_DARKEN)
  rim: 0.1,            // obwódka na pniu i konarach (żeby sękatość była widoczna na ciemnym tle)
  seed: 7,
};
function buildStylizedTree() {
  const H = TREE_STYLIZED.height;
  let seed = TREE_STYLIZED.seed;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // rampa toon: 3 progi – cień, półcień, światło
  const ramp = new THREE.DataTexture(new Uint8Array([110, 110, 110, 255, 175, 175, 175, 255, 240, 240, 240, 255]), 3, 1);
  ramp.minFilter = ramp.magFilter = THREE.NearestFilter;
  ramp.needsUpdate = true;
  const trunkMat = new THREE.MeshToonMaterial({ name: 'trunk', color: TREE_STYLIZED.bark, gradientMap: ramp });
  const branchMat = new THREE.MeshToonMaterial({ name: 'branch', color: TREE_STYLIZED.bark, gradientMap: ramp });
  // Rim: cienka jasna obwódka na krawędzi sylwetki – pień bez niej tonie
  // w tle jako czarna plama, z nią widać sęki i kształt.
  for (const m of [trunkMat, branchMat]) {
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uRimK = { value: TREE_STYLIZED.rim };
      shader.uniforms.uRimC = { value: new THREE.Color(PALETTE.cyanSoft) };   // ciepła (kolor światła), nie róż – róż robił z pnia magentę
      shader.fragmentShader = 'uniform float uRimK;\nuniform vec3 uRimC;\n' + shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `{
          float rimF = pow(1.0 - max(dot(normalize(vNormal), normalize(vViewPosition)), 0.0), 3.0);
          outgoingLight += uRimC * rimF * uRimK;
        }
        #include <opaque_fragment>`);
    };
  }
  const group = new THREE.Group();
  const tips: number[][] = [];
  const canopy: number[] = [];   // punkty na końcówkach gałęzi: tu rosną obłoki
  const caps: number[] = [];     // same końce gałęzi: dostają obłoki na pewno, bez losowania
  const sample = (curve: THREE.Curve<THREE.Vector3>, from: number, n: number) => {
    const p = new THREE.Vector3();
    for (let i = 0; i < n; i++) { curve.getPointAt(from + (1 - from) * (i / Math.max(n - 1, 1)), p); canopy.push(p.x, p.y, p.z); }
    // końcówka dostaje drugą porcję punktów (ostatnie 25 % długości, 2× gęściej)
    // – bez tego czubki gałęzi wystają łyso poza kępy
    const extra = Math.max(3, Math.round(n * 0.6));
    for (let i = 0; i < extra; i++) { curve.getPointAt(0.75 + 0.25 * (i / Math.max(extra - 1, 1)), p); canopy.push(p.x, p.y, p.z); }
    curve.getPointAt(1, p);
    for (let i = 0; i < 3; i++) canopy.push(p.x, p.y, p.z);   // sam koniec ×3
    caps.push(p.x, p.y, p.z);
    curve.getPointAt(0.9, p); caps.push(p.x, p.y, p.z);
  };

  /** Rura o zmiennym promieniu wzdłuż krzywej, z sękami. */
  const tube = (pts: THREE.Vector3[], r0: number, r1: number, segs: number, radial: number, gnarl: number, mat: THREE.Material, name: string) => {
    const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
    const frames = curve.computeFrenetFrames(segs, false);
    const pos: number[] = [], idx: number[] = [];
    const p = new THREE.Vector3(), n = new THREE.Vector3();
    const ph = rnd() * 10;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      curve.getPointAt(t, p);
      const base = r0 + (r1 - r0) * Math.pow(t, 0.75);
      for (let j = 0; j < radial; j++) {
        const a = (j / radial) * Math.PI * 2;
        // sęki: promień faluje wzdłuż i dookoła, mocniej przy podstawie
        const g = 1 + gnarl * (1 - t * 0.6) * (0.5 * Math.sin(t * 19 + ph + a * 2) + 0.5 * Math.sin(t * 7.3 + a * 3 + ph * 2));
        n.copy(frames.normals[i]).multiplyScalar(Math.cos(a)).addScaledVector(frames.binormals[i], Math.sin(a));
        pos.push(p.x + n.x * base * g, p.y + n.y * base * g, p.z + n.z * base * g);
      }
    }
    for (let i = 0; i < segs; i++) for (let j = 0; j < radial; j++) {
      const a = i * radial + j, b = i * radial + (j + 1) % radial, c = (i + 1) * radial + j, d = (i + 1) * radial + (j + 1) % radial;
      idx.push(a, c, b, b, c, d);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    // gałązki służą tylko jako szkielet pod obłoki – rysowane wystawały
    // z korony jak druciki, więc ich nie renderujemy
    if (name === 'branch_twig') mesh.visible = false;
    group.add(mesh);
    return curve;
  };

  // Pień: esowaty, u góry przechylony w stronę `lean`.
  const L = TREE_STYLIZED.lean;
  const trunkPts = [
    new THREE.Vector3(0, -0.4, 0),
    new THREE.Vector3(0.05 * -L, 0.12 * H, 0.02 * H),
    new THREE.Vector3(0.18 * -L, 0.26 * H, -0.03 * H),
    new THREE.Vector3(0.08 * L, 0.40 * H, 0.03 * H),
    new THREE.Vector3(0.35 * L, 0.52 * H, 0.0),
    new THREE.Vector3(0.75 * L, 0.62 * H, -0.02 * H),
    new THREE.Vector3(1.25 * L, 0.70 * H, 0.0),
  ];
  const trunk = tube(trunkPts, TREE_STYLIZED.trunkR * 1.3, TREE_STYLIZED.trunkR * 0.3, 40, 14, TREE_STYLIZED.gnarl, trunkMat, 'trunk');
  // korzenie: krótkie rury rozchodzące się od podstawy
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2 + rnd() * 0.6;
    const len = H * (0.08 + rnd() * 0.06);
    tube([
      new THREE.Vector3(0, 0.25, 0),
      new THREE.Vector3(Math.cos(a) * len * 0.5, 0.05, Math.sin(a) * len * 0.5),
      new THREE.Vector3(Math.cos(a) * len, -0.35, Math.sin(a) * len),
    ], TREE_STYLIZED.trunkR * 0.55, 0.04, 8, 8, 0.1, trunkMat, 'trunk_root');
  }

  // Konary: z górnej części pnia, rozłożone dookoła z przewagą strony
  // przechyłu; najpierw w górę, potem płasko – końce na podobnej wysokości.
  const up = new THREE.Vector3(0, 1, 0);
  const nB = TREE_STYLIZED.branches;
  for (let k = 0; k < nB; k++) {
    const t0 = 0.62 + 0.36 * (k / (nB - 1)) + (rnd() - 0.5) * 0.05;
    const start = trunk.getPointAt(Math.min(t0, 1));
    const az = (k / nB) * Math.PI * 2 + (rnd() - 0.5) * 0.7;
    const dir = new THREE.Vector3(Math.cos(az), 0, Math.sin(az));
    // dłuższe w stronę przechyłu, krótsze po przeciwnej
    const toward = Math.max(0, dir.x * Math.sign(L)) ;
    const len = H * TREE_STYLIZED.reach * (0.6 + 0.4 * toward) * (0.85 + rnd() * 0.3);
    const endY = H * TREE_STYLIZED.flat * (0.9 + rnd() * 0.15);
    const rise = endY - start.y;
    const pts = [
      start.clone(),
      start.clone().addScaledVector(dir, len * 0.3).addScaledVector(up, rise * 0.55 + len * 0.05),
      start.clone().addScaledVector(dir, len * 0.65).addScaledVector(up, rise * 0.95),
      start.clone().addScaledVector(dir, len).addScaledVector(up, rise * 0.9),
    ];
    const r0 = (TREE_STYLIZED.trunkR * 0.3 + (TREE_STYLIZED.trunkR * 1.3 - TREE_STYLIZED.trunkR * 0.3) * (1 - t0)) * 0.6;
    const br = tube(pts, r0, 0.05, 26, 10, TREE_STYLIZED.gnarl * 0.7, branchMat, 'branch');
    tips.push([pts[3].x, pts[3].y, pts[3].z]);
    sample(br, 0.35, 16);
    // odgałęzienia: 3 na konar, w bok i lekko w górę, potem płasko
    for (let m = 0; m < 3; m++) {
      const tt = 0.4 + 0.25 * m + (rnd() - 0.5) * 0.1;
      const s0 = br.getPointAt(Math.min(tt, 0.95));
      const tan = br.getTangentAt(Math.min(tt, 0.95)); tan.y = 0; tan.normalize();
      const side = (m % 2 ? 1 : -1) * (0.5 + rnd() * 0.6);
      const d2 = tan.clone().applyAxisAngle(up, side).normalize();
      const l2 = len * (0.24 + rnd() * 0.16);
      const p2 = [
        s0.clone(),
        s0.clone().addScaledVector(d2, l2 * 0.45).addScaledVector(up, l2 * 0.28),
        s0.clone().addScaledVector(d2, l2).addScaledVector(up, l2 * 0.18),
      ];
      const sub = tube(p2, r0 * (0.55 - 0.1 * m), 0.03, 14, 8, 0.1, branchMat, 'branch_sub');
      tips.push([p2[2].x, p2[2].y, p2[2].z]);
      sample(sub, 0.2, 10);
      { const q = new THREE.Vector3(); for (let i = 0; i < 3; i++) { sub.getPointAt(0.55 + 0.15 * i, q); caps.push(q.x, q.y, q.z); } }
      // gałązki: dwie, krótkie – dają gęstość punktów pod obłoki
      for (let q = 0; q < 2; q++) {
        const s1 = p2[1].clone().lerp(p2[2], 0.3 + 0.5 * q);
        const d3 = d2.clone().applyAxisAngle(up, (rnd() - 0.5) * 1.6).normalize();
        const l3 = l2 * (0.22 + rnd() * 0.18);
        const p3 = [s1.clone(), s1.clone().addScaledVector(d3, l3 * 0.5).addScaledVector(up, l3 * 0.4), s1.clone().addScaledVector(d3, l3).addScaledVector(up, l3 * 0.25)];
        const twig = tube(p3, 0.05, 0.02, 8, 6, 0, branchMat, 'branch_twig');
        tips.push([p3[2].x, p3[2].y, p3[2].z]);
        sample(twig, 0.0, 6);
        { const q = new THREE.Vector3(); for (let i = 1; i <= 4; i++) { twig.getPointAt(i / 5, q); caps.push(q.x, q.y, q.z); } }   // cała gałązka w obłokach
      }
    }
  }
  // Czubek: kilka konarów w górę i na boki z końcówki pnia, żeby korona
  // miała kopułę, a nie dziurę nad pniem.
  for (let k = 0; k < TREE_STYLIZED.top; k++) {
    const start = trunk.getPointAt(0.97);
    const az = (k / TREE_STYLIZED.top) * Math.PI * 2 + rnd() * 1.0;
    const dir = new THREE.Vector3(Math.cos(az), 0, Math.sin(az));
    const len = H * (0.28 + rnd() * 0.12);
    const pts = [
      start.clone(),
      start.clone().addScaledVector(dir, len * 0.25).addScaledVector(up, len * 0.6),
      start.clone().addScaledVector(dir, len * 0.6).addScaledVector(up, len * 0.95),
      start.clone().addScaledVector(dir, len).addScaledVector(up, len * 1.05),
    ];
    const tb = tube(pts, TREE_STYLIZED.trunkR * 0.28, 0.04, 16, 8, 0.1, branchMat, 'branch_top');
    tips.push([pts[3].x, pts[3].y, pts[3].z]);
    sample(tb, 0.3, 8);
    const s0 = tb.getPointAt(0.6);
    const d2 = dir.clone().applyAxisAngle(up, (k % 2 ? 1 : -1) * 0.9);
    const l2 = len * 0.5;
    const p2 = [s0.clone(), s0.clone().addScaledVector(d2, l2 * 0.5).addScaledVector(up, l2 * 0.5), s0.clone().addScaledVector(d2, l2).addScaledVector(up, l2 * 0.6)];
    const sub = tube(p2, 0.07, 0.03, 10, 6, 0, branchMat, 'branch_sub');
    tips.push([p2[2].x, p2[2].y, p2[2].z]);
    sample(sub, 0.2, 6);
  }
  sample(trunk, 0.94, 4);

  // Niski, długi konar w stronę przechyłu – wychodzi z pnia w połowie
  // wysokości, lekko w górę, potem opada i idzie płasko daleko w bok.
  {
    const start = trunk.getPointAt(TREE_STYLIZED.lowLimbAt);
    const dir = new THREE.Vector3(Math.sign(L) || -1, 0, 0.18).normalize();
    const len = H * TREE_STYLIZED.lowLimb;
    const pts = [
      start.clone(),
      start.clone().addScaledVector(dir, len * 0.2).addScaledVector(up, H * 0.08),
      start.clone().addScaledVector(dir, len * 0.5).addScaledVector(up, H * 0.11),
      start.clone().addScaledVector(dir, len * 0.8).addScaledVector(up, H * 0.1),
      start.clone().addScaledVector(dir, len).addScaledVector(up, H * 0.13),
    ];
    const r0 = TREE_STYLIZED.trunkR * 0.5;
    const limb = tube(pts, r0, 0.05, 30, 10, TREE_STYLIZED.gnarl * 0.6, branchMat, 'branch_low');
    tips.push([pts[4].x, pts[4].y, pts[4].z]);
    sample(limb, 0.35, 18);
    for (let m = 0; m < 4; m++) {
      const tt = 0.45 + 0.17 * m;
      const s0 = limb.getPointAt(tt);
      const tan = limb.getTangentAt(tt); tan.y = 0; tan.normalize();
      const d2 = tan.clone().applyAxisAngle(up, (m % 2 ? 1 : -1) * (0.6 + rnd() * 0.5)).normalize();
      const l2 = len * (0.2 + rnd() * 0.12);
      const p2 = [s0.clone(), s0.clone().addScaledVector(d2, l2 * 0.5).addScaledVector(up, l2 * 0.45), s0.clone().addScaledVector(d2, l2).addScaledVector(up, l2 * 0.35)];
      const sub = tube(p2, r0 * 0.45, 0.03, 12, 8, 0.1, branchMat, 'branch_sub');
      tips.push([p2[2].x, p2[2].y, p2[2].z]);
      sample(sub, 0.3, 7);
    }
  }
  return { scene: group, tips, height: H, canopy, caps };
}

/** Motyl z dwóch par skrzydeł, miękkie krawędzie – pod additive świeci sam. */
function butterflyTexture() {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.globalCompositeOperation = 'lighter';
  const wing = (cx: number, cy: number, rx: number, ry: number) => {
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(rx, ry));
    g.addColorStop(0.0, 'rgba(255,255,255,1)');
    g.addColorStop(0.45, 'rgba(255,255,255,0.75)');
    g.addColorStop(0.8, 'rgba(255,255,255,0.22)');
    g.addColorStop(1.0, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
  };
  for (const side of [-1, 1]) {
    wing(S / 2 + side * 30, 50, 27, 23);   // przednie
    wing(S / 2 + side * 21, 84, 18, 17);   // tylne
  }
  // Żyłki: wycinane z poświaty (destination-out), rozchodzą się z nasady
  // skrzydła. Bez nich skrzydło to jednolita plama i nie ma skali.
  ctx.globalCompositeOperation = 'destination-out';
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = 'rgba(0,0,0,0.45)';
  for (const side of [-1, 1]) {
    const vein = (x0: number, y0: number, x1: number, y1: number, bend: number) => {
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo((x0 + x1) / 2, (y0 + y1) / 2 + bend, x1, y1);
      ctx.stroke();
    };
    for (let k = 0; k < 5; k++) {                       // przednie
      const a = -1.25 + k * 0.42;
      vein(S / 2 + side * 5, 58, S / 2 + side * (5 + 50 * Math.cos(a)), 58 + 40 * Math.sin(a), -4 * side);
    }
    for (let k = 0; k < 3; k++) {                       // tylne
      const a = 0.1 + k * 0.55;
      vein(S / 2 + side * 4, 80, S / 2 + side * (4 + 34 * Math.cos(a)), 80 + 26 * Math.sin(a), 3 * side);
    }
  }
  // Cienka jasna obwódka – krawędź skrzydła łapie światło.
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(255,255,255,0.5)';
  for (const side of [-1, 1]) {
    ctx.beginPath(); ctx.ellipse(S / 2 + side * 30, 50, 25, 21, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(S / 2 + side * 21, 84, 16, 15, 0, 0, Math.PI * 2); ctx.stroke();
  }
  const body = ctx.createLinearGradient(0, 28, 0, 104);
  body.addColorStop(0, 'rgba(255,255,255,0)');
  body.addColorStop(0.5, 'rgba(255,255,255,0.9)');
  body.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = body;
  ctx.fillRect(S / 2 - 2, 28, 4, 76);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}


/**
 * Teksty nad sceną przychodzą jako children (patrz SceneText.tsx) i lądują
 * w .stage nad canvasem. Scena nie trzyma do nich refów – zamiast tego co
 * klatkę ustawia na sekcji zmienne CSS (--cap-N, --copy + -y),
 * a teksty je czytają. Dzięki temu treść może się wymienić (zmiana języka)
 * bez dotykania sceny.
 */
export default function TreeScene({
  fluid = false,
  title = 'portfolio',
  children,
}: {
  fluid?: boolean;
  title?: string;
  children?: ReactNode;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const sectionRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    // Motyw z własnym niebem nadpisuje zmienne CSS – czyta je i gradient
    // nieba w scenie (SKY), i sekcje pod sceną.
    const rootStyle = document.documentElement.style;
    const skyVars = ['--night', '--bg-dark', '--bg-blue-dark', '--purple-dark', '--purple', '--pink-purple'];
    if (T.sky) {
      T.sky.forEach((hex, i) => rootStyle.setProperty(skyVars[i], hex));
      rootStyle.setProperty('--pink', '#' + T.pink.toString(16).padStart(6, '0'));
      rootStyle.setProperty('--cyan', '#' + T.light.toString(16).padStart(6, '0'));
      rootStyle.setProperty('--blue-light', '#' + T.light.toString(16).padStart(6, '0'));
      rootStyle.setProperty('--moon', '#' + T.light.toString(16).padStart(6, '0'));
    }
    const el = hostRef.current;
    const sectionEl = sectionRef.current;
    if (!el || !sectionEl) return;

    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const renderer = new THREE.WebGLRenderer({
      // W trybie fluid kadr i tak powstaje w teksturze bez MSAA, a na ekran
      // idzie jeden quad – wygładzanie framebuffera to wtedy czysty koszt.
      antialias: !fluid,
      alpha: true,
      powerPreference: 'high-performance',   // laptop z dwiema kartami: bierz mocniejszą
    });
    // 1.5 zamiast 2: na retinie różnica w ostrości ledwo widoczna, a pikseli
    // do policzenia o 44% mniej.
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(el.clientWidth, el.clientHeight);
    renderer.setClearColor(0x000000, 0);
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    // Mgła podwodna. Jest od startu z gęstością 0: three dokłada kod mgły
    // do shaderów przy kompilacji, więc włączenie jej później oznaczałoby
    // przekompilowanie wszystkich materiałów w połowie animacji.
    const murk = new THREE.FogExp2(PALETTE.inkHaze, 0);
    scene.fog = murk;
    const camera = new THREE.PerspectiveCamera(45, el.clientWidth / el.clientHeight, 0.1, 200);

    // Ambient trzymany nisko: przy 2.2 kierunek światła ginął i obrót
    // wyglądał płasko niezależnie od pozycji lamp.
    scene.add(new THREE.AmbientLight(0x9a8fb8, 1.3));   // ambient jaśniejszy i mniej zimny – drzewo było w cieniu
    // Pozycje ustawia pętla — obie lampy wiszą na kamerze.
    const key = new THREE.DirectionalLight(0xffffff, 2.7);
    scene.add(key);
    const rim = new THREE.DirectionalLight(PALETTE.cyan, 0.7);   // kontra od strony księżyca
    scene.add(rim);
    const UP = new THREE.Vector3(0, 1, 0);
    const fwd = new THREE.Vector3();
    const right = new THREE.Vector3();

    const root = new THREE.Group();
    scene.add(root);

    let treeHeight = 10;
    let fitSize = 10;   // większy z wymiarów: szerokość vs wysokość
    let points: THREE.Points | null = null;
    let titleMesh: THREE.Mesh | null = null;
    const titleLineMeshes: { mesh: THREE.Mesh; mat: THREE.ShaderMaterial; depth: number; row: number; rows: number; flatPos: THREE.Vector3; flatScale: number }[] = [];
    // wymiary napisu i jego dolna krawędź – do dopasowania do kadru co klatkę
    let titleW = 0;
    let titleH = 0;
    let titleBottom = 0;
    const titleProbe = new THREE.Vector3();
    let titleMat: THREE.ShaderMaterial | null = null;
    let titleTex: THREE.Texture | null = null;
    let waterMat: THREE.ShaderMaterial | null = null;
    let frame = 0;   // licznik klatek: Reflector renderuje tylko w parzystych
    let surfaceMesh: THREE.Mesh | null = null;
    let floatMatRef: THREE.MeshLambertMaterial | null = null;
    let water: Reflector | null = null;
    const heroPetals: { mesh: THREE.Mesh; cfg: (typeof HERO_PETAL.group)[number] }[] = [];
    const heroAnchor = new THREE.Vector3();   // punkt na tafli, wokół którego leży grupa
    let heroSize = 0;
    let heroWaterY = 0;
    let moonBillboards: THREE.Object3D[] = [];
    const crownEnv = new THREE.Vector3(1, 1, 0);   // (promień, półwysokość, środek y) obwiedni korony
    let mountainMat: THREE.ShaderMaterial | null = null;
    let mountainsTex: THREE.Mesh | null = null;
    let backdrop: THREE.Mesh | null = null;
    let backdropMat: THREE.ShaderMaterial | null = null;
    let backdropDist = 0;
    let backdropWaterY = 0;
    let backdropW = 1;
    let backdropH = 1;
    /** Rozmiar płaszczyzny tła pod aktualny kadr: ma pokryć ekran z zapasem. */
    const fitBackdrop = () => {
      if (!backdrop || !backdropMat) return;
      const frameH = 2 * backdropDist * Math.tan((camera.fov * Math.PI) / 360);
      const frameW = frameH * camera.aspect;
      backdropH = frameH * BACKDROP.overscan;
      backdropW = Math.max(frameW * BACKDROP.overscan, backdropH * BACKDROP.aspect);
      backdrop.scale.set(backdropW, backdropH, 1);
      backdropMat.uniforms.uPlaneAspect.value = backdropW / backdropH;
    };
    let moonBaseY = 0;
    let moonRise = 0;
    let moonDist = 0;
    let moonEdgeR = 0;
    const cloudGeom = { r: 0, y0: 0, h: 1 };
    const cloudProbe = new THREE.Vector3();
    let crownGlow: THREE.Mesh | null = null;
    const crownCenter = new THREE.Vector3();
    const moonMats: { disc?: THREE.Material; halo?: THREE.ShaderMaterial } = {};
    let cloudMat: THREE.ShaderMaterial | null = null;

    let disposed = false;
    let raf = 0;
    let smooth = 0;

    const tex = glowTexture();

    // ——— smuga za kursorem ———
    // Jeden quad na wszystkie passy pełnoekranowe: materiał podmieniamy
    // przed każdym renderem, zamiast trzymać trzy osobne sceny.
    let sceneRT: THREE.WebGLRenderTarget | null = null;
    let flowRead: THREE.WebGLRenderTarget | null = null;
    let flowWrite: THREE.WebGLRenderTarget | null = null;
    let quad: THREE.Mesh | null = null;
    let quadScene: THREE.Scene | null = null;
    let quadCam: THREE.OrthographicCamera | null = null;
    let skyMat: THREE.ShaderMaterial | null = null;
    let flowMat: THREE.ShaderMaterial | null = null;
    let compMat: THREE.ShaderMaterial | null = null;

    // Tylko głębia: kolor nie zapisuje się, więc kadr pod spodem zostaje.
    const depthOnlyMat = new THREE.MeshBasicMaterial({ colorWrite: false });

    const mouse = new THREE.Vector2(0.5, 0.5);
    const mouseVel = new THREE.Vector2();
    let hasMouse = false;
    const onPointerMove = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width;
      const y = 1 - (e.clientY - r.top) / r.height;   // WebGL ma Y do góry
      if (hasMouse) mouseVel.set(x - mouse.x, y - mouse.y);
      mouse.set(x, y);
      hasMouse = true;
    };

    // Jaka część gradientu sekcji mieści się naraz w oknie. Przy 420vh
    // sekcji i 100vh okna to 1/4.2 – ale czytamy to z DOM-u, żeby nie
    // powielać liczb z TreeScene.module.css (a na mobile sekcja ma 320vh).
    const viewportFraction = () => {
      const secH = sectionEl.getBoundingClientRect().height;
      return secH > 0 ? Math.min(window.innerHeight / secH, 1) : 1;
    };

    if (fluid) {
      const w = el.clientWidth;
      const h = el.clientHeight;

      // Kadr sceny: zwykłe 8 bitów wystarczy. colorSpace = sRGB, żeby three
      // zrobiło konwersję już przy renderze do targetu.
      sceneRT = new THREE.WebGLRenderTarget(w, h, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: true,
      });
      sceneRT.texture.colorSpace = THREE.SRGBColorSpace;

      // Pole przepływu MUSI być zmiennoprzecinkowe – prędkość bywa ujemna,
      // a w zwykłym RGBA8 nie ma jak zapisać minusa.
      const flowOpts = {
        type: THREE.HalfFloatType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        wrapS: THREE.ClampToEdgeWrapping,
        wrapT: THREE.ClampToEdgeWrapping,
        depthBuffer: false,
      };
      flowRead = new THREE.WebGLRenderTarget(FLUID.size, FLUID.size, flowOpts);
      flowWrite = new THREE.WebGLRenderTarget(FLUID.size, FLUID.size, flowOpts);

      skyMat = new THREE.ShaderMaterial({
        vertexShader: QUAD_VERT,
        fragmentShader: SKY_FRAG,
        uniforms: {
          uSky: { value: SKY.map((k) => cssColor(k.css, k.fallback)) },
          uStop: { value: SKY.map((k) => k.at) },
          uScroll: { value: 0 },
          uViewport: { value: viewportFraction() },
          uSub: { value: 0 },
          uHorizon: { value: 0.5 },
          uHide: { value: 0 },
          uLine: { value: -0.15 },
          uTime: { value: 0 },
        },
        depthTest: false,
        depthWrite: false,
      });
      flowMat = new THREE.ShaderMaterial({
        vertexShader: QUAD_VERT,
        fragmentShader: FLOW_FRAG,
        uniforms: {
          tPrev: { value: null },
          uMouse: { value: mouse },
          uVelocity: { value: new THREE.Vector2() },
          uAspect: { value: w / h },
          uFalloff: { value: FLUID.falloff },
          uDissipation: { value: FLUID.dissipation },
          uClamp: { value: FLUID.clamp },
        },
        depthTest: false,
        depthWrite: false,
      });
      compMat = new THREE.ShaderMaterial({
        vertexShader: QUAD_VERT,
        fragmentShader: COMPOSITE_FRAG,
        uniforms: {
          tScene: { value: sceneRT.texture },
          tFlow: { value: null },
          uStrength: { value: FLUID.strength },
          uSplit: { value: FLUID.split },
          uInk: { value: FLUID.ink },
          uLine: { value: -0.15 },
          uTime: { value: 0 },
        },
        depthTest: false,
        depthWrite: false,
      });

      quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), skyMat);
      // Vertex shader sam ustawia gl_Position, więc culling po bounding
      // sphere nie ma tu sensu i mógłby wyciąć quad zupełnie bez powodu.
      quad.frustumCulled = false;
      quadScene = new THREE.Scene();
      quadScene.add(quad);

      // Świeży render target ma nieokreśloną zawartość, a pierwsza klatka
      // od razu z niego czyta – na części sterowników byłyby śmieci.
      for (const rt of [flowRead, flowWrite]) {
        renderer.setRenderTarget(rt);
        renderer.clear();
      }
      renderer.setRenderTarget(null);

      window.addEventListener('pointermove', onPointerMove);
    }
    const starTex = starTexture();
    const flyTex = butterflyTexture();
    const uFly = { value: 0 };   // widoczność motyli, sterowana scrollem
    // Jeden uniform czasu dla kwiatów i świateł — inaczej rozjeżdżają się
    // fazy i światełka zostają w miejscu, z którego płatek już odjechał.
    const uTime = { value: 0 };
    // Kierunek klucza w świecie – kwiaty cieniują się po nim same.
    const uLight = { value: new THREE.Vector3(-1, 0.4, 0).normalize() };

    // Model jest skompresowany Draco – bez tego dekodera GLTFLoader rzuca
    // "no DRACOLoader instance provided" i scena zostaje pusta. Dekoder
    // (252 kB) leży w public/draco i ładuje się dopiero przy wczytywaniu.
    const gltfLoader = new GLTFLoader();
    const draco = new DRACOLoader();
    draco.setDecoderPath('/draco/');
    gltfLoader.setDRACOLoader(draco);

    Promise.all([
      TREE_STYLIZED.enabled ? Promise.resolve(null) : gltfLoader.loadAsync('/scene/tree.glb'),
      TREE_STYLIZED.enabled ? Promise.resolve(null) : fetch('/scene/tips.json').then((r) => r.json()),
      // Płatek 3D z Blendera (public/scene/petal.glb): siatka z kolorem w
      // wierzchołkach (gradient + żyłki), bez tekstury. Brak pliku = płaskie
      // karty jak dotąd, scena się nie wywala.
      gltfLoader.loadAsync('/scene/petal.glb').catch(() => null),
      // Cały kwiat (5 płatków, ~100 tri) do korony: z bliska widać kwiaty,
      // nie pojedyncze karty. Brak pliku = karty jak dotąd.
      Promise.all(['/scene/blossom_a.glb', '/scene/blossom_b.glb', '/scene/blossom_c.glb']
        .map((u) => gltfLoader.loadAsync(u).catch(() => null)))
        .then((arr) => (arr.some(Boolean) ? arr : gltfLoader.loadAsync('/scene/blossom.glb').then((g) => [g]).catch(() => [])))
        .then((arr) => arr.filter(Boolean) as { scene: THREE.Group }[]),
    ])
      .then(([gltf0, data0, petalGltf, blossomGltfs]: [{ scene: THREE.Group } | null, { tips: number[][]; height: number } | null, { scene: THREE.Group } | null, { scene: THREE.Group }[]]) => {
        if (disposed) return;
        // Drzewo z kodu zamiast glb: ta sama struktura (scene + tips + height),
        // więc dalej nic nie wie o zamianie.
        const built = TREE_STYLIZED.enabled ? buildStylizedTree() : null;
        const gltf = (built ? { scene: built.scene } : gltf0) as { scene: THREE.Group };
        const data = (built ? { tips: built.tips, height: built.height } : data0) as { tips: number[][]; height: number };

        // Geometria płatka ustawiona jak PlaneGeometry (płaszczyzna XY,
        // wierzch w +Z), żeby wchodziła w to samo miejsce co karty: z Blendera
        // przychodzi leżąca w XZ z wierzchem w +Y.
        let petalGeo3d: THREE.BufferGeometry | null = null;
        if (petalGltf) {
          const found: { geo: THREE.BufferGeometry | null } = { geo: null };
          petalGltf.scene.traverse((o: THREE.Object3D) => {
            const m = o as THREE.Mesh;
            if (m.isMesh && !found.geo) found.geo = m.geometry;
          });
          if (found.geo) {
            const g = found.geo.clone();
            g.rotateX(Math.PI / 2);
            g.computeBoundingBox();
            const bb = g.boundingBox!;
            // środek w (0,0) jak u karty
            g.translate(-(bb.min.x + bb.max.x) / 2, -(bb.min.y + bb.max.y) / 2, 0);
            const h = bb.max.y - bb.min.y;
            g.scale(1 / h, 1 / h, 1 / h);   // długość = 1, jak bok karty
            petalGeo3d = g;
          }
        }

        gltf.scene.traverse((o: THREE.Object3D) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          const mats = Array.isArray(m.material) ? m.material : [m.material];
          for (const mm of mats) {
            const std = mm as THREE.MeshStandardMaterial;
            if (!std) continue;
            // Płatki przychodzą z Blendera jako alpha BLEND. Przezroczystość
            // w koronie wymaga sortowania per trójkąt, którego nie ma – płatki
            // znikają za sobą. alphaTest daje ostrą maskę i zero sortowania.
            //
            // Decyduje WYŁĄCZNIE tryb alfy z glTF, nie obecność tekstury.
            // Tekstura pnia to łatka na szew: 91% jej pikseli ma alfę 0,
            // więc alphaTest na materiale OPAQUE wycinał cały pień.
            if (std.transparent || std.alphaTest > 0) {
              std.transparent = false;
              std.alphaTest = 0.5;
            } else {
              std.alphaTest = 0;
            }
            std.side = THREE.DoubleSide;   // płatki to płaskie karty
            std.envMapIntensity = 0.4;
            if (/trunk|bark|branch/i.test(std.name)) {
              std.color.multiplyScalar(BARK_DARKEN);
            }
            // Końce gałęzi: po decymacji sterczą jako cienkie igły poza
            // koronę. Przycinamy je do obwiedni kwiatów (elipsoida) –
            // powyżej podstawy korony nic z gałęzi nie wystaje poza kwiaty.
            // (drzewo z kodu ma czyste końcówki i konar poza elipsoidą – bez przycinania)
            if (!built && /bark|branch/i.test(std.name) && !/trunk/i.test(std.name)) {
              std.onBeforeCompile = (shader) => {
                shader.uniforms.uEnv = { value: crownEnv };
                shader.vertexShader = 'varying vec3 vWp;\n' + shader.vertexShader.replace(
                  '#include <worldpos_vertex>',
                  '#include <worldpos_vertex>\n  vWp = (modelMatrix * vec4(transformed, 1.0)).xyz;');
                shader.fragmentShader = 'varying vec3 vWp;\nuniform vec3 uEnv;\n' + shader.fragmentShader.replace(
                  '#include <clipping_planes_fragment>',
                  `#include <clipping_planes_fragment>
                  {
                    float rr = (vWp.x * vWp.x + vWp.z * vWp.z) / (uEnv.x * uEnv.x);
                    float yy = (vWp.y - uEnv.z) / uEnv.y;
                    if (vWp.y > uEnv.z - uEnv.y * 0.6 && rr + yy * yy > 0.92) discard;
                  }`);
              };
            }
          }
        });
        // Awaryjnie: gdyby pień znów przyszedł z łatką na szew zamiast kory
        // (91% pikseli tej tekstury jest przezroczystych, pod spodem czerń),
        // pożyczamy mu teksturę z gałęzi.
        {
          let bark: THREE.Texture | null = null;
          gltf.scene.traverse((o: THREE.Object3D) => {
            const m = o as THREE.Mesh;
            if (!m.isMesh) return;
            const std = (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.MeshStandardMaterial;
            if (/bark|branch/i.test(std.name) && std.map) bark = std.map;
          });
          if (bark) {
            gltf.scene.traverse((o: THREE.Object3D) => {
              const m = o as THREE.Mesh;
              if (!m.isMesh) return;
              const std = (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.MeshStandardMaterial;
              if (/trunk/i.test(std.name) && /seam/i.test(std.map?.name || '')) {
                std.map = bark;
                std.needsUpdate = true;
              }
            });
          }
        }
        root.add(gltf.scene);
        treeHeight = data.height || 10;
        {
          const bb = new THREE.Box3().setFromObject(gltf.scene);
          const sz = bb.getSize(new THREE.Vector3());
          fitSize = Math.max(sz.y, Math.max(sz.x, sz.z) * 0.85);
        }
        // Dopiero teraz – box wyżej ma zostać nierozciągnięty, żeby kamera
        // nie odjechała. Skala wokół origin, więc podstawa pnia zostaje na 0.
        gltf.scene.scale.y = TREE_STRETCH;

        // ── kwiaty ─────────────────────────────────────────────────────
        // Korona z modelu to była ślepa uliczka: płatek ma tam ~3 cm przy
        // drzewie 7 m (dwa piksele w kadrze), więc żeby cokolwiek było
        // widać, trzeba ich milion — i tyle samo trójkątów w glb.
        // Zamiast tego sadzimy własne karty na wierzchołkach gałęzi:
        // jeden InstancedMesh, jeden draw call, gęstość i kolor do
        // wyklikania w stałych poniżej.
        {
          let petalMap: THREE.Texture | null = null;
          const spots: number[] = [];
          const puffSpots: number[] = built ? built.canopy : [];   // końcówki gałęzi pod obłoki
          const hide: THREE.Mesh[] = [];

          gltf.scene.updateWorldMatrix(true, true);
          gltf.scene.traverse((o: THREE.Object3D) => {
            const m = o as THREE.Mesh;
            if (!m.isMesh) return;
            const std = (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.MeshStandardMaterial;
            if (/petal|canopy|blossom/i.test(std.name + m.name)) {
              if (std.map) petalMap = std.map;
              hide.push(m);                    // oryginalne płatki zastępujemy
              return;
            }
            if (/trunk/i.test(m.name)) return; // na pniu kwiaty nie rosną
            if (built) return;                 // drzewo z kodu: miejsca kwiatów daje generator (końcówki), nie siatka
            const pos = m.geometry.attributes.position;
            const v = new THREE.Vector3();
            for (let i = 0; i < pos.count; i++) {
              v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
              if (v.y > treeHeight * TREE_STRETCH * BLOSSOM_FROM) spots.push(v.x, v.y, v.z);
            }
          });
          // Gałęzie z pierwszej decymacji to iglice o proporcji 1:1400 —
          // sterczą poza koronę jak drzazgi. Mierzymy wydłużenie trójkątów
          // i chowamy siatki, które się rozjechały; na czystym modelu ta
          // reguła nigdy nie zadziała.
          gltf.scene.traverse((o: THREE.Object3D) => {
            const m = o as THREE.Mesh;
            if (!m.isMesh || hide.includes(m) || /trunk/i.test(m.name)) return;
            const pos = m.geometry.attributes.position;
            const idx = m.geometry.index;
            const tris = idx ? idx.count / 3 : pos.count / 3;
            const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
            const ratios: number[] = [];
            const step = Math.max(1, Math.floor(tris / 200));
            for (let t = 0; t < tris; t += step) {
              const g = (i: number) => (idx ? idx.getX(t * 3 + i) : t * 3 + i);
              a.fromBufferAttribute(pos, g(0));
              b.fromBufferAttribute(pos, g(1));
              c.fromBufferAttribute(pos, g(2));
              const e = [a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)].sort((x, y) => x - y);
              ratios.push(e[2] / Math.max(e[0], 1e-6));
            }
            ratios.sort((x, y) => x - y);
            if (ratios.length && ratios[ratios.length >> 1] > 40) m.visible = false;
          });

          if (built) spots.push(...built.canopy);
          for (const m of hide) m.visible = false;
          if (petalMap) petalMap = cleanPetalMap(petalMap);
          // Do przebiegu głębi pod napisem. Płatki z modelu i tak są ukryte;
          // własne płatki (InstancedMesh) tu nie trafiają – z materiałem
          // zastępczym straciłyby alphaTest i zasłaniałyby jako pełne karty.
          gltf.scene.traverse((o: THREE.Object3D) => {
            const m = o as THREE.Mesh;
            if (m.isMesh && !hide.includes(m)) m.layers.enable(LAYER_OCCLUDER);
          });

          const n = spots.length / 3;
          if (n > 0) {
            // Kwiat 3D: geometria z pliku, znormalizowana do średnicy 1 i
            // obrócona tak, żeby „góra" kwiatu była w +Z jak lico karty.
            // Kilka wariantów kształtu (otwarty, miseczka, półotwarty) –
            // jeden kształt powtórzony 17 tys. razy czyta się jak plastik.
            const blossomGeos: THREE.BufferGeometry[] = [];
            for (const bg of blossomGltfs) {
              const f: { geo: THREE.BufferGeometry | null } = { geo: null };
              bg.scene.traverse((o: THREE.Object3D) => { const m = o as THREE.Mesh; if (m.isMesh && !f.geo) f.geo = m.geometry; });
              if (!f.geo) continue;
              const g = f.geo.clone();
              g.rotateX(Math.PI / 2);
              g.computeBoundingBox();
              const bb = g.boundingBox!;
              g.translate(-(bb.min.x + bb.max.x) / 2, -(bb.min.y + bb.max.y) / 2, -(bb.min.z + bb.max.z) / 2);
              const d = Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y);
              g.scale(1 / d, 1 / d, 1 / d);
              blossomGeos.push(g);
            }
            const blossomGeo: THREE.BufferGeometry | null = blossomGeos[0] ?? null;
            const geo = blossomGeo ?? new THREE.PlaneGeometry(1, 1);
            // Lambert, nie Standard: to najdroższy materiał w scenie (43 tys.
            // kart z alphaTest, dwustronnych). PBR liczyłby GGX dla każdego
            // fragmentu, a przy roughness 0.85 wynik i tak jest matowy.
            const mat = new THREE.MeshLambertMaterial({
              map: blossomGeo ? null : petalMap,
              vertexColors: !!blossomGeo,   // kwiat 3D niesie gradient w wierzchołkach
              color: 0xffffff,          // kolor daje tinta instancji z motywu
              // Tekstura płatka jest blada (średnio 176,144,144), a światło
              // w scenie zimne — bez podbicia korona wychodzi szarobura.
              emissive: new THREE.Color(PALETTE.pink),
              emissiveIntensity: CROWN.emissive,
              side: THREE.DoubleSide,
              alphaTest: blossomGeo ? 0 : 0.5,   // maska zamiast blendu: bez sortowania
              transparent: false,
            });
            // Kołysanie liczone w shaderze: 42 tys. macierzy przeliczanych
            // co klatkę na CPU zjadłoby więcej niż cała reszta sceny.
            mat.onBeforeCompile = (shader) => {
              shader.uniforms.uTime = uTime;
              shader.uniforms.uLight = uLight;
              shader.uniforms.uWind = { value: treeHeight * WIND };
              shader.uniforms.uH = { value: treeHeight };
              shader.vertexShader =
                'uniform float uTime;\nuniform float uWind;\nuniform float uH;\n' +
                'uniform vec3 uLight;\nvarying float vShade;\nvarying vec3 vGrain;\n' +
                `#define SHADE_MIN ${SHADE_MIN.toFixed(2)}\n#define SHADE_GAIN ${SHADE_GAIN.toFixed(2)}\n#define BACKLIGHT ${CROWN.backlight.toFixed(2)}\n#define GRAIN ${CROWN.grain.toFixed(2)}\n` +
                shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
                vGrain = position;
                #ifdef USE_INSTANCING
                  vec3 iPos = instanceMatrix[3].xyz;
                  vGrain = iPos * 3.0 + position;
                  // offset wraca potem przez instanceMatrix, więc dzielimy
                  // przez skalę instancji – inaczej małe karty ledwo drgną
                  float iScale = max(length(instanceMatrix[0].xyz), 1e-4);
                  float ph = iPos.x * 0.7 + iPos.z * 0.9 + iPos.y * 0.3;
                  float g = smoothstep(0.15, 1.0, iPos.y / uH);
                  float sx = sin(uTime * 1.1 + ph) + 0.4 * sin(uTime * 2.3 + ph * 1.7);
                  float sz = cos(uTime * 0.9 + ph * 1.3);
                  transformed += vec3(sx, sx * 0.25, sz * 0.7) * (uWind * g / iScale);
                  // Karty mają losowy obrót, więc ich własne normalne dają
                  // szum zamiast cieniowania. Bierzemy kierunek od osi drzewa
                  // na zewnątrz – korona cieniuje się wtedy jak kula i przy
                  // obrocie widać, z której strony pada światło.
                  vec3 outward = normalize(vec3(iPos.x, (iPos.y - uH * 0.62) * 0.8, iPos.z));
                  vShade = SHADE_MIN + SHADE_GAIN * max(dot(outward, uLight), 0.0);
                  // Prześwit: płatek po przeciwnej stronie korony niż światło,
                  // oglądany pod światło, jaśnieje jak bibuła. Liczony z
                  // kierunku do kamery vs do światła – nie potrzebuje normalnej.
                  vec3 toCam = normalize(cameraPosition - iPos);
                  float back = max(dot(-toCam, uLight), 0.0);
                  vShade += BACKLIGHT * back * back * (1.0 - max(dot(outward, uLight), 0.0));
                #else
                  vShade = 1.0;
                #endif`);
              shader.fragmentShader = `varying float vShade;\nvarying vec3 vGrain;\n#define GRAIN ${CROWN.grain.toFixed(2)}\n` +
                shader.fragmentShader.replace('#include <map_fragment>',
                  `#include <map_fragment>
                  diffuseColor.rgb *= vShade;
                  // drobne ziarno po pozycji: gładki gradient wierzchołków
                  // wygląda jak plastik, odrobina nierówności jak bibuła
                  float gr = fract(sin(dot(floor(vGrain * 60.0), vec3(12.9898, 78.233, 37.719))) * 43758.5453);
                  diffuseColor.rgb *= 1.0 - GRAIN * 0.5 + GRAIN * gr;`);
            };

            // Kwiat 3D zastępuje ~3 karty: większy i mniej sztuk, a ~100 tri
            // na sztukę zamiast 2 – budżet ~1,4 mln tri przy 14 tys.
            const size = treeHeight * PETAL_SIZE * (blossomGeo ? 1.9 : 1);
            const COUNT = blossomGeo ? Math.round(BLOSSOMS * 0.45) : BLOSSOMS;
            const variants = blossomGeos.length ? blossomGeos : [geo];
            const insts = variants.map((g) => new THREE.InstancedMesh(g, mat, Math.ceil(COUNT / variants.length)));
            const counts = insts.map(() => 0);
            const dummy = new THREE.Object3D();
            const tint = new THREE.Color();
            const base = new THREE.Vector3();
            // Szum wartościowy 3D do kęp – tani, deterministyczny.
            const hash3 = (x: number, y: number, z: number) => {
              const d = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
              return d - Math.floor(d);
            };
            const noise3 = (x: number, y: number, z: number) => {
              const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
              const fx = x - ix, fy = y - iy, fz = z - iz;
              const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy), sz = fz * fz * (3 - 2 * fz);
              const l = (a: number, b: number, t: number) => a + (b - a) * t;
              return l(
                l(l(hash3(ix, iy, iz), hash3(ix + 1, iy, iz), sx), l(hash3(ix, iy + 1, iz), hash3(ix + 1, iy + 1, iz), sx), sy),
                l(l(hash3(ix, iy, iz + 1), hash3(ix + 1, iy, iz + 1), sx), l(hash3(ix, iy + 1, iz + 1), hash3(ix + 1, iy + 1, iz + 1), sx), sy),
                sz);
            };
            // zasięg korony do „głębokości": odległość od osi względem promienia
            let crownR = 0, crownTop = -1e9, crownBase = 1e9;
            for (let i = 0; i < n; i++) {
              crownR = Math.max(crownR, Math.hypot(spots[i * 3], spots[i * 3 + 2]));
              crownTop = Math.max(crownTop, spots[i * 3 + 1]);
              crownBase = Math.min(crownBase, spots[i * 3 + 1]);
            }
            crownEnv.set(crownR * 1.03, (crownTop - crownBase) * 0.5 * 1.05, (crownTop + crownBase) * 0.5);
            // Losowanie miejsc z wagą po wysokości: model ma na górze korony
            // mało wierzchołków gałęzi (decymacja), więc równe losowanie
            // zostawiało czubek łysy.
            const cum = new Float32Array(n);
            let acc = 0;
            for (let i = 0; i < n; i++) {
              const t = (spots[i * 3 + 1] - crownBase) / Math.max(crownTop - crownBase, 1e-3);
              acc += 1 + (CROWN.topBias - 1) * t * t;
              cum[i] = acc;
            }
            const pickSpot = () => {
              const r = Math.random() * acc;
              let lo = 0, hi = n - 1;
              while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < r) lo = mid + 1; else hi = mid; }
              return lo * 3;
            };
            // Miejsca z obwiedni: gałęzie modelu mają po jednej stronie i na
            // czubku dziury (decymacja), a kwiaty i tak zasłaniają gałęzie –
            // więc część sadzimy wprost w elipsoidzie korony, w zewnętrznej
            // skorupie, gdzie w prawdziwym drzewie są końce gałązek.
            const fillSpot = (out: THREE.Vector3) => {
              let x: number, y: number, z: number, d2: number;
              do {
                x = Math.random() * 2 - 1; y = Math.random() * 2 - 1; z = Math.random() * 2 - 1;
                d2 = x * x + y * y + z * z;
              } while (d2 > 1 || d2 < CROWN.shell * CROWN.shell);
              out.set(x * crownEnv.x, crownEnv.z + y * crownEnv.y, z * crownEnv.x);
            };
            const crownMidY = treeHeight * TREE_STRETCH * (BLOSSOM_FROM + 1) * 0.5;
            const cs = 1 / (treeHeight * CROWN.clumpScale);
            let placed = 0;
            let tries = 0;
            while (placed < COUNT && tries < COUNT * 6) {
              tries++;
              if (Math.random() < CROWN.fill) fillSpot(base);
              else {
                const k = pickSpot(); base.set(spots[k], spots[k + 1], spots[k + 2]);
                // Łyse miejsca łatamy rozrzutem wokół gałęzi, nie elipsoidą:
                // kształt korony zostaje taki jak w modelu. Rozrzut większy
                // na górze, gdzie wierzchołków jest najmniej.
                const t = (base.y - crownBase) / Math.max(crownTop - crownBase, 1e-3);
                const spread = size * (1.2 + 0.8 * t * t);
                base.x += (Math.random() - 0.5) * spread;
                base.y += (Math.random() - 0.5) * spread * 0.6;
                base.z += (Math.random() - 0.5) * spread;
                // Korona szersza i opadająca: kwiaty na obrzeżu odsunięte na
                // zewnątrz (mocniej w dolnej połowie) i obniżone proporcjonalnie
                // do odległości od osi – jak zwisające gałązki wiśni.
                const rad = Math.hypot(base.x, base.z) / Math.max(crownR, 1e-3);
                const w = 1 + CROWN.widen * (1 - 0.6 * t) * rad;
                base.x *= w; base.z *= w;
                base.y -= CROWN.droop * treeHeight * rad * rad;
              }
              // Kępy: szum po pozycji decyduje, czy tu jest kwiat. Wartość
              // szumu niżej progu = przerwa. Dwie oktawy: duże kępy i
              // drobniejsze podziały w nich.
              const c = 0.65 * noise3(base.x * cs, base.y * cs, base.z * cs)
                      + 0.35 * noise3(base.x * cs * 2.7 + 11, base.y * cs * 2.7, base.z * cs * 2.7);
              if (c < CROWN.clumpGap) continue;
              const dense = (c - CROWN.clumpGap) / (1 - CROWN.clumpGap);   // 0 brzeg kępy … 1 środek
              // rozrzut wokół gałązki, żeby kwiaty nie leżały na siatce
              dummy.position.set(
                base.x + (Math.random() - 0.5) * size * 2.2,
                base.y + (Math.random() - 0.5) * size * 1.6,
                base.z + (Math.random() - 0.5) * size * 2.2
              );
              dummy.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);
              // Pąki: na brzegach kęp i losowo – małe i nasycone. Kwiaty
              // otwarte w środku kęp – większe, bledsze.
              const bud = Math.random() < CROWN.budFrac * (1.3 - dense);
              const sc = size * (bud ? 0.45 + Math.random() * 0.3 : 0.8 + Math.random() * 0.7);
              dummy.scale.set(sc, sc, sc);
              dummy.updateMatrix();
              // wariant: pąki dostają półotwarty (ostatni), reszta losowo
              const vi = insts.length > 1 && bud ? insts.length - 1 : (Math.random() * insts.length) | 0;
              const inst = insts[vi];
              const slot = counts[vi];
              if (slot >= inst.count) continue;
              inst.setMatrixAt(slot, dummy.matrix);
              // Kolor po miejscu: głębia korony (blisko osi i poniżej środka)
              // ciemniejsza – udawane zacienienie; zewnętrze jaśniejsze.
              const radial = Math.min(1, Math.hypot(dummy.position.x, dummy.position.z) / Math.max(crownR, 1e-3));
              const vert = Math.min(1, Math.max(0, (dummy.position.y - crownMidY) / (crownR * 0.9) + 0.5));
              const depth = 1 - (0.6 * radial + 0.4 * vert);
              const light = 1 - depth * CROWN.depthDark;
              const h = PINK_HSL[0] + 0.02 + (Math.random() - 0.5) * 0.025;   // +0.02 = w fuksję (od czerwieni w stronę magenty)
              const sat = bud ? Math.min(1, PINK_HSL[1] * 1.1) : PINK_HSL[1] * (0.55 + 0.25 * dense);
              const lum = (bud ? PINK_HSL[2] * 0.85 : PINK_HSL[2] + 0.12 + 0.14 * dense) * light;
              if (blossomGeo) tint.setHSL(h + (Math.random() - 0.5) * 0.04, sat * (0.35 + Math.random() * 0.3), Math.min(0.86, 0.4 + lum * 0.35 + Math.random() * 0.1));   // trochę jaśniej niż obłoki, ale nie biało   // jaśniej: nowe kwiaty mają blady gradient jak sakura, ciemna tinta robiła z nich burak   // gradient jest w siatce; tinta robi różnice między kwiatami
              else tint.setHSL(h, sat, Math.min(0.92, lum));
              inst.setColorAt(slot, tint);
              counts[vi]++;
              placed++;
            }
            insts.forEach((inst, i) => {
              inst.count = counts[i];
              inst.instanceMatrix.needsUpdate = true;
              if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
              inst.frustumCulled = false;      // bbox instancji i tak obejmuje całą koronę
              root.add(inst);
            });

            // ── obłoki korony (PUFFS) ───────────────────────────────────
            if (PUFFS.enabled) {
              // Deterministyczne losowanie: cztery warianty kształtu wyglądają
              // tak samo przy każdym wejściu, a sadzenie i tak jest losowe.
              const seeded = (seed: number) => () => {
                seed = (seed + 0x6d2b79f5) | 0;
                let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
                t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
                return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
              };
              const puffGeo = (seed: number, lobes: number, squash: number, amp: number) => {
                const rnd = seeded(seed);
                // ikosfera z three jest nieindeksowana (każdy trójkąt ma własne
                // wierzchołki) – bez scalenia normalne wychodzą płaskie i obłok
                // wygląda jak kryształ
                const g = mergeVertices(new THREE.IcosahedronGeometry(1, PUFFS.detail));
                const pos = g.attributes.position as THREE.BufferAttribute;
                const centers: THREE.Vector3[] = [], radii: number[] = [];
                for (let i = 0; i < lobes; i++) {
                  centers.push(new THREE.Vector3(rnd() * 0.9 - 0.45, rnd() * 0.6 - 0.25, rnd() * 0.9 - 0.45));
                  radii.push(0.55 + rnd() * 0.3);
                }
                const ox = rnd() * 50, oy = rnd() * 50, oz = rnd() * 50;
                const d = new THREE.Vector3();
                for (let i = 0; i < pos.count; i++) {
                  d.set(pos.getX(i), pos.getY(i), pos.getZ(i)).normalize();
                  // promień w kierunku d: unia kul (najdalsze przecięcie) + szum
                  let r = 0.6;
                  for (let k = 0; k < lobes; k++) {
                    const c = centers[k];
                    const b = d.dot(c);
                    const disc = b * b - (c.lengthSq() - radii[k] * radii[k]);
                    if (disc > 0) r = Math.max(r, b + Math.sqrt(disc));
                  }
                  const nz = (noise3(d.x * 1.6 + ox, d.y * 1.6 + oy, d.z * 1.6 + oz) - 0.5) * 2 * amp
                           + (noise3(d.x * 3.5 + oz, d.y * 3.5 + ox, d.z * 3.5 + oy) - 0.5) * amp * 0.7;
                  const rr = r + nz;
                  let y = d.y * rr * squash;
                  if (y < 0) y *= 0.75;                       // spód płaski: obłok siedzi na gałęzi
                  pos.setXYZ(i, d.x * rr, y, d.z * rr);
                }
                g.computeVertexNormals();
                return g;
              };
              const puffGeos = [
                puffGeo(11, 3, 0.8, PUFFS.noise), puffGeo(23, 4, 0.7, PUFFS.noise * 1.3),
                puffGeo(37, 2, 0.85, PUFFS.noise * 0.9), puffGeo(51, 4, 0.72, PUFFS.noise * 1.5),
              ];
              const toV3 = (hex: number) => new THREE.Vector3(((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255);
              const puffMat = new THREE.ShaderMaterial({
                uniforms: {
                  uTime, uLight,
                  uWind: { value: treeHeight * WIND * PUFFS.sway },
                  uH: { value: treeHeight },
                  uCrown: { value: new THREE.Vector3() },   // środek korony (ustawiany po sadzeniu)
                  uLit: { value: toV3(PUFFS.lit).multiplyScalar(MIST.enabled ? MIST.coreDim : 1) }, uMid: { value: toV3(PUFFS.mid).multiplyScalar(MIST.enabled ? MIST.coreDim : 1) },
                  uShadow: { value: toV3(PUFFS.shadow).multiplyScalar(MIST.enabled ? MIST.coreDim : 1) }, uRimCol: { value: toV3(PUFFS.rimCol).multiplyScalar(MIST.enabled ? MIST.coreDim * 0.6 : 1) },
                },
                vertexShader: `
                  uniform float uTime, uWind, uH;
                  uniform vec3 uCrown;
                  varying vec3 vN;        // normalna w świecie
                  varying vec3 vW;        // pozycja w świecie
                  varying float vLocalY;  // -1..1 w obiekcie: spód/wierzch obłoku
                  varying float vTint;    // jasność per obłok (głębia korony + losowość)
                  #define MASS ${PUFFS.massNormal.toFixed(3)}
                  void main() {
                    vLocalY = position.y;
                    vec3 p = position;
                    mat3 im = mat3(instanceMatrix);
                    vec3 iPos = instanceMatrix[3].xyz;
                    // Normalna kulki zmieszana z normalną korony jako całości
                    // (kierunek od środka korony): światło kładzie się na
                    // kopule jak na jednej bryle, a nie na każdej kulce osobno.
                    vec3 massN = normalize(vec3(iPos.x - uCrown.x, (iPos.y - uCrown.y) * 1.4, iPos.z - uCrown.z));
                    vec3 nW = normalize(mix(normalize(mat3(modelMatrix) * (im * normal)), massN, MASS));
                    #ifdef USE_INSTANCING_COLOR
                      vTint = instanceColor.r;
                    #else
                      vTint = 1.0;
                    #endif
                    vec4 wp = modelMatrix * instanceMatrix * vec4(p, 1.0);
                    // kołysanie jak kwiaty: ta sama faza po pozycji, więc obłok
                    // i kwiaty na nim płyną razem
                    float ph = iPos.x * 0.7 + iPos.z * 0.9 + iPos.y * 0.3;
                    float g = smoothstep(0.15, 1.0, iPos.y / uH);
                    float sx = sin(uTime * 1.1 + ph) + 0.4 * sin(uTime * 2.3 + ph * 1.7);
                    float sz = cos(uTime * 0.9 + ph * 1.3);
                    wp.xyz += vec3(sx, sx * 0.25, sz * 0.7) * (uWind * g);
                    vN = nW; vW = wp.xyz;
                    gl_Position = projectionMatrix * viewMatrix * wp;
                  }`,
                fragmentShader: `
                  uniform vec3 uLight, uLit, uMid, uShadow, uRimCol;
                  varying vec3 vN; varying vec3 vW; varying float vLocalY; varying float vTint;
                  #define B0 ${PUFFS.bands[0].toFixed(3)}
                  #define B1 ${PUFFS.bands[1].toFixed(3)}
                  #define SOFT ${PUFFS.soft.toFixed(3)}
                  #define RIM ${PUFFS.rim.toFixed(3)}
                  #define RIMPOW ${PUFFS.rimPow.toFixed(2)}
                  #define BOTTOM ${PUFFS.bottomDark.toFixed(3)}
                  #define GRAIN ${PUFFS.grain.toFixed(3)}
                  #define TOON ${PUFFS.toon.toFixed(3)}
                  #define WRAP ${PUFFS.wrap.toFixed(3)}
                  void main() {
                    vec3 n = normalize(vN);
                    float nl = dot(n, normalize(uLight));
                    // Gładko: owinięty Lambert → cień/półcień/światło jednym
                    // ciągłym gradientem. Twardo: trzy progi. TOON miesza oba.
                    float w = clamp((nl + WRAP) / (1.0 + WRAP), 0.0, 1.0);
                    vec3 smoothCol = w < 0.5 ? mix(uShadow, uMid, w * 2.0) : mix(uMid, uLit, (w - 0.5) * 2.0);
                    float t1 = smoothstep(B0 - SOFT, B0 + SOFT, nl);
                    float t2 = smoothstep(B1 - SOFT, B1 + SOFT, nl);
                    vec3 toonCol = mix(mix(uShadow, uMid, t1), uLit, t2);
                    vec3 col = mix(smoothCol, toonCol, TOON);
                    // spód ciemniejszy: udawane zacienienie od własnej bryły
                    col *= 1.0 - BOTTOM * (1.0 - smoothstep(-1.0, 0.6, vLocalY));
                    // głębia korony + losowy odcień (z instanceColor.r)
                    col = mix(uShadow * 0.8, col, vTint);
                    // obwódka: cienka, od strony światła, na krawędzi sylwetki
                    vec3 v = normalize(cameraPosition - vW);
                    float f = pow(1.0 - max(dot(n, v), 0.0), RIMPOW);
                    float side = smoothstep(-0.2, 0.6, nl);
                    col += uRimCol * f * side * RIM;
                    // ziarno po pozycji: płaska plama bez niego wygląda na plastik
                    float gr = fract(sin(dot(floor(vW * 90.0), vec3(12.9898, 78.233, 37.719))) * 43758.5453);
                    col *= 1.0 - GRAIN * 0.5 + GRAIN * gr;
                    gl_FragColor = vec4(col, 1.0);
                  }`,
              });
              const per = Math.ceil(PUFFS.count / puffGeos.length);
              const puffInsts = puffGeos.map((g) => new THREE.InstancedMesh(g, puffMat, per));
              const puffCounts = puffInsts.map(() => 0);
              const placedP: { x: number; y: number; z: number; r: number; slot?: number; vi?: number }[] = [];
              const pd = new THREE.Object3D();
              // Czapki: każdy koniec gałęzi dostaje 3 obłoki wprost, bez
              // testu odstępu – losowe sadzenie zostawiało sterczące czubki.
              const caps: number[] = built ? built.caps : [];
              for (let k = 0; k < caps.length; k += 3) {
                for (let q = 0; q < 2; q++) {
                  const r = treeHeight * PUFFS.size * (1.1 + Math.random() * 0.5);
                  const sp = r * 1.1;
                  const x = caps[k] + (Math.random() - 0.5) * sp, y = caps[k + 1] + (Math.random() - 0.3) * sp, z = caps[k + 2] + (Math.random() - 0.5) * sp;
                  const vi = (Math.random() * puffInsts.length) | 0;
                  const inst = puffInsts[vi];
                  if (puffCounts[vi] >= inst.count) continue;
                  placedP.push({ x, y, z, r, slot: puffCounts[vi], vi });
                  pd.position.set(x, y, z);
                  pd.rotation.set((Math.random() - 0.5) * 0.5, Math.random() * Math.PI * 2, (Math.random() - 0.5) * 0.5);
                  pd.scale.setScalar(r);
                  pd.updateMatrix();
                  inst.setMatrixAt(puffCounts[vi]++, pd.matrix);
                }
              }
              let pTries = 0;
              while (placedP.length < PUFFS.count && pTries < PUFFS.count * 30) {
                pTries++;
                if (puffSpots.length) {
                  // drzewo z kodu: tylko końcówki gałęzi – konary mają zostać widoczne
                  const k = ((Math.random() * (puffSpots.length / 3)) | 0) * 3;
                  base.set(puffSpots[k], puffSpots[k + 1], puffSpots[k + 2]);
                  const sp = treeHeight * PUFFS.size * 4.6;   // rozrzut w jednostkach ~ jak przy większych obłokach, żeby masa korony została
                  base.x += (Math.random() - 0.5) * sp; base.y += (Math.random() - 0.35) * sp * 0.9; base.z += (Math.random() - 0.5) * sp;
                } else {
                  const k = pickSpot(); base.set(spots[k], spots[k + 1], spots[k + 2]);
                  const t = (base.y - crownBase) / Math.max(crownTop - crownBase, 1e-3);
                  const rad0 = Math.hypot(base.x, base.z) / Math.max(crownR, 1e-3);
                  const w = 1 + CROWN.widen * (1 - 0.6 * t) * rad0;
                  base.x *= w; base.z *= w;
                  base.y -= CROWN.droop * treeHeight * rad0 * rad0;
                }
                const rad = Math.hypot(base.x, base.z) / Math.max(crownR, 1e-3);
                const r = treeHeight * PUFFS.size * (1 + (Math.random() - 0.5) * 2 * PUFFS.jitter) * (1 + PUFFS.outerBoost * rad);
                // nie dublujemy obłoków w jednym miejscu – lepiej mniej, a czytelnie
                let ok = true;
                for (const q of placedP) {
                  const dd = Math.hypot(q.x - base.x, q.y - base.y, q.z - base.z);
                  if (dd < (q.r + r) * PUFFS.minGap) { ok = false; break; }
                }
                if (!ok) continue;
                placedP.push({ x: base.x, y: base.y, z: base.z, r });
                const vi = (Math.random() * puffInsts.length) | 0;
                const inst = puffInsts[vi];
                if (puffCounts[vi] >= inst.count) continue;
                pd.position.copy(base);
                pd.rotation.set((Math.random() - 0.5) * 0.5, Math.random() * Math.PI * 2, (Math.random() - 0.5) * 0.5);
                pd.scale.setScalar(r);
                pd.updateMatrix();
                inst.setMatrixAt(puffCounts[vi], pd.matrix);
                placedP[placedP.length - 1].slot = puffCounts[vi]; placedP[placedP.length - 1].vi = vi;
                puffCounts[vi]++;
              }
              // Środek i zasięg korony z posadzonych obłoków; głębia = jak
              // blisko środka (w rzucie poziomym i w pionie) stoi obłok.
              const cc = new THREE.Vector3();
              for (const q of placedP) cc.add(new THREE.Vector3(q.x, q.y, q.z));
              if (placedP.length) cc.multiplyScalar(1 / placedP.length);
              let rMax = 1e-3;
              for (const q of placedP) rMax = Math.max(rMax, Math.hypot(q.x - cc.x, (q.y - cc.y) * 1.4, q.z - cc.z));
              (puffMat.uniforms.uCrown.value as THREE.Vector3).copy(cc);
              const pc = new THREE.Color();
              for (const q of placedP) {
                if (q.slot === undefined || q.vi === undefined) continue;
                const d = Math.hypot(q.x - cc.x, (q.y - cc.y) * 1.4, q.z - cc.z) / rMax;   // 0 środek … 1 obrzeże
                const depth = 1 - Math.pow(d, 1.5);
                const tint = (1 - PUFFS.depthDark * depth) * (1 + (Math.random() - 0.5) * 2 * PUFFS.tintVar);
                pc.setRGB(Math.min(1, Math.max(0, tint)), 0, 0);
                puffInsts[q.vi].setColorAt(q.slot, pc);
              }
              puffInsts.forEach((inst, i) => {
                inst.count = puffCounts[i];
                inst.instanceMatrix.needsUpdate = true;
                if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
                inst.frustumCulled = false;
                inst.layers.enable(LAYER_OCCLUDER);
                root.add(inst);
              });

              // ── mgła (MIST): sprite na każdym obłoku ────────────────────
              if (MIST.enabled && placedP.length) {
                // rdzeń: zmniejsz macierze obłoków
                if (MIST.coreScale !== 1) {
                  const m4 = new THREE.Matrix4();
                  for (const q of placedP) {
                    if (q.slot === undefined || q.vi === undefined) continue;
                    const inst = puffInsts[q.vi];
                    inst.getMatrixAt(q.slot, m4);
                    const sc = new THREE.Vector3().setFromMatrixScale(m4).multiplyScalar(MIST.coreScale);
                    const rot = new THREE.Quaternion().setFromRotationMatrix(m4);
                    m4.compose(new THREE.Vector3(q.x, q.y, q.z), rot, sc);
                    inst.setMatrixAt(q.slot, m4);
                  }
                  puffInsts.forEach((inst) => { inst.instanceMatrix.needsUpdate = true; });
                }
                // tekstura: miękki dysk × szum – kłębek, nie kropka
                const mistTex = (() => {
                  const S = 128;
                  const c = document.createElement('canvas'); c.width = c.height = S;
                  const ctx = c.getContext('2d')!;
                  const img = ctx.createImageData(S, S);
                  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
                    const u = (x + 0.5) / S * 2 - 1, v = (y + 0.5) / S * 2 - 1;
                    const r = Math.hypot(u, v);
                    const n = 0.6 * noise3(u * 3.1 + 5, v * 3.1 + 7, 0.3) + 0.4 * noise3(u * 7.3 + 2, v * 7.3 + 9, 1.7);
                    const edge = Math.max(0, 1 - r / (0.55 + 0.45 * n));
                    const a = Math.pow(edge, 1.6) * (0.55 + 0.45 * n);
                    const i = (y * S + x) * 4;
                    img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
                    img.data[i + 3] = Math.round(Math.min(1, a) * 255);
                  }
                  ctx.putImageData(img, 0, 0);
                  const t = new THREE.CanvasTexture(c);
                  return t;
                })();
                const mg = new THREE.InstancedBufferGeometry();
                const quad = new THREE.PlaneGeometry(2, 2);
                mg.index = quad.index; mg.attributes.position = quad.attributes.position; mg.attributes.uv = quad.attributes.uv;
                const N = placedP.length;
                mg.instanceCount = N;
                const aPos = new Float32Array(N * 4), aMisc = new Float32Array(N * 4);
                for (let i = 0; i < N; i++) {
                  const q = placedP[i];
                  aPos[i * 4] = q.x; aPos[i * 4 + 1] = q.y; aPos[i * 4 + 2] = q.z; aPos[i * 4 + 3] = q.r * MIST.scale * (0.8 + Math.random() * 0.5);
                  aMisc[i * 4] = Math.random() * Math.PI * 2;        // obrót sprite'a
                  aMisc[i * 4 + 1] = Math.random() * 6.28;           // faza dryfu
                  aMisc[i * 4 + 2] = 0.7 + Math.random() * 0.6;      // jasność losowa
                  aMisc[i * 4 + 3] = 0;
                }
                mg.setAttribute('aPos', new THREE.InstancedBufferAttribute(aPos, 4));
                mg.setAttribute('aMisc', new THREE.InstancedBufferAttribute(aMisc, 4));
                const mistMat = new THREE.ShaderMaterial({
                  uniforms: {
                    uTex: { value: mistTex }, uTime, uLight,
                    uCrown: { value: (puffMat.uniforms.uCrown.value as THREE.Vector3) },
                    uRad: { value: rMax },
                    uLit: { value: toV3(PUFFS.lit) }, uMid: { value: toV3(PUFFS.mid) }, uShadow: { value: toV3(PUFFS.shadow) },
                  },
                  vertexShader: `
                    attribute vec4 aPos; attribute vec4 aMisc;
                    uniform float uTime, uRad; uniform vec3 uCrown, uLight;
                    varying vec2 vUv; varying float vShade; varying float vBright; varying float vEdge;
                    #define DRIFT ${MIST.drift.toFixed(3)}
                    #define DSPEED ${MIST.driftSpeed.toFixed(3)}
                    void main() {
                      vec3 c = aPos.xyz;
                      float r = aPos.w;
                      // dryf: powolne krążenie każdego kłębka wokół swojego miejsca
                      float ph = aMisc.y + uTime * DSPEED;
                      c += vec3(cos(ph), 0.5 * sin(ph * 1.3), sin(ph * 0.8)) * r * DRIFT;
                      // billboard
                      vec3 camR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
                      vec3 camU = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
                      float ca = cos(aMisc.x), sa = sin(aMisc.x);
                      vec2 p = vec2(position.x * ca - position.y * sa, position.x * sa + position.y * ca) * r;
                      vec3 w = c + camR * p.x + camU * p.y;
                      // cieniowanie po bryle korony
                      vec3 massN = normalize(vec3(c.x - uCrown.x, (c.y - uCrown.y) * 1.4, c.z - uCrown.z));
                      vShade = dot(massN, normalize(uLight));
                      vEdge = clamp(length(vec3(c.x - uCrown.x, (c.y - uCrown.y) * 1.4, c.z - uCrown.z)) / uRad, 0.0, 1.0);
                      vBright = aMisc.z;
                      vUv = uv;
                      gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
                    }`,
                  fragmentShader: `
                    uniform sampler2D uTex; uniform vec3 uLit, uMid, uShadow;
                    varying vec2 vUv; varying float vShade; varying float vBright; varying float vEdge;
                    #define ALPHA ${MIST.alpha.toFixed(4)}
                    #define GLOW ${MIST.glow.toFixed(3)}
                    #define EDGE ${MIST.edge.toFixed(3)}
                    void main() {
                      float a = texture2D(uTex, vUv).a;
                      float w = clamp((vShade + 0.4) / 1.4, 0.0, 1.0);
                      vec3 col = w < 0.5 ? mix(uShadow, uMid, w * 2.0) : mix(uMid, uLit, (w - 0.5) * 2.0);
                      float e = mix(1.0, vEdge, clamp(EDGE - 1.0, 0.0, 1.0));
                      gl_FragColor = vec4(col * GLOW * vBright * e, a * ALPHA);   // additive: rgb × alfa + tło
                    }`,
                  transparent: true,
                  depthWrite: false,
                  depthTest: true,
                  blending: THREE.AdditiveBlending,
                });
                const mist = new THREE.Mesh(mg, mistMat);
                mist.frustumCulled = false;
                mist.renderOrder = 2;
                root.add(mist);
              }
            }

            {
              const bb = new THREE.Box3().setFromObject(gltf.scene);
              const sz = bb.getSize(new THREE.Vector3());
              const crownW = Math.max(sz.x, sz.z);
              crownCenter.set(0, (treeHeight * (BLOSSOM_FROM + 1) * 0.5 + treeHeight * 0.05) * TREE_STRETCH, 0);
              const gm = new THREE.ShaderMaterial({
                uniforms: { uCol: { value: new THREE.Color(PALETTE.pinkSoft) }, uK: { value: CROWN_GLOW } },
                vertexShader: `
                  varying vec2 vUv;
                  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
                fragmentShader: `
                  uniform vec3 uCol; uniform float uK;
                  varying vec2 vUv;
                  void main() {
                    float r = length(vUv * 2.0 - 1.0);
                    float a = exp(-r * r * 3.2) * uK;
                    gl_FragColor = vec4(uCol * a, a);
                  }`,
                transparent: true,
                depthWrite: false,
                blending: THREE.AdditiveBlending,
              });
              const glowSize = crownW * CROWN_GLOW_SIZE;
              crownGlow = new THREE.Mesh(new THREE.PlaneGeometry(glowSize, glowSize), gm);
              crownGlow.renderOrder = 0;
              root.add(crownGlow);
            }

            // ── pagórek ────────────────────────────────────────────────
            // Drzewo stojące na płaskim zerze wygląda jak wklejone. Kopuła
            // z siatki 120×120, wysokość liczona funkcją, a nie z tekstury —
            // ta sama funkcja sadza potem opadłe płatki na zboczu.
            const mR = fitSize * MOUND_R;
            const mH = treeHeight * MOUND_H;
            // Promień „eliptyczny": wyspa jest wydłużona wzdłuż X, więc
            // odległość liczymy po ściśniętej osi. Ta sama miara idzie do
            // wysokości, koloru i rozrzutu płatków.
            const moundT = (x: number, z: number) =>
              Math.min(Math.hypot(x / MOUND_STRETCH, z) / mR, 1);
            const moundAt = (x: number, z: number) => {
              const t = moundT(x, z);
              // Płaski szczyt: kopuła zaczyna opadać dopiero za MOUND_TOP,
              // żeby drzewo stało na półce, a nie na czubku
              const ts = Math.max(t - MOUND_TOP, 0) / (1 - MOUND_TOP);
              const dome = 0.5 * Math.cos(ts * Math.PI) + 0.5;
              const bump = Math.sin(x * 1.7 + z * 0.9) * Math.cos(z * 1.3 - x * 0.6);
              return mH * (dome + bump * MOUND_BUMP * dome);
            };

            // Krążek, nie kwadrat: przy kwadratowej siatce widać proste
            // krawędzie podłoża, choćby kolor gasł do tła. RingGeometry
            // z wewnętrznym promieniem 0 daje podziały wzdłuż promienia,
            // których CircleGeometry nie ma (tam środek to jeden wierzchołek).
            const mGeo = new THREE.RingGeometry(0, mR * 1.35 * MOUND_STRETCH, 128, 48);
            mGeo.rotateX(-Math.PI / 2);
            const mp = mGeo.attributes.position;
            const mc = new Float32Array(mp.count * 3);
            const cTop = new THREE.Color(PALETTE.pinkDeep);   // grzbiet, blisko pnia – łapie róż korony
            const cLow = new THREE.Color(PALETTE.inkHaze);    // zbocze – zimne jak woda
            const tmp = new THREE.Color();
            for (let i = 0; i < mp.count; i++) {
              const x = mp.getX(i), z = mp.getZ(i);
              const t = moundT(x, z);
              mp.setY(i, moundAt(x, z));
              tmp.copy(cLow).lerp(cTop, Math.pow(1 - t, 2.2));
              // Wygaszanie rozciągnięte na całe zbocze, nie tylko na rant.
              // Pagórek oglądamy pod ostrym kątem, więc ostatnie procenty
              // promienia to na ekranie kilka pikseli i krótka rampa czyta
              // się jako narysowana elipsa.
              // Odkąd jest woda, rant i tak jest pod powierzchnią — wygaszanie
              // może być łagodne, inaczej całe zbocze robi się czarną bryłą.
              const f = Math.min(Math.max((1.0 - t) / 0.5, 0), 1);
              tmp.multiplyScalar(f * f * (3 - 2 * f));
              mc[i * 3] = tmp.r; mc[i * 3 + 1] = tmp.g; mc[i * 3 + 2] = tmp.b;
            }
            mGeo.setAttribute('color', new THREE.BufferAttribute(mc, 3));
            mGeo.computeVertexNormals();
            // Lambert, nie Standard: PBR dokłada 4% odbicia lustrzanego
            // niezależnie od albedo, więc przy mocnym kluczu całe zbocze
            // dostawało stałe szare dno ~24/255 i wygaszanie do czerni nic
            // nie dawało. Lambert liczy samo rozproszenie.
            const mound = new THREE.Mesh(mGeo, new THREE.MeshLambertMaterial({
              vertexColors: true,
            }));
            mound.position.y = -mH * 0.45;   // pień wchodzi w zbocze, nie stoi na nim
            mound.layers.enable(LAYER_OCCLUDER);
            root.add(mound);

            // ── woda ───────────────────────────────────────────────────
            // Reflector renderuje scenę drugi raz z kamery odbitej względem
            // tafli. Dlatego trzyma się małej rozdzielczości i dlatego woda
            // powstaje po drzewie — musi mieć co odbijać.
            const waterY = mound.position.y + mH * WATER_LEVEL;
            const waterR = fitSize * 14;   // horyzont daleko, żeby nie rysował kreski
            water = new Reflector(new THREE.PlaneGeometry(waterR, waterR), {
              textureWidth: WATER_RES,
              textureHeight: WATER_RES,
              color: 0xd8cff0,   // odbicie jasne – warstwa tafli i tak je tłumi
            });
            water.rotation.x = -Math.PI / 2;
            water.position.y = waterY;
            root.add(water);
            // Odbicie faluje: łatka na shader Reflectora – do próbkowania
            // tekstury odbicia dokładamy przesunięcie z szumu w przestrzeni
            // świata. Reflector trzyma shader w zwykłych stringach, więc
            // podmieniamy fragmenty; jeśli kiedyś three zmieni ten kod,
            // podmiana po prostu nie zajdzie i woda zostanie gładka.
            {
              const wm = water.material as THREE.ShaderMaterial;
              wm.uniforms.uTime = uTime;
              wm.uniforms.uWaveAmp = { value: WATER_WAVE.amp };
              wm.uniforms.uWaveFreq = { value: WATER_WAVE.freq };
              wm.uniforms.uWaveSpeed = { value: WATER_WAVE.speed };
              wm.vertexShader = wm.vertexShader
                .replace('varying vec4 vUv;', 'varying vec4 vUv;\n\t\tvarying vec3 vWorld;')
                .replace('vUv = textureMatrix * vec4( position, 1.0 );',
                  'vUv = textureMatrix * vec4( position, 1.0 );\n\t\t\tvWorld = (modelMatrix * vec4( position, 1.0 )).xyz;');
              wm.fragmentShader = wm.fragmentShader
                .replace('varying vec4 vUv;', `varying vec4 vUv;
		varying vec3 vWorld;
		uniform float uTime, uWaveAmp, uWaveFreq, uWaveSpeed;
		float whash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
		float wnoise(vec2 x) {
			vec2 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
			return mix(mix(whash(i), whash(i + vec2(1,0)), f.x), mix(whash(i + vec2(0,1)), whash(i + vec2(1,1)), f.x), f.y);
		}
		float wfbm(vec2 p) {
			float a = 0.5, s = 0.0;
			for (int k = 0; k < 3; k++) { s += a * wnoise(p); p = p * 2.1 + 3.7; a *= 0.5; }
			return s - 0.5;
		}`)
                .replace('vec4 base = texture2DProj( tDiffuse, vUv );', `float wt = uTime * uWaveSpeed;
			vec2 wp = vWorld.xz * uWaveFreq;
			vec2 wave = vec2(wfbm(wp + vec2(wt, -wt * 0.7)), wfbm(wp * 1.3 + vec2(-wt * 0.6, wt))) * uWaveAmp;
			vec4 wuv = vUv;
			wuv.xy += wave * vUv.w;   // współrzędne są projekcyjne – offset skalujemy przez w
			vec4 base = texture2DProj( tDiffuse, wuv );`);
              wm.needsUpdate = true;
            }
            // Najgłębszy wrapper (wszystkie późniejsze owijają ten): w klatce
            // nieparzystej odbicie nie jest przeliczane, tekstura zostaje z
            // poprzedniej. Kamera między klatkami rusza się o ułamek, więc
            // przesunięcia nie widać.
            {
              const pass = water.onBeforeRender;
              water.onBeforeRender = (...args) => {
                if (frame & 1) return;
                pass.apply(water, args);
              };
            }

            // ── tło ze zdjęcia ─────────────────────────────────────────
            if (BACKDROP.enabled) {
              backdropDist = waterR * 0.5 * 0.96;
              const bTex = new THREE.TextureLoader().load(BACKDROP.src);
              bTex.colorSpace = THREE.SRGBColorSpace;
              bTex.wrapS = THREE.ClampToEdgeWrapping;
              bTex.anisotropy = 8;
              backdropMat = new THREE.ShaderMaterial({
                uniforms: {
                  uMap: { value: bTex },
                  uOffset: { value: 0 },
                  uPlaneAspect: { value: BACKDROP.aspect },
                  uImgAspect: { value: BACKDROP.aspect },
                },
                vertexShader: `
                  varying vec2 vUv;
                  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
                fragmentShader: `
                  uniform sampler2D uMap;
                  uniform float uOffset, uPlaneAspect, uImgAspect;
                  varying vec2 vUv;
                  void main() {
                    // cover: płaszczyzna szersza niż obrazek – przycinamy
                    // obrazek w pionie, węższa – w poziomie. Bez tego obrazek
                    // rozciągałby się do kształtu płaszczyzny.
                    vec2 uv = vUv;
                    float s = uPlaneAspect / uImgAspect;
                    if (s > 1.0) uv.y = (uv.y - 0.5) / s + 0.5;
                    else         uv.x = (uv.x - 0.5) * s + 0.5;
                    uv.x += uOffset;
                    gl_FragColor = texture2D(uMap, uv);
                  }`,
                transparent: true,
                depthWrite: false,
                side: THREE.DoubleSide,   // Reflector patrzy od spodu
              });
              backdrop = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), backdropMat);
              backdrop.renderOrder = -4;
              backdrop.frustumCulled = false;
              root.add(backdrop);
              backdropWaterY = waterY;
              fitBackdrop();
            }

            // ── góry ───────────────────────────────────────────────────
            // Walec dookoła sceny, oglądany od środka. Tekstura powtarzana
            // lustrzanie — zwykłe powtórzenie zostawia szew tam, gdzie lewa
            // i prawa krawędź obrazka się nie zgadzają. Stoi tuż przed
            // krawędzią wody, gdzie tafla i tak gaśnie do tła, a podstawa
            // ma w teksturze wpisaną mgłę w kolorze wody.
            if (!BACKDROP.enabled) {
              const mR2 = waterR * 0.5 * 0.96;
              if (MOUNTAINS_3D.enabled) {
                // Pierścień z Blendera. Wczytywany osobno – nie blokuje sceny;
                // do czasu wczytania (i przy braku pliku) stoi walec niżej.
                mountainMat = new THREE.ShaderMaterial({
                  uniforms: {
                    uInk: { value: new THREE.Color(PALETTE.inkDeep) },
                    uMid: { value: new THREE.Color(PALETTE.inkMid) },
                    uHaze: { value: new THREE.Color(PALETTE.inkHaze) },
                    uMoonCol: { value: new THREE.Color(MOON_COLOR) },
                    uMoonDir: { value: new THREE.Vector3(0, 0.3, -1) },
                    uMoonVis: { value: 1 },
                    uFog: { value: MOUNTAINS_3D.fog },
                    uRim: { value: MOUNTAINS_3D.moonRim },
                    uLift: { value: MOUNTAINS_3D.lift },
                    uSky: { value: MOUNTAINS_3D.sky },
                    uDepth: { value: MOUNTAINS_3D.depth },
                    uR: { value: mR2 },
                    uSkyCol: { value: new THREE.Color(PALETTE.cyanSoft) },
                    uH: { value: mR2 * 0.2 * MOUNTAINS_3D.height },
                    uWaterY: { value: waterY },
                    uDipDir: { value: new THREE.Vector2(0, 0) },   // kierunek (xz) na księżyc ze startu; (0,0) = bez obniżenia
                  },
                  vertexShader: `
                    uniform vec2 uDipDir;
                    uniform float uWaterY;
                    #define DIP ${MOUNTAINS_3D.moonDip.toFixed(3)}
                    #define DIPW ${Math.cos(MOUNTAINS_3D.moonDipWidth).toFixed(4)}
                    varying vec3 vN, vW;
                    void main() {
                      vec4 w = modelMatrix * vec4(position, 1.0);
                      // szczyty w stronę księżyca niższe: skalujemy wysokość nad wodą
                      if (length(uDipDir) > 0.5 && w.y > uWaterY) {
                        float a = dot(normalize(w.xz), uDipDir);
                        float k = 1.0 - DIP * smoothstep(DIPW, 1.0, a);
                        w.y = uWaterY + (w.y - uWaterY) * k;
                      }
                      vW = w.xyz;
                      vN = normalize(mat3(modelMatrix) * normal);
                      gl_Position = projectionMatrix * viewMatrix * w;
                    }`,
                  fragmentShader: `
                    uniform vec3 uInk, uMid, uHaze, uMoonCol, uMoonDir;
                    uniform float uMoonVis, uFog, uRim, uH, uWaterY, uLift, uSky, uDepth, uR;
                    uniform vec3 uSkyCol;
                    varying vec3 vN, vW;
                    void main() {
                      vec3 n = normalize(vN);
                      // wysokość nad wodą → jaśniejsze szczyty; zbocza od góry jaśniejsze
                      float h = clamp((vW.y - uWaterY) / uH, 0.0, 1.0);
                      float up = n.y * 0.5 + 0.5;
                      vec3 col = mix(uInk, uMid, h * 0.6 + up * 0.4) * uLift;
                      // światło nieba z góry: grzbiety i szczyty łapią zimny poblask,
                      // bez tego cały pierścień był jednolicie ciemny
                      col += uSkyCol * pow(up, 2.0) * (0.25 + 0.75 * h) * uSky * 0.4;
                      // kierunkowe od księżyca: zbocza zwrócone do niego łapią jego kolor
                      float ml = max(dot(n, normalize(uMoonDir)), 0.0);
                      col += uMoonCol * pow(ml, 2.5) * 0.35 * uRim * uMoonVis;
                      // Rozwarstwienie: plik ma trzy pasma na promieniach ~0.85 /
                      // 0.90 / 0.95. Perspektywa powietrzna – bliższe pasmo ciemne
                      // i kontrastowe, dalsze jaśniejsze, bardziej w mgle. Tak
                      // czytasz, że to kilka łańcuchów, nie jedna ściana.
                      float r = length(vW.xz) / uR;             // 0.7..1.02
                      float far = smoothstep(0.80, 0.98, r);
                      col = mix(col * (1.0 - 0.35 * uDepth), mix(col, uHaze, 0.55 * uDepth) * (1.0 + 0.35 * uDepth), far);
                      // mgła: im niżej i dalej, tym bardziej w kolorze mgiełki
                      float fog = (1.0 - h) * uFog * (0.6 + 0.4 * far);
                      col = mix(col, uHaze, fog);
                      gl_FragColor = vec4(col, 1.0);
                    }`,
                  fog: false,
                });
                const loader = new GLTFLoader();
                loader.setDRACOLoader(draco);
                loader.load(MOUNTAINS_3D.src, (g: { scene: THREE.Group }) => {
                  if (disposed) return;
                  let geo: THREE.BufferGeometry | null = null;
                  g.scene.traverse((o: THREE.Object3D) => { const m = o as THREE.Mesh; if (m.isMesh && !geo) geo = m.geometry; });
                  if (!geo || !mountainMat) return;
                  const ring = new THREE.Mesh(geo, mountainMat);
                  ring.scale.set(mR2, mR2 * MOUNTAINS_3D.height, mR2);   // promień 1 w pliku = horyzont
                  ring.position.y = waterY;
                  ring.rotation.y = MOUNTAINS_3D.rotate;
                  ring.renderOrder = -1;
                  ring.frustumCulled = false;
                  root.add(ring);
                  if (mountainsTex) mountainsTex.visible = false;   // walec już niepotrzebny
                });
              }
              const mTex = new THREE.TextureLoader().load('/scene/mountains.webp');
              mTex.colorSpace = THREE.SRGBColorSpace;
              mTex.wrapS = THREE.MirroredRepeatWrapping;
              mTex.repeat.x = MOUNTAIN_REPEAT;
              const mH2 = treeHeight * MOUNTAIN_H;
              const mountains = new THREE.Mesh(
                new THREE.CylinderGeometry(mR2, mR2, mH2, 96, 1, true),
                new THREE.MeshBasicMaterial({
                  map: mTex,
                  color: 0xffffff,   // obrazek już w palecie (granat → stalowy cyjan)
                  transparent: true,
                  side: THREE.BackSide,
                  depthWrite: false,
                  fog: false,
                })
              );
              mountains.position.y = waterY + mH2 * 0.5 - mH2 * 0.3;   // podstawa głęboko pod wodą
              // oś lustra poza kadrem startowym – inaczej szczyty układają
              // się symetrycznie po obu stronach drzewa
              mountains.rotation.y = Math.PI / MOUNTAIN_REPEAT * 0.5;
              mountains.renderOrder = -1;   // po gwiazdach, przed wodą
              root.add(mountains);
              mountainsTex = mountains;
              // Chmury: walec o włos większy, wyżej. Zamiast tekstury —
              // szum fbm w shaderze. Próbkowany po okręgu w przestrzeni
              // szumu, więc jest okresowy dookoła bez żadnego szwu, a czas
              // przesuwa go i powoli zmienia kształt. Obrazek chmur wyglądał
              // sztucznie: jedna klatka powtórzona cztery razy, twarde
              // krawędzie po wycinaniu i zero życia.
              const cH = treeHeight * CLOUD_H;
              const clouds = new THREE.Mesh(
                new THREE.CylinderGeometry(mR2 * 1.02, mR2 * 1.02, cH, 96, 1, true),
                new THREE.ShaderMaterial({
                  uniforms: {
                    uTime,
                    uDark: { value: new THREE.Color(PALETTE.inkDeep) },
                    uLight: { value: new THREE.Color(PALETTE.inkMid) },
                    uRim: { value: new THREE.Color(PALETTE.cyanSoft).multiplyScalar(0.7) },
                    uCover: { value: CLOUD_COVER },
                    uSoft: { value: CLOUD_SOFT },
                    uOpacity: { value: CLOUD_OPACITY },
                    uDrift: { value: CLOUD_DRIFT },
                    uEvolve: { value: CLOUD_EVOLVE },
                    uTop: { value: 0.95 },   // górna granica pasa chmur (uv.y); co klatkę pod dolną krawędź księżyca
                    uMoonAz: { value: MOON_AZIMUTH },
                    uMoonCol: { value: new THREE.Color(MOON_COLOR) },
                    uMoonVis: { value: 1 },
                  },
                  vertexShader: `
                    varying vec2 vUv;
                    void main() {
                      vUv = uv;
                      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
                    }`,
                  fragmentShader: `
                    uniform float uTime, uCover, uSoft, uOpacity, uDrift, uEvolve, uMoonAz, uMoonVis, uTop;
                    uniform vec3 uDark, uLight, uRim, uMoonCol;
                    varying vec2 vUv;
                    float hash(vec3 p) {
                      p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
                      p *= 17.0;
                      return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
                    }
                    float noise(vec3 x) {
                      vec3 i = floor(x), f = fract(x);
                      f = f * f * (3.0 - 2.0 * f);
                      return mix(
                        mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x),
                            mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
                        mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
                            mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
                    }
                    float fbm(vec3 p) {
                      float a = 0.5, s = 0.0;
                      for (int i = 0; i < 4; i++) {
                        s += a * noise(p);
                        p = p * 2.03 + vec3(3.1, 1.7, 0.9);
                        a *= 0.5;
                      }
                      return s;
                    }
                    void main() {
                      // okrąg w przestrzeni szumu = brak szwu dookoła walca
                      float ang = vUv.x * 6.2831853 + uTime * uDrift;
                      float R = 3.2;
                      vec3 p = vec3(cos(ang) * R, sin(ang) * R, vUv.y * 2.6 + uTime * uEvolve);
                      float n = fbm(p) + 0.12 * fbm(p * 3.1 + 7.0) - 0.06;
                      // chmury żyją w pasie: nic przy samych szczytach gór,
                      // rzednące ku górze i kończące się POD księżycem (uTop) –
                      // mają płynąć pod nim, nie przez niego
                      float band = smoothstep(0.02, 0.22, vUv.y) * (1.0 - smoothstep(uTop - 0.15, uTop, vUv.y));
                      float d = smoothstep(uCover, uCover + uSoft, n) * band;
                      // cieniowanie: gęstsze partie ciemniejsze, brzegi
                      // podświetlone – jak od blasku za chmurą
                      float thick = smoothstep(uCover, uCover + 0.45, n);
                      float rim = d * (1.0 - thick);
                      vec3 col = mix(uLight, uDark, thick);
                      col = mix(col, uRim, rim * 0.55);
                      // od strony księżyca chmury łapią jego kolor, brzegi
                      // najmocniej – CylinderGeometry ma u=0 na +Z, tak jak
                      // nasz azymut, więc kąt czyta się wprost z uv
                      float lit = pow(max(cos(vUv.x * 6.2831853 - uMoonAz), 0.0), 3.0);
                      col = mix(col, uMoonCol, lit * (0.35 + 0.65 * rim) * uMoonVis);
                      gl_FragColor = vec4(col, d * uOpacity);
                    }`,
                  transparent: true,
                  side: THREE.BackSide,
                  depthWrite: false,
                })
              );
              clouds.position.y = waterY + mH2 * 0.35 + cH * 0.5;
              cloudGeom.r = mR2 * 1.02; cloudGeom.y0 = clouds.position.y - cH * 0.5; cloudGeom.h = cH;
              clouds.renderOrder = -2;      // za górami, przed gwiazdami
              if (CLOUDS) root.add(clouds);
              cloudMat = clouds.material as THREE.ShaderMaterial;

              // Księżyc: tarcza + poświata, obie zawsze zwrócone do kamery
              // (ustawiane w pętli). Góry nie piszą głębi, więc kolejność
              // rysowania robi za zasłanianie: tarcza idzie przed nimi.
              const moonR = treeHeight * MOON_SIZE * 10 * 0.5;
              // Tarcza z obrazka (public/scene/moon.webp, z własną alfą i
              // poświatą przy brzegu); wcześniejsza proceduralna miała plamy
              // jak z kałuży. Halo pod spodem zostaje, tylko słabsze.
              let moon: THREE.Mesh;
              let moonMat: THREE.Material;
              if (BLOB.enabled) {
                const toV3 = (hex: number) => new THREE.Vector3(((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255);
                const blobMat = new THREE.ShaderMaterial({
                  uniforms: {
                    uTime,
                    uWobble: { value: BLOB.wobble },
                    uSpeed: { value: BLOB.speed },
                    uRipple: { value: BLOB.ripple },
                    uRippleFreq: { value: BLOB.rippleFreq },
                    uRippleSpeed: { value: BLOB.rippleSpeed },
                    uShift: { value: BLOB.shift },
                    uGloss: { value: BLOB.gloss },
                    uC0: { value: toV3(BLOB.colors[0]) },
                    uC1: { value: toV3(BLOB.colors[1]) },
                    uC2: { value: toV3(BLOB.colors[2]) },
                    uC3: { value: toV3(BLOB.colors[3]) },
                    uMoonTex: { value: (() => { const t = new THREE.TextureLoader().load('/scene/moon.webp'); t.colorSpace = THREE.SRGBColorSpace; return t; })() },
                    uMoonMix: { value: BLOB.moonSurface },
                    uMoonContrast: { value: BLOB.moonContrast },
                  },
                  vertexShader: `
                    uniform float uTime, uWobble, uSpeed, uRipple, uRippleFreq, uRippleSpeed;
                    varying vec3 vN, vV, vP;
                    float hash(vec3 p) {
                      p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3)); p *= 17.0;
                      return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
                    }
                    float noise(vec3 x) {
                      vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
                      return mix(
                        mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
                        mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
                    }
                    float fbm(vec3 p) {
                      float a = 0.5, s = 0.0;
                      for (int i = 0; i < 4; i++) { s += a * noise(p); p = p * 2.1 + 3.7; a *= 0.5; }
                      return s;
                    }
                    // Przemieszczenie wzdłuż normalnej: duże wolne garby (fbm)
                    // plus drobne, szybsze fale – to one robią falującą krawędź.
                    // Drobne fale to szum o wyższej częstotliwości, nie czysty
                    // sinus: sinus dawał równe ząbki jak na zębatce.
                    float disp(vec3 n, float t) {
                      float big = fbm(n * 1.6 + vec3(t * 0.5, t * 0.3, -t * 0.4)) - 0.5;
                      float tr = uTime * uRippleSpeed;
                      float small = fbm(n * uRippleFreq + vec3(-tr * 0.7, tr * 0.9, tr * 0.5)) - 0.5;
                      return big * uWobble + small * uRipple * 2.0;
                    }
                    void main() {
                      // normalna liczona z różnic skończonych, żeby odblask
                      // szedł po garbach i falach
                      vec3 n = normalize(position);
                      float t = uTime * uSpeed;
                      // Obrys ma zostać kołem jak u księżyca: falowanie gaśnie
                      // tam, gdzie powierzchnia jest styczna do kierunku
                      // patrzenia (= na konturze), a żyje na środku tarczy.
                      vec3 wn = normalize(mat3(modelMatrix) * n);
                      vec3 toCam = normalize(cameraPosition - (modelMatrix * vec4(position, 1.0)).xyz);
                      float face = pow(max(dot(wn, toCam), 0.0), 1.6);
                      float d = disp(n, t) * face;
                      vec3 p = position + n * d * length(position);
                      float e = 0.02;
                      vec3 tx = normalize(cross(n, vec3(0.0, 1.0, 0.0) + vec3(0.01)));
                      vec3 ty = normalize(cross(n, tx));
                      vec3 nx = normalize(n + tx * e), ny = normalize(n + ty * e);
                      vec3 px = nx * (1.0 + disp(nx, t) * face), py = ny * (1.0 + disp(ny, t) * face);
                      vec3 pn = n * (1.0 + d);
                      vec3 nn = normalize(cross(px - pn, py - pn));
                      if (dot(nn, n) < 0.0) nn = -nn;
                      vec4 mv = modelViewMatrix * vec4(p, 1.0);
                      vN = normalize(normalMatrix * nn);
                      vV = normalize(-mv.xyz);
                      vP = p / length(position);
                      gl_Position = projectionMatrix * mv;
                    }`,
                  fragmentShader: `
                    uniform float uTime, uShift, uGloss, uMoonMix, uMoonContrast;
                    uniform vec3 uC0, uC1, uC2, uC3;
                    uniform sampler2D uMoonTex;
                    varying vec3 vN, vV, vP;
                    vec3 ramp(float t) {
                      t = fract(t);
                      float k = t * 4.0;
                      vec3 a = k < 1.0 ? uC0 : k < 2.0 ? uC1 : k < 3.0 ? uC2 : uC3;
                      vec3 b = k < 1.0 ? uC1 : k < 2.0 ? uC2 : k < 3.0 ? uC3 : uC0;
                      float f = fract(k); f = f * f * (3.0 - 2.0 * f);
                      return mix(a, b, f);
                    }
                    void main() {
                      // Perła, nie lakier: jasna w środku, pastelowe plamy
                      // koloru wędrują po bryle, brzegi nabierają nasycenia.
                      // Pierwsza wersja miała ciemny środek i kolor z fresnela
                      // – wyszła jak bańka oleju, nie jak u Off+Brand.
                      vec3 n = normalize(vN), v = normalize(vV);
                      float ndv = max(dot(n, v), 0.0);
                      float fres = pow(1.0 - ndv, 2.0);
                      float t = uTime * uShift;
                      // plamy koloru: pozycja na bryle + wolny obrót
                      float ang = atan(vP.z, vP.x) * 0.5 + vP.y * 0.9 + t * 0.35;
                      vec3 col = ramp(ang / 6.2831853 + 0.15 * sin(vP.y * 2.0 + t * 0.6));
                      // druga, przesunięta warstwa – żeby nie było widać jednego pasma
                      col = mix(col, ramp(-ang / 6.2831853 * 0.7 + 0.5 + 0.1 * sin(vP.x * 3.0 - t * 0.4)), 0.4);
                      // struktura księżyca: zdjęcie tarczy próbkowane po normalnej
                      // w przestrzeni widoku – środek kuli = środek tarczy, brzeg = brzeg
                      vec2 muv = n.xy * 0.4 + 0.5;
                      float lum = texture2D(uMoonTex, muv).r;
                      lum = clamp((lum - 0.5) * uMoonContrast + 0.5, 0.0, 1.0);
                      col *= mix(1.0, mix(0.45, 1.15, lum), uMoonMix);
                      // rozległy, miękki odblask – ciepła biel z góry-prawej
                      vec3 l = normalize(vec3(0.55, 0.7, 0.75));
                      float d = max(dot(n, l), 0.0);
                      col = mix(col, vec3(1.0, 0.97, 0.9), pow(d, 3.0) * 0.8 * uGloss);
                      // brzeg: więcej nasycenia, lekko ciemniej na samym konturze
                      float gray = dot(col, vec3(0.3, 0.59, 0.11));
                      col = mix(col, col + (col - gray) * 0.9, fres);
                      col *= 1.0 - 0.3 * pow(fres, 3.0);
                      // ostry mały błysk
                      vec3 h = normalize(l + v);
                      col += vec3(1.0) * pow(max(dot(n, h), 0.0), 90.0) * 0.5 * uGloss;
                      gl_FragColor = vec4(col, 1.0);
                    }`,
                  transparent: false,
                });
                moon = new THREE.Mesh(new THREE.SphereGeometry(moonR * BLOB.scale, 160, 120), blobMat);
                moonMat = blobMat;
              } else {
                const moonTex = new THREE.TextureLoader().load('/scene/moon.webp');
                moonTex.colorSpace = THREE.SRGBColorSpace;
                moonMat = new THREE.MeshBasicMaterial({
                  map: moonTex,
                  color: hexScale(MOON_COLOR, MOON_DISC),   // obrazek jest szary; tarcza ciemniejsza od poświaty
                  transparent: true,
                  depthWrite: false,
                });
                moon = new THREE.Mesh(new THREE.PlaneGeometry(moonR * 2.5, moonR * 2.5), moonMat);  // ×2.5: w obrazku tarcza ma ~80% szerokości
              }
              const haloMat = new THREE.ShaderMaterial({
                uniforms: { uCol: { value: new THREE.Color(MOON_COLOR) }, uK: { value: MOON_GLOW } },
                vertexShader: `
                  varying vec2 vUv;
                  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
                fragmentShader: `
                  uniform vec3 uCol; uniform float uK;
                  varying vec2 vUv;
                  void main() {
                    float r = length(vUv * 2.0 - 1.0);
                    // Poświata: ciemna tarcza, jasny pierścień tuż przy brzegu,
                    // potem długie wygaszanie. Bez pierścienia ciemna tarcza
                    // wyglądała jak dziura w jasnej plamie.
                    float a = exp(-r * ${MOON_GLOW_SPREAD.toFixed(2)}) * uK;
                    a += smoothstep(0.26, 0.30, r) * (1.0 - smoothstep(0.30, 0.42, r)) * uK * ${MOON_RING.toFixed(2)};
                    ${BLOB.enabled ? 'a *= smoothstep(0.20, 0.30, r);   // blob jest nieprzezroczysty – halo tylko wokół' : ''}
                    gl_FragColor = vec4(uCol * a, a);
                  }`,
                transparent: true,
                depthWrite: false,
                blending: THREE.AdditiveBlending,
              });
              const halo = new THREE.Mesh(new THREE.PlaneGeometry(moonR * 7, moonR * 7), haloMat);
              // Cały za górami: pierścień sięga promienia 1.02·mR2, a kula ma
              // własny promień – środek musi stać dalej o cały ten promień,
              // inaczej przód kuli wchodzi w pasmo i góry ją przecinają.
              // Odsunięcie kompensujemy skalą, żeby rozmiar w kadrze został.
              // Uwaga na sprzężenie: skala rośnie z odległością, więc rośnie
              // też promień – przód kuli = d − R·(d/near). Warunek
              // przód ≥ L daje d ≥ L / (1 − R/near). Poprzednia wersja
              // liczyła odsunięcie dla promienia sprzed skalowania i kula
              // dalej wchodziła w chmury i góry.
              const near = mR2 * 1.04;
              const blobR = moonR * (BLOB.enabled ? BLOB.scale : 1);
              const L = mR2 * 1.02 * 1.06;                 // za walcem chmur, z zapasem
              moonDist = L / Math.max(1 - blobR / near, 0.3);
              const far = moonDist / near;
              moon.scale.multiplyScalar(far);
              halo.scale.multiplyScalar(far);
              const moonY = waterY + mH2 * 0.5 + moonR * far * (2.0 * MOON_ELEV - 1.0);
              moon.position.set(Math.sin(MOON_AZIMUTH) * moonDist, moonY, Math.cos(MOON_AZIMUTH) * moonDist);
              halo.position.copy(moon.position);
              moonBaseY = moonY;
              moonRise = moonR * far * 2 * MOON_RISE;
              moonEdgeR = blobR * far * (1 + (BLOB.enabled ? BLOB.wobble : 0));   // najniższy punkt kuli pod środkiem
              moon.renderOrder = -2.6;
              halo.renderOrder = -2.5;
              root.add(moon, halo);
              moonBillboards = [moon, halo];
              if (BLOB.enabled && BLOB.moonBehind > 0) {
                const discTex = new THREE.TextureLoader().load('/scene/moon.webp');
                discTex.colorSpace = THREE.SRGBColorSpace;
                const discR = moonR * BLOB.scale * BLOB.moonBehind;
                const disc = new THREE.Mesh(
                  new THREE.PlaneGeometry(discR * 2.5, discR * 2.5),   // ×2.5: w obrazku tarcza ma ~80% szerokości
                  new THREE.MeshBasicMaterial({
                    map: discTex,
                    color: hexScale(MOON_COLOR, BLOB.moonDim),
                    transparent: true,
                    depthWrite: false,
                  })
                );
                // dalej od kamery niż tylna ściana bloba – inaczej płaszczyzna
                // przecinałaby kulę
                disc.userData.back = moonR * BLOB.scale * 1.25;
                disc.renderOrder = -2.7;
                root.add(disc);
                moonBillboards.push(disc);
              }
              moonMats.disc = moonMat;
              moonMats.halo = haloMat;

              // Do odbicia nie wchodzą – z daleka i tak byłyby smugą,
              // a Reflector nie lubi przezroczystych walców wokół siebie.
              if (water) {
                const pass = water.onBeforeRender;
                water.onBeforeRender = (...args) => {
                  // góry zostają w odbiciu; chmury i księżyc nie (chmury:
                  // drugi przebieg najcięższego shadera w scenie; księżyc:
                  // lustrzana tarcza wyglądała jak czerwone koło na wodzie)
                  clouds.visible = false;
                  // księżyc też: lustrzana tarcza pod horyzontem wygląda jak
                  // czerwone koło na wodzie; odbicie robi smuga w shaderze tafli
                  for (const b of moonBillboards) b.visible = false;
                  pass.apply(water, args);
                  clouds.visible = CLOUDS;
                  for (const b of moonBillboards) b.visible = true;
                };
              }
            }

            // Tafla: sam Reflector daje czerń wszędzie tam, gdzie odbija
            // puste niebo, więc wody nie było widać. Ta warstwa nad nim
            // maluje ton wody (głębia blisko, mgiełka przy horyzoncie),
            // różową poświatę pod drzewem i zmarszczki; odbicie prześwituje
            // przez nią, a przy krawędzi płaszczyzny kolor zlewa się z tłem.
            const surface = new THREE.Mesh(
              new THREE.PlaneGeometry(waterR, waterR),
              new THREE.ShaderMaterial({
                uniforms: {
                  uTime,
                  uCol: { value: new THREE.Color(PALETTE.pink) },      // poświata drzewa na tafli
                  uDeep: { value: new THREE.Color(PALETTE.inkDeep) },
                  uHaze: { value: new THREE.Color(PALETTE.inkHaze) },
                  uCam: { value: new THREE.Vector3() },
                  uMoonDir: { value: new THREE.Vector2(Math.sin(MOON_AZIMUTH), Math.cos(MOON_AZIMUTH)) },
                  uMoonCol: { value: new THREE.Color(MOON_COLOR) },
                  uMoonVis: { value: 1 },
                  uBg: { value: new THREE.Color(PALETTE.inkDeep) },
                  uFar: { value: waterR * 0.5 },
                  uFwd: { value: new THREE.Vector2(0, -1) },
                },
                vertexShader: `
                  varying vec2 vW;
                  void main() {
                    vec4 wp = modelMatrix * vec4(position, 1.0);
                    vW = wp.xz;
                    gl_Position = projectionMatrix * viewMatrix * wp;
                  }`,
                fragmentShader: `
                  uniform float uTime;
                  uniform vec3 uCol, uDeep, uHaze, uBg;
                  uniform float uFar;
                  uniform vec2 uFwd;
                  uniform vec3 uCam;
                  uniform vec2 uMoonDir;
                  uniform vec3 uMoonCol;
                  uniform float uMoonVis;
                  varying vec2 vW;
                  void main() {
                    float d = length(vW);
                    // Pasy w układzie kamery: py rośnie w głąb kadru, px
                    // w bok. Pasy przybite do osi świata przy obrocie raz
                    // leżały w poprzek, raz wzdłuż ekranu.
                    float py = dot(vW, uFwd);
                    float px = dot(vW, vec2(-uFwd.y, uFwd.x));
                    float far = smoothstep(0.0, uFar * 0.7, d);
                    vec3 tone = mix(uDeep, uHaze, far);
                    // poświata drzewa na wodzie
                    float pool = exp(-d * 0.28);
                    // Wersja izotropowa (sześć fal co 60°) przestała
                    // wyglądać jak fale — zostają poziome pasy.
                    float b = sin(py * 3.1 + uTime * 0.7)
                            + 0.7 * sin(py * 6.7 - uTime * 1.1 + px * 0.9)
                            + 0.5 * sin(px * 0.9 + py * 1.4 + uTime * 0.5)
                            + 0.4 * sin(py * 9.1 + px * 1.3 + uTime * 0.9);
                    float streak = pow(max(b * 0.3 + 0.5, 0.0), 3.0);
                    vec3 col = tone
                             + uCol * pool * (0.10 + 0.22 * streak)
                             + uHaze * streak * 0.7 * (1.0 - far * 0.6);
                    // Smuga księżyca: jasna tam, gdzie kierunek od kamery do
                    // punktu na wodzie pokrywa się z kierunkiem na księżyc.
                    // Zależna od widza jak prawdziwe odbicie; zmarszczki ją
                    // rwą na poziome pasma. Reflector jej nie da — tarcza
                    // stoi za nieprzezroczystą mgiełką przy horyzoncie.
                    vec2 toP = normalize(vW - uCam.xz);
                    float along = max(dot(toP, uMoonDir), 0.0);
                    float lane = pow(along, 60.0);
                    float glint = lane * (0.35 + 0.65 * streak) * (0.25 + 0.75 * far);
                    col += uMoonCol * glint * 0.8 * uMoonVis;
                    // Warstwa nigdzie nie kryje w całości – przy horyzoncie
                    // ma prześwitywać odbicie gór.
                    float alpha = mix(0.6, 0.8, far);
                    // Brzeg płaszczyzny: odkąd horyzont zasłaniają góry,
                    // gaśnie tylko ostatni skrawek. Wcześniejszy szeroki
                    // spadek do czerni rysował ciemny pas pod górami.
                    float edge = 1.0 - smoothstep(uFar * 0.97, uFar, d);
                    gl_FragColor = vec4(mix(uBg, col, edge), mix(1.0, alpha, edge));
                  }`,
                transparent: true,
                depthWrite: false,
              })
            );
            surface.rotation.x = -Math.PI / 2;
            surface.position.y = waterY + 0.01;
            surface.renderOrder = 1;
            // Do przebiegu głębi pod napisem. Bierzemy tę płaszczyznę, nie
            // Reflector: on w onBeforeRender renderuje całe odbicie i drugi
            // przebieg podwoiłby najdroższy element sceny. Ta jest tylko
            // płaskim quadem, a głębię daje identyczną.
            surface.layers.enable(LAYER_OCCLUDER);
            root.add(surface);
            waterMat = surface.material as THREE.ShaderMaterial;
            surfaceMesh = surface;

            // ── tytuł ──────────────────────────────────────────────────
            // Czekamy na font: Unbounded dochodzi asynchronicznie, a canvas
            // 2D wypaliłby napis tym, co akurat jest pod ręką.
            document.fonts.ready.then(() => {
              if (disposed) return;
              const { tex, aspect, textFrac, count } = titleTexture(title, 0);
              titleTex = tex;
              const tw = fitSize * TITLE.width;
              const th = tw / aspect;        // wysokość JEDNEJ linijki (canvas na linijkę)
              titleMat = new THREE.ShaderMaterial({
                uniforms: {
                  uMap: { value: tex },
                  uSink: { value: 1 },
                  uOpacity: { value: 1 },
                },
                vertexShader: `
                  varying vec2 vUv;
                  void main() {
                    vUv = uv;
                    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
                  }`,
                fragmentShader: `
                  uniform sampler2D uMap;
                  uniform float uSink;
                  uniform float uOpacity;
                  varying vec2 vUv;
                  void main() {
                    // uSink zsuwa napis w dół względem płaszczyzny. Jej dolna
                    // krawędź leży na tafli, więc co zejdzie poniżej – tonie.
                    vec2 uv = vUv + vec2(0.0, uSink);
                    if (uv.y > 1.0) discard;
                    vec4 t = texture2D(uMap, uv);
                    gl_FragColor = vec4(t.rgb, t.a * uOpacity);
                  }`,
                transparent: true,
                depthWrite: false,
                side: THREE.DoubleSide,   // Reflector patrzy od spodu
              });
              // Każda linijka to osobna siatka z własną teksturą, ale wspólnymi
              // uniformami (uSink/uOpacity z titleMat) – pierwsza linijka jest
              // "titleMesh" i steruje całością w pętli, reszta dostaje te same
              // transformacje z poprawką na głębokość.
              titleW = tw;
              titleH = th;
              titleBottom = waterY + th * Math.min(TITLE.lift, 0) * textFrac;
              titleMesh = null;
              for (let i = 0; i < count; i++) {
                const mat = i === 0 ? titleMat : titleMat.clone();
                if (i > 0) {
                  const { tex: t2 } = titleTexture(title, i);
                  mat.uniforms.uMap.value = t2;
                  mat.uniforms.uOpacity = titleMat.uniforms.uOpacity;   // współdzielony obiekt; uSink zostaje osobny – linijki wynurzają się z przesunięciem
                }
                const m = new THREE.Mesh(new THREE.PlaneGeometry(tw, th), mat);
                m.position.y = titleBottom + th * 0.5;
                m.renderOrder = 1;
                // Warstwa 0 zostaje: kamera Reflectora widzi tylko ją i tylko tak
                // napis trafi do odbicia. Warstwa TITLE – do osobnego przebiegu.
                m.layers.enable(LAYER_TITLE);
                root.add(m);
                const depth = TITLE.lineDepth[i] ?? TITLE.dist;
                titleLineMeshes.push({ mesh: m, mat, depth, row: i, rows: count, flatPos: new THREE.Vector3(), flatScale: 1 });
                if (i === 0) titleMesh = m;
              }

              // W trybie fluid napis jest niewidoczny podczas renderu kadru,
              // żeby nie przeszedł przez smugę – ale w odbiciu ma być. Reflector
              // renderuje scenę w swoim onBeforeRender, więc na ten moment go
              // odsłaniamy. Lista obiektów zewnętrznego renderu jest już
              // zbudowana, więc zewnętrzny kadr go nie złapie.
              if (fluid && water) {
                for (const l of titleLineMeshes) l.mesh.visible = false;
                const pass = water.onBeforeRender;
                water.onBeforeRender = (...args) => {
                  for (const l of titleLineMeshes) l.mesh.visible = true;
                  pass.apply(water, args);
                  for (const l of titleLineMeshes) l.mesh.visible = false;
                };
              }
              // Odbicie: linijki stoją na różnych głębokościach, dopasowanych
              // do kadru GŁÓWNEJ kamery – lustro patrzy spod wody i dla niego
              // się rozjeżdżają (nachodzą na siebie). Na czas renderu odbicia
              // stawiamy je płasko, na płaszczyźnie referencyjnej.
              if (water) {
                const pass = water.onBeforeRender;
                const keepPos = new THREE.Vector3();
                let keepScale = 1;
                water.onBeforeRender = (...args) => {
                  const saved = titleLineMeshes.map((l) => ({ p: l.mesh.position.clone(), s: l.mesh.scale.x }));
                  for (const l of titleLineMeshes) { l.mesh.position.copy(l.flatPos); l.mesh.scale.setScalar(l.flatScale); l.mesh.updateMatrixWorld(); }
                  pass.apply(water, args);
                  titleLineMeshes.forEach((l, i) => { keepPos.copy(saved[i].p); keepScale = saved[i].s; l.mesh.position.copy(keepPos); l.mesh.scale.setScalar(keepScale); l.mesh.updateMatrixWorld(); });
                };
              }
            });

            // Opadłe płatki: te same karty, tylko płasko i z losowym obrotem
            // wokół pionu. Gęściej pod koroną niż przy krawędzi — stąd
            // wykładnik >1 zamiast równomiernego rozrzutu po kole.
            const fallen = new THREE.InstancedMesh(geo, mat, GROUND_PETALS);
            for (let i = 0; i < GROUND_PETALS; i++) {
              const a = Math.random() * Math.PI * 2;
              const d = Math.pow(Math.random(), 1.35) * mR * 1.25;
              const x = Math.cos(a) * d * MOUND_STRETCH, z = Math.sin(a) * d;
              dummy.position.set(x, moundAt(x, z) - mH * 0.45 + 0.02, z);
              // Kolejność 'YXZ': najpierw położyć płasko (X), potem obrócić
              // wokół pionu (Y). Domyślne 'XYZ' obracało wokół własnej osi
              // płatka PRZED położeniem – płatek 3D lądował na boku, pod
              // losowym kątem do tafli.
              dummy.rotation.set(-Math.PI / 2 + (Math.random() - 0.5) * 0.5,
                                 Math.random() * Math.PI * 2, 0, 'YXZ');
              const sc = size * (0.7 + Math.random() * 0.7);
              dummy.scale.set(sc, sc, sc);
              dummy.updateMatrix();
              fallen.setMatrixAt(i, dummy.matrix);
              tint.setHSL(PINK_HSL[0] + (Math.random() - 0.5) * 0.03, PINK_HSL[1] * 0.9, PINK_HSL[2] * 0.6 + Math.random() * 0.12);
              fallen.setColorAt(i, tint);
            }
            fallen.instanceMatrix.needsUpdate = true;
            if (fallen.instanceColor) fallen.instanceColor.needsUpdate = true;
            root.add(fallen);

            // ── płatki na wodzie ────────────────────────────────────────
            // Osobny materiał, bo wiatr z korony gaśnie przy ziemi
            // (smoothstep po wysokości) — te mają własny, powolny dryf
            // po tafli. Przesunięcie dokładane PO instanceMatrix, w
            // przestrzeni świata: karty leżą płasko, więc ich lokalne osie
            // nie pokrywają się ze światem.
            const floatMat = new THREE.MeshLambertMaterial({
              map: petalGeo3d ? null : petalMap,
              vertexColors: !!petalGeo3d,     // płatek 3D: kolor z wierzchołków
              side: THREE.DoubleSide,
              alphaTest: petalGeo3d ? 0 : 0.5,
              transparent: false,
              emissive: new THREE.Color(PALETTE.pink),
              emissiveIntensity: 0.08,
            });
            floatMatRef = floatMat;
            floatMat.onBeforeCompile = (shader) => {
              shader.uniforms.uTime = uTime;
              shader.uniforms.uDrift = { value: treeHeight * FLOAT_DRIFT };
              shader.vertexShader =
                'uniform float uTime;\nuniform float uDrift;\n' +
                shader.vertexShader.replace('#include <project_vertex>', `
                  vec4 mvPosition = vec4(transformed, 1.0);
                  #ifdef USE_INSTANCING
                    mvPosition = instanceMatrix * mvPosition;
                    vec3 iPos = instanceMatrix[3].xyz;
                    float ph = iPos.x * 0.5 + iPos.z * 0.7;
                    mvPosition.xyz += vec3(
                      sin(uTime * 0.35 + ph),
                      0.12 * sin(uTime * 1.3 + ph * 2.0),
                      cos(uTime * 0.28 + ph * 1.3)) * uDrift;
                  #endif
                  mvPosition = modelViewMatrix * mvPosition;
                  gl_Position = projectionMatrix * mvPosition;`);
            };
            const floating = new THREE.InstancedMesh(petalGeo3d ?? geo, floatMat, FLOAT_PETALS);
            const shore = mR * 0.95;
            for (let i = 0; i < FLOAT_PETALS; i++) {
              const a = Math.random() * Math.PI * 2;
              // od brzegu wyspy w głąb wody, gęściej blisko brzegu
              const d = shore + Math.pow(Math.random(), 1.6) * fitSize * 1.3;
              dummy.position.set(Math.cos(a) * d, waterY + 0.015, Math.sin(a) * d);
              dummy.rotation.set(-Math.PI / 2 + (Math.random() - 0.5) * 0.12,
                                 Math.random() * Math.PI * 2, 0, 'YXZ');   // patrz komentarz przy opadłych
              const sc = size * (0.6 + Math.random() * 0.6);
              dummy.scale.set(sc, sc, sc);
              dummy.updateMatrix();
              floating.setMatrixAt(i, dummy.matrix);
              if (petalGeo3d) {
                // kolor niesie siatka; tinta tylko lekko różnicuje jasność
                tint.setHSL(PINK_HSL[0], 0.5, 0.42 + Math.random() * 0.2);
              } else {
                tint.setHSL(PINK_HSL[0] + (Math.random() - 0.5) * 0.03, PINK_HSL[1] * 0.9, PINK_HSL[2] * 0.65 + Math.random() * 0.14);
              }
              floating.setColorAt(i, tint);
            }
            floating.instanceMatrix.needsUpdate = true;
            if (floating.instanceColor) floating.instanceColor.needsUpdate = true;
            floating.frustumCulled = false;
            root.add(floating);
            // Bez odbicia: płatek LEŻY na tafli, więc jego lustrzana kopia
            // pokrywałaby się z nim samym. Ale dryf w shaderze unosi go na
            // fali, przez co odbicie odsuwa się i od spodu (nieoświetlony
            // back face) wychodzi jako ciemny "cień" obok każdego płatka.
            if (water) {
              const pass = water.onBeforeRender;
              water.onBeforeRender = (...args) => {
                floating.visible = false;
                pass.apply(water, args);
                floating.visible = true;
              };
            }

            // ── płatki do zbliżenia ─────────────────────────────────────
            // Osobne siatki, nie instancje: tamte dryfują w vertex shaderze
            // i CPU nie zna ich pozycji, a kamera musi wiedzieć, na co patrzy.
            // Kołysanie i orientację liczy pętla, z tego samego powodu.
            {
              heroSize = size * HERO_PETAL.size;
              heroWaterY = waterY;
              const d = shore + fitSize * HERO_PETAL.offshore;
              heroAnchor.set(Math.cos(HERO_PETAL.azimuth) * d, 0, Math.sin(HERO_PETAL.azimuth) * d);
              const heroMat = new THREE.MeshStandardMaterial({
                map: petalGeo3d ? null : petalMap,
                vertexColors: !!petalGeo3d,
                roughness: 0.6,
                metalness: 0,
                side: THREE.DoubleSide,
                alphaTest: petalGeo3d ? 0 : 0.5,
                emissive: new THREE.Color(PALETTE.pink),
                emissiveIntensity: 0.3,   // ma się odcinać od tafli, nie w niej ginąć
              });
              for (const cfg of HERO_PETAL.group) {
                const mesh = new THREE.Mesh(petalGeo3d ?? geo, heroMat);
                mesh.scale.setScalar(heroSize * cfg.size);
                root.add(mesh);
                heroPetals.push({ mesh, cfg });
              }
              // Bez odbicia. Reflector renderuje w 512 px i pod kątem
              // stycznym, więc tekstura płatka trafia w najgrubsze mipmapy:
              // alfa się uśrednia, alphaTest tnie ją w przypadkowy kształt,
              // a w najmniejszym poziomie cały quad przechodzi test i wychodzi
              // jako pełny kwadrat obok płatka.
              if (water) {
                const pass = water.onBeforeRender;
                water.onBeforeRender = (...args) => {
                  for (const { mesh } of heroPetals) mesh.visible = false;
                  pass.apply(water, args);
                  for (const { mesh } of heroPetals) mesh.visible = true;
                };
              }
            }
          }
        }

        // Światełka: jeden obiekt Points zamiast setek siatek. Additive
        // blending daje poświatę bez pełnoekranowego bloomu, który kosztuje
        // osobny pass renderowany na całym ekranie co klatkę.
        const pos: number[] = [];
        const size: number[] = [];
        for (const [x, y0, z] of data.tips) {
          const y = y0 * TREE_STRETCH;   // tips.json jest w skali modelu sprzed rozciągnięcia
          for (let i = 0; i < 2; i++) {
            pos.push(
              x + (Math.random() - 0.5) * 0.35,
              y + (Math.random() - 0.5) * 0.35,
              z + (Math.random() - 0.5) * 0.35
            );
            size.push(0.18 + Math.random() * 0.5);
          }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        geo.setAttribute('aSize', new THREE.Float32BufferAttribute(size, 1));

        const mat = new THREE.ShaderMaterial({
          uniforms: {
            uTex: { value: tex },
            uTime,
            uWind: { value: 0 },
            uH: { value: 1 },
          },
          vertexShader: `
            attribute float aSize;
            uniform float uTime;
            uniform float uWind;
            uniform float uH;
            varying float vTwinkle;
            void main() {
              // ta sama funkcja wiatru co w kwiatach, żeby światła jechały
              // razem z płatkami
              float ph = position.x * 0.7 + position.z * 0.9 + position.y * 0.3;
              float g = smoothstep(0.15, 1.0, position.y / uH);
              float sx = sin(uTime * 1.1 + ph) + 0.4 * sin(uTime * 2.3 + ph * 1.7);
              float sz = cos(uTime * 0.9 + ph * 1.3);
              vec3 p = position + vec3(sx, sx * 0.25, sz * 0.7) * (uWind * g);
              vec4 mv = modelViewMatrix * vec4(p, 1.0);
              // każdy punkt pulsuje z własną fazą wziętą z pozycji
              vTwinkle = 0.65 + 0.35 * sin(uTime * 1.6 + position.x * 3.1 + position.y * 2.3);
              gl_PointSize = aSize * 300.0 / -mv.z;
              gl_Position = projectionMatrix * mv;
            }`,
          fragmentShader: `
            uniform sampler2D uTex;
            varying float vTwinkle;
            void main() {
              vec4 t = texture2D(uTex, gl_PointCoord);
              gl_FragColor = vec4(t.rgb, t.a * vTwinkle);
            }`,
          transparent: true,
          depthWrite: false,
          depthTest: false,
          blending: THREE.AdditiveBlending,
        });
        mat.uniforms.uWind.value = treeHeight * WIND;
        mat.uniforms.uH.value = treeHeight;
        points = new THREE.Points(geo, mat);
        points.renderOrder = 2;
        root.add(points);

        // ── gwiazdy ────────────────────────────────────────────────────
        // Górna półkula daleko za sceną. Poniżej horyzontu zasłania je
        // tafla (przy horyzoncie kryje w całości), więc nie trzeba ich
        // wycinać osobno. Migotanie i rozmiar per gwiazda w shaderze.
        if (!BACKDROP.enabled) {
          const R = fitSize * 11;
          const sp: number[] = [];
          const ss: number[] = [];
          const sph: number[] = [];
          for (let i = 0; i < STARS; i++) {
            const u = Math.random();
            const v = Math.random();
            const theta = u * Math.PI * 2;
            // cos(phi) równomiernie -> równomiernie po sferze; tylko góra
            const y = 0.06 + v * 0.94;
            const r = Math.sqrt(1 - y * y);
            sp.push(Math.cos(theta) * r * R, y * R, Math.sin(theta) * r * R);
            // większość drobna, kilka wyraźnych
            const big = Math.random() < 0.08;
            ss.push((big ? 2.2 + Math.random() * 2.0 : 0.5 + Math.random() * 1.1) * (R / 26) * STAR_SIZE);
            sph.push(Math.random() * Math.PI * 2);
          }
          const sg = new THREE.BufferGeometry();
          sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
          sg.setAttribute('aSize', new THREE.Float32BufferAttribute(ss, 1));
          sg.setAttribute('aPhase', new THREE.Float32BufferAttribute(sph, 1));
          const sm = new THREE.ShaderMaterial({
            uniforms: { uTex: { value: starTex }, uTime, uTw: { value: STAR_TWINKLE } },
            vertexShader: `
              attribute float aSize;
              attribute float aPhase;
              uniform float uTime;
              uniform float uTw;
              varying float vTw;
              void main() {
                vec4 mv = modelViewMatrix * vec4(position, 1.0);
                // dwie częstotliwości: wolne falowanie plus szybki błysk,
                // żeby nie pulsowały jak na jednym metronomie
                float t = uTime * uTw;
                vTw = 0.45
                    + 0.35 * sin(t * (0.6 + fract(aPhase) * 0.9) + aPhase * 7.0)
                    + 0.20 * sin(t * (1.7 + fract(aPhase * 3.1) * 1.4) + aPhase * 3.0);
                gl_PointSize = aSize * 300.0 / -mv.z;
                gl_Position = projectionMatrix * mv;
              }`,
            fragmentShader: `
              uniform sampler2D uTex;
              varying float vTw;
              void main() {
                vec4 t = texture2D(uTex, gl_PointCoord);
                gl_FragColor = vec4(t.rgb, t.a * vTw);
              }`,
            transparent: true,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
          });
          const stars = new THREE.Points(sg, sm);
          stars.renderOrder = -3;
          stars.frustumCulled = false;
          root.add(stars);

          // Gwiazdy nie wchodzą do odbicia: lustrzana kamera patrzy spod
          // tafli w górę i łapie te przy horyzoncie, których z góry nie
          // widać — woda była gęściej usiana gwiazdami niż niebo.
          if (water) {
            const pass = water.onBeforeRender;
            water.onBeforeRender = (...args) => {
              stars.visible = false;
              pass.apply(water, args);
              stars.visible = true;
            };
          }
        }

        // ── motyle ─────────────────────────────────────────────────────
        // Cała trasa liczona w shaderze z czasu i paru liczb per motyl:
        // okrąg wokół korony (promień, prędkość, faza) plus falowanie
        // w pionie. Kierunek lotu to pochodna trasy, skrzydła składają się
        // wokół osi ciała. Zero pracy na CPU, jeden draw call.
        {
          const base = new THREE.PlaneGeometry(1, 1, 8, 4);   // gęsto: skrzydło wygina się, nie łamie w zawiasie
          const fg = new THREE.InstancedBufferGeometry();
          fg.index = base.index;
          fg.attributes.position = base.attributes.position;
          fg.attributes.uv = base.attributes.uv;
          fg.instanceCount = BUTTERFLIES;
          const aA: number[] = [], aB: number[] = [], aC: number[] = [];
          const aS: number[] = [], aCol: number[] = [];
          const col = new THREE.Color();
          for (let i = 0; i < BUTTERFLIES; i++) {
            const dir = Math.random() < 0.5 ? -1 : 1;
            aA.push(
              dir * (0.12 + Math.random() * 0.2),        // prędkość kątowa
              Math.random() * Math.PI * 2,               // faza
              fitSize * (0.5 + Math.random() * 0.3),     // promień okrążania: na zewnątrz korony
              treeHeight * (0.05 + Math.random() * 0.08) // amplituda pionowa
            );
            aB.push(
              0.5 + Math.random() * 0.9,                 // tempo falowania
              Math.random() * Math.PI * 2,
              9 + Math.random() * 5,                     // tempo machania
              Math.random() * Math.PI * 2
            );
            aC.push(
              (Math.random() - 0.5) * fitSize * 0.25,
              treeHeight * (0.6 + Math.random() * 0.45),
              (Math.random() - 0.5) * fitSize * 0.25
            );
            aS.push(treeHeight * BUTTERFLY_SIZE * (0.7 + Math.random() * 0.6));
            col.setHSL(Math.random() < 0.5 ? 0.52 + Math.random() * 0.06 : 0.88 + Math.random() * 0.06,
                       0.9, 0.7);
            aCol.push(col.r, col.g, col.b);
          }
          fg.setAttribute('aA', new THREE.InstancedBufferAttribute(new Float32Array(aA), 4));
          fg.setAttribute('aB', new THREE.InstancedBufferAttribute(new Float32Array(aB), 4));
          fg.setAttribute('aCenter', new THREE.InstancedBufferAttribute(new Float32Array(aC), 3));
          fg.setAttribute('aScale', new THREE.InstancedBufferAttribute(new Float32Array(aS), 1));
          fg.setAttribute('aColor', new THREE.InstancedBufferAttribute(new Float32Array(aCol), 3));

          const fm = new THREE.ShaderMaterial({
            uniforms: { uTex: { value: flyTex }, uTime, uAlpha: uFly },
            vertexShader: `
              attribute vec4 aA;
              attribute vec4 aB;
              attribute vec3 aCenter;
              attribute float aScale;
              attribute vec3 aColor;
              uniform float uTime;
              varying vec2 vUv;
              varying vec3 vColor;
              varying float vShade;
              void main() {
                float t = uTime;
                float ang = aA.x * t + aA.y;
                float vPhase = aB.x * t + aB.y;
                vec3 p = aCenter + vec3(aA.z * cos(ang),
                                        aA.w * sin(vPhase),
                                        aA.z * sin(ang));
                // kierunek lotu = pochodna trasy w poziomie
                vec2 h = normalize(vec2(-sin(ang), cos(ang)) * aA.x);
                vec3 heading = vec3(h.x, 0.0, h.y);
                vec3 right = vec3(-h.y, 0.0, h.x);
                vec3 up = vec3(0.0, 1.0, 0.0);

                // Pochylenie: nos w górę, gdy motyl się wznosi (z pochodnej
                // pionowej trasy), plus przechył do środka zakrętu – bez tego
                // leci jak papierek na sznurku, zawsze idealnie poziomo.
                float vy = aA.w * aB.x * cos(vPhase);
                float vh = abs(aA.x) * aA.z;
                float pitch = atan(vy, vh) * 0.8;
                vec2 inward = normalize(aCenter.xz - p.xz);
                float roll = -sign(dot(right.xz, inward)) * 0.45 + 0.15 * sin(t * 1.7 + aB.y);
                vec3 heading2 = heading * cos(pitch) + up * sin(pitch);
                vec3 up2 = up * cos(pitch) - heading * sin(pitch);
                vec3 right3 = right * cos(roll) + up2 * sin(roll);
                vec3 up3 = up2 * cos(roll) - right * sin(roll);

                // Skrzydła: składają się wokół osi ciała, ale nie sztywno –
                // faza rośnie ku końcówce (skrzydło "bije" jak bat), a tylne
                // skrzydło idzie z opóźnieniem za przednim.
                float w = abs(position.x) * 2.0;                   // 0 = ciało, 1 = koniec skrzydła
                float lag = position.y < 0.0 ? 0.3 : 0.0;
                float flap = sin(t * aB.z + aB.w - lag - w * 0.45) * 1.0;
                float cf = cos(flap), sf = sin(flap);
                vec3 local = vec3(position.x * cf, position.y, abs(position.x) * sf);
                vec3 world = p + (right3 * local.x + heading2 * local.y + up3 * local.z) * aScale;

                // Cieniowanie bez świateł: normalna skrzydła vs kierunek na
                // kamerę. Skrzydło widziane z boku ciemnieje, w pełni – jaśnieje;
                // to ta zmiana w czasie machania sprzedaje bryłę.
                vec3 n = normalize(right3 * (-sign(position.x) * sf) + up3 * cf);
                vec3 toCam = normalize(cameraPosition - world);
                float f = abs(dot(n, toCam));
                vShade = 0.45 + 0.75 * f * f + 0.25 * (1.0 - w);  // nasada zawsze trochę jaśniejsza

                vUv = uv;
                vColor = aColor;
                gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
              }`,
            fragmentShader: `
              uniform sampler2D uTex;
              uniform float uAlpha;
              varying vec2 vUv;
              varying vec3 vColor;
              varying float vShade;
              void main() {
                vec4 t = texture2D(uTex, vUv);
                // przy pełnym oświetleniu lekko bieleje – jak mieniąca się łuska
                vec3 c = mix(vColor, vec3(1.0), clamp((vShade - 1.0) * 0.6, 0.0, 0.35));
                gl_FragColor = vec4(t.rgb * c * 1.4 * vShade, t.a * uAlpha);
              }`,
            transparent: true,
            depthWrite: false,
            side: THREE.DoubleSide,
            blending: THREE.AdditiveBlending,
          });
          const flies = new THREE.Mesh(fg, fm);
          flies.frustumCulled = false;
          flies.renderOrder = 3;
          root.add(flies);
        }

      })
      .catch((e) => console.error('[tree] nie udało się wczytać modelu', e));

    /** Progress scrolla liczony z pozycji sekcji – bez bibliotek. */
    // Ile ekranów za końcem sekcji jesteśmy (0 = jeszcze w sekcji). Stage
    // jest fixed, więc woda zostaje, gdy zaczynają się kolejne sekcje – tym
    // tłumimy to, co w scenie nie powinno pod nimi leżeć.
    let overscroll = 0;
    let sectionTop = 0;
    let sectionHeight = 0;
    const measureSection = () => {
      const r = sectionEl.getBoundingClientRect();
      sectionTop = r.top + window.scrollY;
      sectionHeight = r.height;
    };
    measureSection();
    const scrollProgress = () => {
      const top = sectionTop - window.scrollY;
      const total = sectionHeight - window.innerHeight;
      overscroll = Math.max(-top - total, 0) / window.innerHeight;
      if (total <= 0) return 0;
      return Math.min(Math.max(-top / total, 0), 1);
    };

    let visible = true;
    const io = new IntersectionObserver(([e]) => (visible = e.isIntersecting), {
      rootMargin: '150px',
    });
    io.observe(el);

    const t0 = performance.now();
    const lastVars = new Map<string, string>();
    const heroCam = new THREE.Vector3();
    const lookAtV = new THREE.Vector3();
    const outV = new THREE.Vector3();
    const heroRight = new THREE.Vector3();
    const heroNormal = new THREE.Vector3();
    const heroTarget = new THREE.Vector3();
    const camDir = new THREE.Vector3();
    const levelV = new THREE.Vector3();
    const horizonV = new THREE.Vector3();
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (!visible) return;
      frame++;

      // wygładzenie zamiast scruba z GSAP-a: dociąganie do celu co klatkę
      const target = scrollProgress();
      smooth += (target - smooth) * (reduce ? 1 : 0.12);

      // Oś czasu części głównej (0..1 do końca przekadrowania) i ogon.
      const main = Math.min(smooth / (1 - TAIL), 1);
      const tailT = Math.min(Math.max((smooth - (1 - TAIL)) / TAIL, 0), 1);
      const tail = tailT * tailT * (3 - 2 * tailT);

      const k = sampleKeys(main);
      const r = k.radius * fitSize;
      camera.position.set(Math.sin(k.angle) * r, k.height * treeHeight, Math.cos(k.angle) * r);
      lookAtV.set(0, k.look * treeHeight, 0);

      if (heroPetals.length) {
        const ts = reduce ? 0 : (now - t0) / 1000;
        outV.set(heroAnchor.x, 0, heroAnchor.z).normalize();   // od drzewa na zewnątrz
        heroRight.crossVectors(UP, outV).normalize();           // w bok, poziomo

        for (const { mesh, cfg } of heroPetals) {
          const sz = heroSize * cfg.size;
          const p = mesh.position;

          // Uniesiony ku kamerze. Leżąc płasko byłby przy poziomej kamerze
          // cienką kreską – widać by było krawędź, nie powierzchnię.
          const tiltNow = HERO_PETAL.tilt * cfg.tilt + Math.sin(ts * 0.9 + cfg.phase) * 0.06;
          heroNormal.copy(UP).multiplyScalar(Math.cos(tiltNow)).addScaledVector(outV, Math.sin(tiltNow));

          // Obrót jest wokół środka, więc dolna krawędź schodzi o pół rozmiaru
          // × sin(tilt) poniżej środka – środek musi być o tyle wyżej. 0.55
          // zamiast 0.5 to zapas na rogi (rotateZ). Kołysanie 0..bob, nie ±bob.
          const dip = 0.55 * sz * Math.sin(tiltNow);
          const bob = HERO_PETAL.bob * sz * (0.5 + 0.5 * Math.sin(ts * 1.1 + cfg.phase));
          p.copy(heroAnchor)
            .addScaledVector(heroRight, cfg.dx * heroSize)
            .addScaledVector(outV, cfg.dz * heroSize);
          p.y = heroWaterY + dip + sz * 0.04 + bob;

          // up prostopadłe do normalnej – z domyślnym (0,1,0) lookAt jest
          // niestabilne, gdy normalna zbliża się do pionu
          mesh.up.copy(heroRight);
          mesh.lookAt(heroTarget.copy(p).add(heroNormal));
          mesh.rotateZ(Math.cos(ts * 0.7 + cfg.phase) * 0.05);
        }

        if (tail > 0) {
          // Kamera odchylona o swing od linii płatek–drzewo, żeby drzewo nie
          // stało dokładnie za płatkiem. Nisko i z POZIOMYM wzrokiem: przy
          // poziomej kamerze horyzont (czyli woda) wypada w połowie kadru.
          const p = heroPetals[0].mesh.position;
          camDir.copy(outV).multiplyScalar(Math.cos(HERO_PETAL.swing))
            .addScaledVector(heroRight, Math.sin(HERO_PETAL.swing));
          heroCam.copy(p)
            .addScaledVector(camDir, HERO_PETAL.camDist * heroSize)
            .addScaledVector(UP, HERO_PETAL.camHeight * heroSize);
          camera.position.lerp(heroCam, tail);
          levelV.set(p.x, heroCam.y, p.z);
          lookAtV.lerp(levelV, tail);
        }
      }
      // Zanurzenie za końcem sekcji. Wysokość kamery zjeżdża z pozycji przy
      // płatkach pod taflę; wzrok zostaje poziomy, żeby tafla "przeszła"
      // przez kadr z góry na dół.
      const diveT = Math.min(overscroll / DIVE.screens, 1);
      const dive = diveT * diveT * (3 - 2 * diveT);
      let sub = 0;
      let lineP = 0;   // 0 = linia wody pod kadrem, 1 = nad kadrem (cały ekran pod wodą)
      if (dive > 0 && heroSize > 0) {
        const targetY = heroWaterY - DIVE.depth * fitSize;
        camera.position.y += (targetY - camera.position.y) * dive;
        // Linia wody przechodzi przez kadr, gdy kamera jest w pasie ±pół
        // DIVE.cross wokół tafli. Przy samym przejściu kamera kołysze się
        // na fali – wygasza się na obu końcach pasa.
        const band = DIVE.cross * heroSize;
        lineP = Math.min(Math.max((heroWaterY + 0.5 * band - camera.position.y) / band, 0), 1);
        camera.position.y += Math.sin(now * 0.0022) * 0.06 * heroSize * Math.sin(lineP * Math.PI);
        lookAtV.y = camera.position.y;
        // mgła i tint 3D: 0 na tafli, pełne DIVE.cross pod nią
        sub = Math.min(Math.max((heroWaterY - camera.position.y) / band, 0), 1);
      }
      murk.density = (sub * DIVE.murk) / fitSize;

      // Płatki przy kamerze: na tafli były bohaterem kadru, ale zejście pod
      // wodę ma być czyste – kurczą się do zera w pierwszej części zejścia,
      // zanim kamera dojdzie do tafli (nie dopiero pod nią).
      {
        const po = Math.min(diveT / Math.max(DIVE.petalsOut, 1e-3), 1);
        const gone = po * po * (3 - 2 * po);
        for (const { mesh, cfg } of heroPetals) {
          mesh.scale.setScalar(heroSize * cfg.size * (1 - Math.max(gone, sub)));
        }
      }
      // Płatki dryfujące od spodu: materiał jest oświetlany z góry, więc
      // spód wychodzi prawie czarny. Pod wodą dokładamy im własne światło –
      // stają się różowymi sylwetkami na tle poświaty tafli.
      if (floatMatRef) floatMatRef.emissiveIntensity = 0.08 + sub * 0.5;

      // Kamera przechodzi przez płaszczyznę tafli. Gdy jest o włos nad nią,
      // near plane tnie quad pod kątem stycznym i przez klatkę na ekranie
      // jest rozmazana wstęga tintu. Od spodu tafla i tak jest niewidoczna
      // (FrontSide), więc chowamy ją odrobinę WCZEŚNIEJ, zanim to nastąpi.
      let hide = 0;
      if (heroSize > 0) {
        const above = camera.position.y - heroWaterY;
        if (surfaceMesh) surfaceMesh.visible = above > 0.08 * heroSize;
        if (water) water.visible = above > 0.02 * heroSize;
        // 0 → 1 między 0.08h a 0.02h nad taflą: dochodzi do 1 dokładnie w
        // chwili, gdy Reflector gaśnie – wtedy niebo pod horyzontem musi już
        // być tonią. Wyżej Reflector i tak zakrywa niebo, więc rampa jest
        // niewidoczna.
        hide = 1 - Math.min(Math.max((above - 0.02 * heroSize) / (0.06 * heroSize), 0), 1);
      }
      camera.lookAt(lookAtV);

      // Horyzont w kadrze: rzut dalekiego punktu na poziomie tafli, w
      // kierunku patrzenia. Potrzebny shaderowi nieba, żeby wiedział, od
      // której linii w dół malować toń.
      let horizon = 0.5;
      if (heroSize > 0) {
        camera.updateMatrixWorld();
        horizonV.subVectors(lookAtV, camera.position);
        horizonV.y = 0;
        if (horizonV.lengthSq() > 1e-6) {
          horizonV.normalize().multiplyScalar(fitSize * 60).add(camera.position);
          horizonV.y = heroWaterY;
          horizonV.project(camera);
          horizon = Math.min(Math.max(horizonV.y * 0.5 + 0.5, 0), 1);
        }
      }

      // Klucz zawsze po lewej stronie kadru, rim po prawej i zza drzewa.
      // Cel obu lamp zostaje w zerze, więc liczy się sam kierunek.
      fwd.copy(camera.position).negate().normalize();
      right.crossVectors(fwd, UP).normalize();
      key.position.copy(camera.position)
        .addScaledVector(right, -r * LIGHT_SIDE)
        .addScaledVector(UP, treeHeight * LIGHT_UP);
      uLight.value.copy(key.position).normalize();
      if (waterMat) {
        (waterMat.uniforms.uFwd.value as THREE.Vector2).set(fwd.x, fwd.z).normalize();
        (waterMat.uniforms.uCam.value as THREE.Vector3).copy(camera.position);
      }
      // blask za koroną: odsunięty od kamery, żeby płatki zasłaniały środek
      if (crownGlow) {
        crownGlow.position.copy(crownCenter).addScaledVector(fwd, fitSize * 0.35);
        crownGlow.lookAt(camera.position);
      }

      // Tło ze zdjęcia: za drzewem, zwrócone do kamery, linia lasu na tafli.
      // Smuga księżyca na wodzie celuje tam, gdzie księżyc jest w obrazku.
      if (backdrop && backdropMat) {
        const off = main * BACKDROP.drift;
        backdropMat.uniforms.uOffset.value = off;
        backdrop.position.copy(camera.position)
          .addScaledVector(fwd, backdropDist)
          .setY(backdropWaterY + backdropH * (0.5 - BACKDROP.horizon));
        backdrop.lookAt(camera.position.x, backdrop.position.y, camera.position.z);
        // x księżyca na płaszczyźnie → kąt od osi patrzenia (prawo = ujemny)
        const s = backdropMat.uniforms.uPlaneAspect.value / BACKDROP.aspect;
        const px = s > 1 ? BACKDROP.moonX - off : (BACKDROP.moonX - off - 0.5) / s + 0.5;
        const ang = -Math.atan(((px - 0.5) * backdropW) / backdropDist);
        const camAz = Math.atan2(camera.position.x, camera.position.z);
        const az = camAz + Math.PI + ang;
        if (waterMat) {
          (waterMat.uniforms.uMoonDir.value as THREE.Vector2).set(Math.sin(az), Math.cos(az));
          waterMat.uniforms.uMoonVis.value = 1;
        }
      }

      // Księżyc: azymut liczony od kamery, więc przy orbicie zostaje za
      // drzewem, a offset przesuwa go w kadrze z prawej na lewą. Do tego
      // wschodzi. Ta sama pozycja idzie do smugi na wodzie i do chmur.
      if (moonBillboards.length) {
        const t = Math.min(main / MOON_RISE_SPAN, 1);
        const e = t * t * (3 - 2 * t);
        const camAz = Math.atan2(camera.position.x, camera.position.z);
        const az = camAz + Math.PI + MOON_FROM + (MOON_TO - MOON_FROM) * e;
        // Wyjście z kadru: zamiast bledności – wznoszenie ponad górną krawędź.
        const exT = Math.min(Math.max((main - MOON_FADE_FROM) / MOON_FADE_SPAN, 0), 1);
        const ex = exT * exT * (3 - 2 * exT);
        const y = moonBaseY + moonRise * e + moonDist * MOON_EXIT * ex;
        for (const b of moonBillboards) {
          const dd = moonDist + (b.userData.back ?? 0);   // tarcza za blobem stoi głębiej
          b.position.set(Math.sin(az) * dd, y, Math.cos(az) * dd);
          b.lookAt(camera.position);
          b.visible = ex < 1;   // poza kadrem – nie ma po co rysować
        }
        if (moonMats.disc) moonMats.disc.opacity = 1;
        if (moonMats.halo) moonMats.halo.uniforms.uK.value = MOON_GLOW;
        // Światło księżyca na wodzie i w chmurach nadal gaśnie: tarcza nad
        // głową nie robi smugi w stronę horyzontu.
        const vis = 1 - ex;
        if (waterMat) waterMat.uniforms.uMoonVis.value = vis;
        if (cloudMat) cloudMat.uniforms.uMoonVis.value = vis;
        if (waterMat) (waterMat.uniforms.uMoonDir.value as THREE.Vector2).set(Math.sin(az), Math.cos(az));
        if (cloudMat) cloudMat.uniforms.uMoonAz.value = az;
        // Sufit chmur: w KADRZE pod dolną krawędzią kuli. Rzutujemy jej
        // spód, potem szukamy wysokości na walcu chmur (przy tym samym
        // azymucie), która rzutuje się tak samo – dwa punkty, bo zależność
        // y→ndc na stałej głębi jest liniowa. Liczone co klatkę: kamera
        // i księżyc się ruszają, stała z czasu budowy sceny nie trafiała.
        if (cloudMat && cloudGeom.h > 0) {
          camera.updateMatrixWorld();
          const nMoon = cloudProbe.set(Math.sin(az) * moonDist, y - moonEdgeR, Math.cos(az) * moonDist).project(camera).y;
          const cx = Math.sin(az) * cloudGeom.r, cz = Math.cos(az) * cloudGeom.r;
          const n0 = cloudProbe.set(cx, cloudGeom.y0, cz).project(camera).y;
          const n1 = cloudProbe.set(cx, cloudGeom.y0 + cloudGeom.h, cz).project(camera).y;
          const top = (nMoon - n0) / Math.max(n1 - n0, 1e-4) - 0.03;
          cloudMat.uniforms.uTop.value = Math.min(0.95, Math.max(0.2, top));
        }
        if (mountainMat) {
          (mountainMat.uniforms.uMoonDir.value as THREE.Vector3).set(Math.sin(az), 0.35, Math.cos(az));
          // obniżenie gór pod księżycem: kierunek z pierwszej klatki, potem
          // stały – góry nie mogą falować razem z wędrówką księżyca
          if (!mountainMat.userData.dipSet) {
            mountainMat.userData.dipSet = true;
            (mountainMat.uniforms.uDipDir.value as THREE.Vector2).set(Math.sin(az), Math.cos(az));
          }
          mountainMat.uniforms.uMoonVis.value = vis;
        }
      }
      rim.position.copy(camera.position)
        .addScaledVector(right, r * LIGHT_SIDE)
        .addScaledVector(fwd, r * 1.4)
        .addScaledVector(UP, treeHeight * 0.3);
      // przesunięcie drzewa w kadrze bez ruszania modelu
      camera.setViewOffset(
        el.clientWidth, el.clientHeight,
        -(k.shiftX * (1 - tail) + HERO_PETAL.shiftX * tail) * (1 - dive) * el.clientWidth * 0.5, 0,
        el.clientWidth, el.clientHeight
      );
      camera.updateProjectionMatrix();

      if (titleMesh && titleMat) {
        // Zawsze po przeciwnej stronie drzewa niż kamera i obrócony do niej
        // samym yaw – pion zostaje, żeby napis stał na horyzoncie, a nie
        // kładł się razem z pochyleniem kamery.
        const cx = camera.position.x;
        const cz = camera.position.z;
        const cd = Math.hypot(cx, cz) || 1;
        // lewo kadru = (-dz, 0, dx), prostopadle do kierunku na kamerę
        const dx = cx / cd;
        const dz = cz / cd;
        let px = -dx * TITLE.dist * fitSize - dz * TITLE.side * fitSize;
        let pz = -dz * TITLE.dist * fitSize + dx * TITLE.side * fitSize;
        titleMesh.rotation.y = Math.atan2(cx, cz);

        // Dopasowanie do kadru: rzutujemy lewą i prawą krawędź napisu na
        // ekran. Za szeroki – zmniejszamy; wystaje z lewej – przesuwamy w prawo.
        camera.updateMatrixWorld();
        const midY = titleBottom + titleH * 0.5;
        const half = titleW * 0.5;
        const ndcX = (ox: number, oz: number) =>
          titleProbe.set(ox, midY, oz).project(camera).x;
        const ndcL = ndcX(px - dz * half, pz + dx * half);
        const ndcR = ndcX(px + dz * half, pz - dx * half);
        const span = Math.max(ndcR - ndcL, 1e-4);
        const s = Math.min(1, TITLE.maxScreen * 2 / span);
        const ndcC = (ndcL + ndcR) * 0.5;
        const left = ndcC - (ndcC - ndcL) * s;
        const limit = -1 + TITLE.margin * 2;
        if (left < limit) {
          const shift = ((limit - left) / span) * titleW;   // ndc → jednostki świata
          px += dz * shift;
          pz -= dx * shift;
        }
        // Pozycja referencyjna (na TITLE.dist). Każda linijka: punkt na
        // płaszczyźnie referencyjnej, przesunięty wzdłuż promienia od kamery
        // na własną głębokość, ze skalą × ten sam współczynnik – w kadrze
        // nic się nie rusza, zmienia się tylko, co ją zasłania.
        const lineAdv = titleH * TITLE.leading * (1 / 1.5) * s;   // odstęp linijek (textH ≈ 1.5·PX w canvasie)
        const refDist = cd + TITLE.dist * fitSize;               // odległość kamery od płaszczyzny referencyjnej (w poziomie)
        // Wyrównanie w pionie: przesuwamy cały blok tak, by jego środek
        // rzutował się na TITLE.screenY. Dwie iteracje Newtona po rzucie –
        // zależność y→ndc nie jest liniowa przy pochylonej kamerze.
        const yBase = titleBottom + titleH * 0.5 * s;
        let yOff = 0;
        if (TITLE.screenY !== null && titleLineMeshes.length) {
          const yC = yBase + (titleLineMeshes[0].rows - 1) * lineAdv * 0.5;
          const step = 0.1 * fitSize;
          for (let it = 0; it < 2; it++) {
            const n0 = titleProbe.set(px, yC + yOff, pz).project(camera).y;
            const n1 = titleProbe.set(px, yC + yOff + step, pz).project(camera).y;
            const d = (n1 - n0) / step;
            if (Math.abs(d) > 1e-6) yOff += (TITLE.screenY - n0) / d;
          }
        }
        // Sekwencja startu, per linijka (każda kolejna z opóźnieniem):
        // wynurzanie z przestrzeleniem → zjazd w poziomie też z przestrzeleniem,
        // z pochyleniem w stronę ruchu → lekkie kołysanie w miejscu. Easing
        // liniowy/in-out wyglądał jak suwak w panelu: ruch żywy ma rozpęd,
        // przestrzelenie i nigdy nie stoi idealnie nieruchomo.
        const backOut = (x: number, c: number) => 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2);
        // zatapianie, gdy rusza orbita
        const t = Math.min(Math.max(main / TITLE_OUT, 0), 1);
        const out = t * t * (3 - 2 * t);
        const c = TITLE.overshoot;
        for (const l of titleLineMeshes) {
          // wynurzanie jak od początku: wspólne dla linijek, ease-out cubic, bez odbicia
          const rT = reduce ? 1 : Math.min(Math.max((now - t0) / TITLE.rise, 0), 1);
          const r = 1 - Math.pow(1 - rT, 3);
          const tl = now - t0 - l.row * TITLE.stagger;    // opóźnienie dotyczy tylko zjazdu w poziomie
          const gT = reduce ? 1 : Math.min(Math.max((tl - TITLE.rise - TITLE.pause) / TITLE.gather, 0), 1);
          // zjazd: zamach (odjazd od siebie) → strzał do środka → odbicie.
          // Trzy różne tempa w jednym ruchu – to to, czego brakowało, żeby nie
          // wyglądał jak jeden suwak.
          const A = 0.28;                                   // ułamek czasu na zamach
          const g = gT < A
            ? -TITLE.anticipate * Math.sin(Math.PI * gT / A) * (gT / A)
            : backOut((gT - A) / (1 - A), c);
          const settled = reduce ? 1 : Math.min(Math.max((tl - TITLE.rise - TITLE.pause - TITLE.gather) / 800, 0), 1);

          const side = (l.row - (l.rows - 1) / 2) * 2;      // -1 górna, +1 dolna
          const lineH = titleH * s / 1.5;
          const idle = TITLE.idle * settled * lineH;
          const bobY = Math.sin(now * 0.0011 + l.row * 2.1) * idle;
          const bobX = Math.sin(now * 0.0007 + l.row * 1.3) * idle * 0.6;
          // przestrzelenie wynurzania: nad 1 nie da się zsunąć maski, więc
          // podnosimy całą siatkę
          const over = Math.max(r - 1, 0) * lineH;

          const yRef = yBase + yOff + (l.rows - 1 - l.row) * lineAdv + over + bobY;
          const k = (cd + l.depth * fitSize) / refDist;
          const cyy = camera.position.y;
          const lat = side * TITLE.spread * fitSize * s * (1 - g) + bobX;
          const lx = px + dz * lat, lz = pz - dx * lat;
          l.mesh.position.set(cx + (lx - cx) * k, cyy + (yRef - cyy) * k, cz + (lz - cz) * k);
          l.mesh.scale.setScalar(s * k);
          l.flatPos.set(lx, yRef, lz);   // dla odbicia: wszystkie linijki na jednej płaszczyźnie
          l.flatScale = s;
          l.mesh.rotation.y = titleMesh.rotation.y;
          l.mat.uniforms.uSink.value = Math.max(out, Math.min(1 - r, 1));
        }
        titleMat.uniforms.uOpacity.value = 1 - out;
      }
      // Widoczność tekstów: zmienne CSS na sekcji, czytane przez SceneText.
      // Jeden zapis atrybutu style na klatkę zamiast refów do każdego bloku.
      const fadeVar = (name: string, e: number, restPx: number) => {
        const o = e.toFixed(3);
        const y = reduce ? '0px' : `${((1 - e) * restPx).toFixed(1)}px`;
        if (lastVars.get(name) !== o) {
          lastVars.set(name, o);
          sectionEl.style.setProperty(name, o);
        }
        const yName = `${name}-y`;
        if (lastVars.get(yName) !== y) {
          lastVars.set(yName, y);
          sectionEl.style.setProperty(yName, y);
        }
      };
      // Wjazd wierszy nagłówka (SplitLines, klatki w globals.scss): nazwa
      // klatek, gdy blok zaczyna wchodzić; `none`, gdy użytkownik wróci
      // scrollem nad jego start – wtedy następne wejście gra od nowa.
      const animVar = (name: string, on: boolean) => {
        const r = `${name}-rise`, sl = `${name}-slide`;
        const v = on ? 'tb-rise' : 'none', w = on ? 'tb-slide' : 'none';
        if (lastVars.get(r) !== v) {
          lastVars.set(r, v); lastVars.set(sl, w);
          sectionEl.style.setProperty(r, v);
          sectionEl.style.setProperty(sl, w);
        }
      };
      for (let i = 0; i < CAPTIONS.length; i++) {
        const c = CAPTIONS[i];
        const fadeIn = Math.min(Math.max((main - c.from) / CAPTION_FADE, 0), 1);
        const fadeOut = 1 - Math.min(Math.max((main - (c.to - CAPTION_FADE)) / CAPTION_FADE, 0), 1);
        const a = Math.min(fadeIn, fadeOut);
        fadeVar(`--cap-${i}`, a * a * (3 - 2 * a), 20);
        animVar(`--cap-${i}`, fadeIn > 0);
      }
      {
        const t = Math.min(Math.max((main - COPY_FROM) / COPY_SPAN, 0), 1);
        fadeVar('--copy', t * (1 - tail), 24);   // gaśnie, gdy kamera schodzi do wody
        animVar('--copy', t > 0);
      }

      uTime.value = reduce ? 0 : (now - t0) / 1000;
      {
        const f = Math.min(Math.max((main - BUTTERFLY_FROM) / 0.12, 0), 1);
        uFly.value = f * f * (3 - 2 * f);
      }
      if (fluid && sceneRT && flowRead && flowWrite && quad && quadScene && quadCam && skyMat && flowMat && compMat) {
        // 1. niebo + scena do tekstury
        skyMat.uniforms.uScroll.value = smooth;
        const lineUv = -0.15 + lineP * 1.3;   // od pod-kadrem do nad-kadrem
        const timeS = (now - t0) / 1000;
        skyMat.uniforms.uSub.value = sub;
        skyMat.uniforms.uHorizon.value = horizon;
        skyMat.uniforms.uHide.value = hide;
        skyMat.uniforms.uLine.value = lineUv;
        skyMat.uniforms.uTime.value = timeS;
        compMat.uniforms.uLine.value = lineUv;
        compMat.uniforms.uTime.value = timeS;
        renderer.setRenderTarget(sceneRT);
        renderer.clear();
        quad.material = skyMat;
        renderer.render(quadScene, quadCam);
        renderer.autoClear = false;      // drzewo dorysowuje się NA niebie
        renderer.render(scene, camera);
        renderer.autoClear = true;

        // 2. pole przepływu: stara klatka wygasa, kursor dopisuje plamę
        flowMat.uniforms.tPrev.value = flowRead.texture;
        (flowMat.uniforms.uVelocity.value as THREE.Vector2)
          .copy(mouseVel)
          .multiplyScalar(reduce ? 0 : FLUID.gain);
        renderer.setRenderTarget(flowWrite);
        quad.material = flowMat;
        renderer.render(quadScene, quadCam);
        [flowRead, flowWrite] = [flowWrite, flowRead];

        // Wytracanie prędkości: bez tego zatrzymany kursor dalej pompuje
        // w pole ostatnią wartość i smuga nigdy nie przestaje rosnąć.
        mouseVel.multiplyScalar(0.86);

        // 3. kadr na ekran, z UV przesuniętym o pole
        compMat.uniforms.tFlow.value = flowRead.texture;
        renderer.setRenderTarget(null);
        quad.material = compMat;
        renderer.render(quadScene, quadCam);

        // 4. napis na wierzchu, bez smugi. Najpierw sami zasłaniacze do
        //    głębi (bez koloru), potem napis z testem głębi – pień go
        //    przecina tak samo, jak przecinałby w scenie.
        if (titleMesh && titleMat && titleMat.uniforms.uOpacity.value > 0.002) {
          renderer.autoClear = false;
          renderer.clearDepth();
          camera.layers.set(LAYER_OCCLUDER);
          scene.overrideMaterial = depthOnlyMat;
          renderer.render(scene, camera);
          scene.overrideMaterial = null;
          camera.layers.set(LAYER_TITLE);
          for (const l of titleLineMeshes) l.mesh.visible = true;
          renderer.render(scene, camera);
          for (const l of titleLineMeshes) l.mesh.visible = false;
          camera.layers.set(0);
          renderer.autoClear = true;
        }
      } else {
        renderer.render(scene, camera);
      }
    };
    raf = requestAnimationFrame(loop);

    const onResize = () => {
      measureSection();   // sekcja jest w vh – rośnie i maleje z oknem
      renderer.setSize(el.clientWidth, el.clientHeight);
      camera.aspect = el.clientWidth / el.clientHeight;
      camera.updateProjectionMatrix();
      fitBackdrop();
      // target kadru idzie za oknem; pole przepływu zostaje małe i kwadratowe
      sceneRT?.setSize(el.clientWidth, el.clientHeight);
      if (flowMat) flowMat.uniforms.uAspect.value = el.clientWidth / el.clientHeight;
      // sekcja jest w vh, więc jej wysokość zmienia się razem z oknem
      if (skyMat) skyMat.uniforms.uViewport.value = viewportFraction();    };
    window.addEventListener('resize', onResize);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      io.disconnect();
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointermove', onPointerMove);
      sceneRT?.dispose();
      flowRead?.dispose();
      flowWrite?.dispose();
      quad?.geometry.dispose();
      skyMat?.dispose();
      flowMat?.dispose();
      compMat?.dispose();
      renderer.dispose();
      tex.dispose();
      titleTex?.dispose();
      for (const l of titleLineMeshes) { (l.mesh.material as THREE.ShaderMaterial).uniforms.uMap.value?.dispose?.(); }
      depthOnlyMat.dispose();
      starTex.dispose();
      flyTex.dispose();
      scene.traverse((o: THREE.Object3D) => {
        const m = o as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
        const mm = m.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mm)) mm.forEach((x) => x.dispose());
        else mm?.dispose();
      });
      el.removeChild(renderer.domElement);
    };
  }, [fluid, title]);

  return (
    <section className={s.section} ref={sectionRef}>
      <div className={s.stage}>
        <div ref={hostRef} className={s.canvas} />
        {/* Teksty (SceneText.tsx) – renderuje je strona, tu tylko lądują
            nad canvasem. Timing w CAPTIONS / COPY_FROM / ogonie. */}
        {children}
      </div>
    </section>
  );
}
