// Plan gotowania: kroki kilku dań ułożone w czasie dla jednej osoby w kuchni.
// Kroki opisuje przepis (kroki_info): ile trwają, po których krokach, czy robią się same (tlo), czy tylko
// do nich zaglądasz (dogl). Krok „przy garnku” zajmuje Cię całego. Krok w tle albo „zaglądasz” zajmuje Cię
// tylko na początku (praca), potem robisz coś innego. Najwyżej dwa kroki „zaglądasz” naraz.
// Przepisy bez kroki_info (wycofane) — czas odczytujemy z tekstu, jak dawniej.

const DOMYSLNIE_MIN = 5;
// Krótka praca na początku kroku w tle (wstawić do piekarnika, zalać wodą) mieści się w przerwie od innego kroku.
export const KROTKA_PRACA = 3;
export const MAKS_DOGL = 2;
const BIERNE = /(duś|gotuj|piecz|odstaw|przykryj|namocz|ostudź|zapiekaj|wstaw)/i;
const AKTYWNE = /(mieszaj|mieszając|wlewaj|smaż|krój|siekaj|zagnieć|rozwałkuj|formuj)/i;
// Wskazówki do podania („Podanie: …”, „Porcje na dalsze dni zamroź”) nie są częścią gotowania.
const DO_PODANIA = /^(podanie|podawaj|na talerzu|porcje na dalsze dni|przed jedzeniem)/i;

export function minutyKroku(tekst) {
  let max = 0;
  for (const m of tekst.matchAll(/(\d+)(?:\s*[–-]\s*(\d+))?\s*(?:min|minut)/gi)) max = Math.max(max, Number(m[2] ?? m[1]));
  for (const m of tekst.matchAll(/(\d+(?:[,.]\d+)?)?\s*godzin/gi)) max = Math.max(max, Math.round(Number((m[1] ?? "1").replace(",", ".")) * 60));
  return max;
}

// Krok z samego tekstu (przepisy bez kroki_info): bierny = ma czas i opisuje gotowanie w tle.
export function krokZPrzepisu(tekst) {
  const min = minutyKroku(tekst);
  const bierny = min >= 8 && BIERNE.test(tekst) && !AKTYWNE.test(tekst.split(/[.;]/).find((z) => /\d/.test(z)) ?? tekst);
  const rownolegly = /^w tym czasie/i.test(tekst.trim());
  return { tekst, min: min || DOMYSLNIE_MIN, bierny, zCzasem: min > 0, rownolegly };
}

export function doPodania(tekst) {
  return DO_PODANIA.test(tekst.trim());
}

// Wskazówki do podania: przy pełnym kroki_info według pola `podanie`, inaczej po słowach w tekście.
export function krokiDoPodania(przepis) {
  const info = przepis.kroki_info;
  if (info?.length === przepis.kroki.length) return przepis.kroki.filter((_, i) => info[i].podanie);
  return przepis.kroki.filter(doPodania);
}

const zDuzej = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

// Kroki dania do gotowania (bez wskazówek do podania). Każdy krok ma `i` — numer w przepisie —
// i `po` — numery kroków, które muszą się skończyć wcześniej.
export function krokiDania(przepis) {
  const info = przepis.kroki_info;
  if (info?.length === przepis.kroki.length) {
    const gotowane = info.map((x, i) => (x.podanie ? null : i)).filter((i) => i != null);
    return gotowane.map((i) => {
      const x = info[i];
      const poprzedni = gotowane.filter((j) => j < i).at(-1);
      const po = (x.po ?? (poprzedni != null ? [poprzedni] : [])).filter((j) => gotowane.includes(j));
      const wTle = Boolean(x.tlo || x.dogl);
      return {
        i, tekst: przepis.kroki[i], e: x.e, min: x.min, po,
        tlo: Boolean(x.tlo), dogl: Boolean(x.dogl), praca: wTle ? (x.praca ?? 1) : x.min,
        koniec_z: gotowane.includes(x.koniec_z) ? x.koniec_z : null,
        skl: x.skl ?? [], potem: x.potem ?? null, rada: x.rada ?? "", w_tle: x.w_tle ?? "", alarm: x.alarm ?? "",
        zCzasem: true, bierny: wTle,
      };
    });
  }
  // Dawny format: kroki po kolei; „W tym czasie …” zaczyna się razem z poprzednim.
  const kroki = [];
  przepis.kroki.forEach((t, i) => {
    if (doPodania(t)) return;
    const k = krokZPrzepisu(t);
    const poprzedni = kroki.at(-1);
    const po = !poprzedni ? [] : k.rownolegly ? poprzedni.po : [poprzedni.i];
    kroki.push({
      i, tekst: t, e: zDuzej(etykietaKroku(t)), min: k.min, po,
      tlo: k.bierny, dogl: false, praca: k.bierny ? 1 : k.min, koniec_z: null,
      skl: [], potem: null, rada: "", w_tle: "", alarm: "", zCzasem: k.zCzasem, bierny: k.bierny,
    });
  });
  return kroki;
}

// Rozmrażanie, gdy zapomniałeś przełożyć rybę wieczorem: pierwszy krok w tle; kroki z tą rybą czekają na nie.
export const ROZMRAZANIE = -1;
export function zRozmrazaniem(kroki, produkty) {
  const uzywa = (k) => k.skl.some((s) => produkty.includes(Array.isArray(s) ? s[0] : s));
  const zRyba = kroki.some(uzywa) ? kroki.filter(uzywa) : kroki.filter((k) => !k.po.length);
  const krok = {
    i: ROZMRAZANIE, tekst: "Rybę w szczelnym woreczku zanurz w misce zimnej wody; po 20 minutach wymień wodę.",
    e: "Rozmroź rybę w zimnej wodzie", min: 40, po: [], tlo: true, dogl: false, praca: 2, koniec_z: null,
    skl: [], potem: null, rada: "W szczelnym woreczku; po 20 minutach wymień wodę", w_tle: "ryba się rozmraża",
    alarm: "Wyjmij rybę z wody", zCzasem: true, bierny: true,
  };
  return [krok, ...kroki.map((k) => (zRyba.includes(k) ? { ...k, po: [...k.po, ROZMRAZANIE] } : k))];
}

const wTle = (k) => k.tlo || k.dogl;
const krotkaPraca = (k) => k.tlo && !k.dogl && k.praca <= KROTKA_PRACA;

// Do kiedy krok, który trwa, zajmuje Ci ręce. Krok przy garnku — aż stukniesz „Zrobione”;
// krok w tle z dłuższą pracą — aż stukniesz „Zrobione” przy pracy (`wolne`); krótka praca mija sama.
export function receDo(b, teraz) {
  if (!wTle(b)) return Math.max(teraz, b.koniec);
  if (b.wolne != null) return b.wolne;
  const koniecPracy = b.start + b.praca;
  return b.praca <= KROTKA_PRACA && !b.dogl ? koniecPracy : Math.max(teraz, koniecPracy);
}

// Układa pozostałe kroki od chwili `teraz` (minuty od startu).
// `dania`: [{kroki: krokiDania(...)}]. `zrobione`, `wTrakcie`: [{danie, krok (numer i), start, koniec, …}].
// Zwraca kafelki {danie, krok, start, koniec, aktywny, tlo, dogl, praca, e, tekst, min}.
export function uloz(dania, teraz = 0, { zrobione = [], wTrakcie = [] } = {}) {
  const koniecKroku = new Map();
  const k2 = (d, i) => `${d}|${i}`;
  for (const b of zrobione) koniecKroku.set(k2(b.danie, b.krok), b.koniec);
  for (const b of wTrakcie) koniecKroku.set(k2(b.danie, b.krok), Math.max(b.koniec, wTle(b) ? b.koniec : teraz));
  let ty = Math.max(teraz, ...wTrakcie.map((b) => receDo(b, teraz)));
  const doglady = wTrakcie.filter((b) => b.dogl).map((b) => ({ start: b.start, koniec: b.koniec }));
  const zostalo = [];
  dania.forEach((d, k) => d.kroki.forEach((s) => { if (!koniecKroku.has(k2(k, s.i))) zostalo.push({ k, s }); }));
  const reszta = (k) => zostalo.filter((x) => x.k === k).reduce((a, x) => a + x.s.min, 0);
  const bloki = [];
  while (zostalo.length) {
    let wybor = null;
    for (const x of zostalo) {
      const { k, s } = x;
      if (s.po.some((j) => !koniecKroku.has(k2(k, j)))) continue;
      if (s.koniec_z != null && !koniecKroku.has(k2(k, s.koniec_z))) continue;
      let gotowe = Math.max(teraz, ...s.po.map((j) => koniecKroku.get(k2(k, j))));
      if (s.koniec_z != null) gotowe = Math.max(gotowe, koniecKroku.get(k2(k, s.koniec_z)) - s.min);
      let start = krotkaPraca(s) ? gotowe : Math.max(gotowe, ty);
      if (s.dogl) {
        const ileNaraz = (t) => doglady.filter((g) => g.start <= t && g.koniec > t).length;
        while (ileNaraz(start) >= MAKS_DOGL) start = Math.min(...doglady.filter((g) => g.start <= start && g.koniec > start).map((g) => g.koniec));
      }
      const r = reszta(k);
      if (!wybor || start < wybor.start - 1e-9 || (Math.abs(start - wybor.start) < 1e-9 && r > wybor.r)) wybor = { x, start, r };
    }
    // Zabezpieczenie przed błędem w danych (krok czeka na coś, co nigdy nie nastąpi): kolejny krok na koniec.
    if (!wybor) {
      const x = zostalo[0];
      wybor = { x, start: Math.max(ty, ...koniecKroku.values()) };
    }
    const { x: { k, s }, start } = wybor;
    zostalo.splice(zostalo.indexOf(wybor.x), 1);
    const koniec = start + s.min;
    koniecKroku.set(k2(k, s.i), koniec);
    if (s.dogl) doglady.push({ start, koniec });
    if (!krotkaPraca(s)) ty = start + (wTle(s) ? s.praca : s.min);
    bloki.push({ danie: k, krok: s.i, start, koniec, aktywny: !wTle(s), tlo: s.tlo, dogl: s.dogl, praca: s.praca, e: s.e, tekst: s.tekst, min: s.min });
  }
  return bloki.sort((a, b) => a.start - b.start || a.danie - b.danie);
}

export function koniecPlanu(bloki) {
  return bloki.reduce((m, b) => Math.max(m, b.koniec), 0);
}

// Krótka etykieta z tekstu (tylko przepisy bez kroki_info): czasownik i rzecz, np. „zeszklij cebulę”.
const NA_POCZATKU = /^(?:(?:w tym czasie|pod koniec|na koniec|na wierzch|na (?:reszcie |łyżce |suchej |samej |połowie )?\S+|w \S+|do \S+|po \S+|pod \S+|wieczorem|rano|drobno|delikatnie|osobno)\s+)+/i;
const MIARA = /^(\d|½|¼|min$|minut|godzin|°|ok\.?$|l$|g$|ml$|szklan|łyż|łyżecz|garś|szczypt|raz[ay]?$)/i;
const STOP = /^(z|ze|w|we|na|do|po|pod|aż|i|oraz|lub|albo|od|przez|według|bez|dla|tuż|żeby|by|się|je|go|ją|można|dokładnie|dobrze)$/i;
const OPIS = /(ą|ego|emu|ym|ymi|ych|ane|one|ęte|ute|em|ami)$/i;

export function etykietaKroku(tekst) {
  const t = tekst.trim();
  const dwukropek = t.match(/^([^:.,]{2,20}):/);
  if (dwukropek) return dwukropek[1].trim().toLowerCase();
  const zdanie = t.replace(NA_POCZATKU, "").split(/[,.;()—–]/)[0];
  const slowa = zdanie.replace(/:/g, "").split(/\s+/).filter((s) => s && !MIARA.test(s));
  const wynik = slowa.slice(0, 1);
  for (const s of slowa.slice(1)) {
    if (STOP.test(s)) break;
    if (OPIS.test(s)) continue;
    wynik.push(s);
    break;
  }
  return wynik.join(" ").toLowerCase();
}
