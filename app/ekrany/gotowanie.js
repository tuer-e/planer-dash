// Gotowanie: kroki kilku dań ułożone w czasie, karta „co teraz” ze składnikami i minutnikiem, alarm kroków w tle.
// Plan przelicza się na bieżąco: gdy coś zajmie dłużej albo krócej, reszta przesuwa się sama.
// Zasada ekranu: jedna rzecz, na którą patrzysz; reszta schowana, dopóki nie jest potrzebna.
import { slotyJedzone } from "../../silnik/generator.js";
import { KROTKA_PRACA, koniecPlanu, krokiDania, uloz, zRozmrazaniem } from "../harmonogram.js";
import { nazwaProduktu, skalujMiare } from "../miary.js";
import { kontekst, porcjeDoGotowania, produkty, przepisy, tekstZamian, tenTydzien, wlozDoLodowki } from "../stan.js";
import { arkuszOpcji, dodaj, esc, kopiujTekst, krotkaNazwa, odmiana, pokazArkusz, powiadom, przyciskWiecej, zamknijArkusz } from "../narzedzia.js";
import { adresZaproszenia, czytajKod, godzina, ileOsob, kodZaproszenia, MAKS_OSOB, NAZWY_OSOB, planOsoby, podzielDania } from "../razem.js";

let zegar = null;
let blokada = null;
let audio = null;
const zadzwonione = new Set();
let ostatniAlarm = 0;
let pokazPlan = false;
const odlozone = new Map(); // krótka praca odłożona „za chwilę”: klucz → minuta, do której nie wraca na kartę // „cały plan” w trakcie gotowania
let rozmrozone = {}; // odpowiedzi przed startem: {id przepisu: "tak" | "nie"}
let porcjeStartu = null; // #gotowanie/przepis/<id>/<porcje> — gotowanie jednego przepisu na tyle porcji
let prod = {};

const minutaTeraz = (sesja) => (Date.now() - sesja.start) / 60000;

function daniaPlanu(app) {
  const plan = app.dane.tygodnie[tenTydzien()];
  if (!plan) return [];
  return plan.grupy.filter((g) => g.rodzaj === "partia" && g.przepis && slotyJedzone(g).length).map((g) => g.przepis);
}

// Ryba z zamrażarki (przepis każe ją przełożyć wieczorem): przed startem pytanie, czy jest rozmrożona.
function mrozonaRyba(p) {
  if (!/rybę z zamrażarki/i.test(p?.przygotuj_wieczorem ?? "")) return [];
  return p.skladniki.map(([pid]) => pid).filter((pid) => prod[pid]?.dzial === "mrozonki");
}

function przygotuj(ids, rozmrazanie = []) {
  const p = przepisy();
  return ids.map((id) => {
    const kroki = krokiDania(p[id]);
    // Jedna krótka nazwa wszędzie: kolumna osi, karta, lista w tle, alarm („Kaszotto”, „Zupa z soczewicy”).
    return { id, p: p[id], nazwa: krotkaNazwa(p[id].nazwa, 18).replace(/…$/, ""), kroki: rozmrazanie.includes(id) ? zRozmrazaniem(kroki, mrozonaRyba(p[id])) : kroki };
  });
}
const krokDania = (d, i) => d?.kroki.find((s) => s.i === i);

// Pozostałe kroki ułożone od teraz; kroki w trakcie i zrobione — z sesji.
function plan(sesja) {
  const dania = przygotuj(sesja.dania, sesja.rozmrazanie);
  // Po ostatnim kroku czas się zatrzymuje — oś zostaje taka, jak było naprawdę.
  const m = sesja.start ? (sesja.koniecMin ?? minutaTeraz(sesja)) : 0;
  const wTrakcie = sesja.wTrakcie ?? [];
  const zrobione = sesja.zrobione ?? [];
  const przyszle = uloz(dania, Math.max(m, 0), { zrobione, wTrakcie });
  return { dania, m, przyszle, wTrakcie, zrobione };
}

const mmss = (min) => {
  const s = Math.max(0, Math.round(min * 60));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

// --- Widok: oś czasu (pionowa przy telefonie pionowo, pozioma po obróceniu) ---
// Kafelek gładki — przy garnku; w kratkę — robi się samo; w poziome paski — zaglądasz co kilka minut.
// Napis ma tylko kafelek świecący (krok z karty albo stuknięty); pozostałe są ciche.

let wybrany = null; // klucz „danie-krok” kafelka stukniętego przez Ciebie (podgląd w karcie)
const POZIOMO = "(orientation: landscape) and (max-height: 520px)";
const poziomo = () => window.matchMedia?.(POZIOMO).matches ?? false;
const klucz = (b) => `${b.danie}-${b.krok}`;

// Wszystkie kafelki z sesji: zrobione, w trakcie i zaplanowane.
function wszystkieBloki(dania, przyszle, wTrakcie, zrobione, m = 0) {
  const etykieta = (b) => krokDania(dania[b.danie], b.krok)?.e ?? b.e ?? "";
  return [
    ...zrobione.map((b) => ({ ...b, stan: "zrobiony" })),
    // Krok przy garnku, który trwa dłużej niż plan, na osi sięga do „teraz”.
    ...wTrakcie.map((b, i) => ({ ...b, stan: "trwa", i, koniec: b.aktywny ? Math.max(b.koniec, m) : b.koniec, koniecPlan: b.koniec })),
    ...przyszle.map((b) => ({ ...b, stan: "plan" })),
  ].map((b) => ({ ...b, etykieta: etykieta(b) }));
}

// Kroki jednego dania w tym samym czasie stoją obok siebie, każdy na swoim pasie. Pas 0 (szeroki, z napisem):
// krok świecący, potem przy garnku, potem „zaglądasz”; kroki w tle na wąskich pasach obok.
function uklad(bloki, pokazany) {
  const nachodzi = (b, c) => c !== b && c.danie === b.danie && c.start < b.koniec && b.start < c.koniec;
  const waga = (b) => (pokazany && klucz(b) === klucz(pokazany) ? -1 : b.aktywny ? 0 : b.dogl ? 1 : 2);
  const pas = new Map();
  for (const b of [...bloki].sort((a, c) => waga(a) - waga(c) || a.start - c.start)) {
    const zajete = new Set(bloki.filter((c) => pas.has(c) && nachodzi(b, c)).map((c) => pas.get(c)));
    let p = 0;
    while (zajete.has(p)) p += 1;
    pas.set(b, p);
  }
  const pasow = (k) => Math.max(1, ...bloki.filter((b) => b.danie === k).map((b) => pas.get(b) + 1));
  return bloki.map((b) => {
    const rownolegly = bloki.some((c) => nachodzi(b, c));
    return { ...b, rownolegly, glowny: !rownolegly || pas.get(b) === 0, pas: pas.get(b), pasow: pasow(b.danie) };
  });
}
// Szerokość i położenie kafelka w kolumnie dania (ułamki kolumny): pas 0 — 0,6, pozostałe dzielą 0,4.
function miejsceWKolumnie(b) {
  if (!b.rownolegly) return [0, 1];
  if (b.pas === 0) return [0, 0.6];
  const w = 0.4 / Math.max(1, b.pasow - 1);
  return [0.6 + (b.pas - 1) * w, w];
}

const rodzaj = (b) => (b.aktywny ? "aktywny" : b.dogl ? "dogl" : "bierny");
function klasyKafla(b, pokazany) {
  const swieci = pokazany && klucz(b) === klucz(pokazany) && b.stan !== "zrobiony";
  return `kafel ${rodzaj(b)}${b.stan === "zrobiony" ? " zrobiony" : swieci ? (wybrany ? " wybrany" : " swieci") : ""}`;
}
const napisKafla = (b, pokazany) => (pokazany && klucz(b) === klucz(pokazany) && b.stan !== "zrobiony" ? `<span>${esc(b.etykieta)}</span>` : "");

// Oś pokazuje całe gotowanie; widać 50 minut naraz, resztę przewijasz palcem.
// Sama ustawia się tak, żeby „teraz” było blisko góry (10 minut wstecz), chyba że przed chwilą przewijałeś.
const OKNO_H = 340;
const PX = OKNO_H / 50;
const OD = -2;
function zakresOsi(bloki, m) {
  return Math.max(OD + 50, Math.max(m, 0) + 40, koniecPlanu(bloki) + 4);
}
function przewijana(m, wysokosc, srodek, okno = OKNO_H) {
  const cel = Math.max(0, (Math.max(m, OD) - OD - 10) * PX);
  return `<div class="got-przewijana" style="height:${Math.min(okno, wysokosc).toFixed(0)}px" data-cel="${cel.toFixed(0)}">${srodek.replace("__WYS__", `${wysokosc.toFixed(0)}px`)}</div>`;
}

function osPionowa(dania, bloki, m, pokazany, okno = OKNO_H) {
  const H = (zakresOsi(bloki, m) - OD) * PX;
  const y = (t) => (t - OD) * PX;
  const n = dania.length;
  const kol = `((100% - ${(n - 1) * 6}px) / ${n})`;
  const kafle = bloki.map((b) => {
    const wys = (b.koniec - b.start) * PX - 3;
    const ulamek = miejsceWKolumnie(b);
    const lewo = `calc(${b.danie} * (${kol} + 6px) + ${ulamek[0]} * ${kol} + ${ulamek[0] ? 3 : 0}px)`;
    const szer = `calc(${ulamek[1]} * ${kol} - ${b.rownolegly ? 3 : 0}px)`;
    const praca = !b.aktywny && b.stan !== "zrobiony" ? `<i class="kafel-praca" style="height:${Math.min(wys, Math.max(3, b.praca * PX)).toFixed(1)}px"></i>` : "";
    return `<button type="button" class="${klasyKafla(b, pokazany)}" data-akcja="wybierz" data-klucz="${klucz(b)}" aria-label="${esc(dania[b.danie].nazwa)}: ${esc(b.etykieta)}"
      style="top:${y(b.start).toFixed(1)}px;height:${wys.toFixed(1)}px;left:${lewo};width:${szer}">${praca}${napisKafla(b, pokazany)}</button>`;
  });
  const linia = m > 0 ? `<span class="teraz-linia" style="left:0;right:0;height:2px;top:${(y(m) - 1).toFixed(1)}px"></span>` : "";
  return `<div class="got-kolumny" style="grid-template-columns:repeat(${n},minmax(0,1fr))">${dania.map((d) => `<span>${esc(d.nazwa)}</span>`).join("")}</div>
    ${przewijana(m, H, `<div class="got-os got-pion" style="height:__WYS__" aria-label="Oś czasu">${kafle.join("")}${linia}</div>`, okno)}`;
}

// Telefon poziomo: tory dań jeden pod drugim, czas płynie w prawo. Też całe gotowanie, przewijane palcem w bok.
const PX_POZIOMO = 9;
function osPozioma(dania, bloki, m, pokazany) {
  const W = (zakresOsi(bloki, m) - OD) * PX_POZIOMO;
  const x = (t) => (t - OD) * PX_POZIOMO;
  const tory = dania.map((d, k) => {
    const kafle = bloki.filter((b) => b.danie === k).map((b) => {
      const waskie = Math.max(1, (b.pasow ?? 2) - 1);
      const top = b.rownolegly && !b.glowny ? 42 + (b.pas - 1) * (14 / waskie) : 2;
      const wys = !b.rownolegly ? 52 : b.glowny ? 36 : 14 / waskie - 2;
      const miejsce = (b.koniec - b.start) * PX_POZIOMO;
      return `<button type="button" class="${klasyKafla(b, pokazany)}" data-akcja="wybierz" data-klucz="${klucz(b)}" aria-label="${esc(d.nazwa)}: ${esc(b.etykieta)}"
        style="left:${x(b.start).toFixed(1)}px;width:${(miejsce - 4).toFixed(1)}px;top:${top}px;height:${wys}px">${napisKafla(b, pokazany)}</button>`;
    });
    return `<div class="sekcja" style="gap:4px"><span class="wyciszony maly got-tor-nazwa">${esc(d.nazwa)}</span><div class="got-os" style="height:56px">${kafle.join("")}</div></div>`;
  });
  const cel = Math.max(0, (Math.max(m, OD) - OD - 8) * PX_POZIOMO);
  return `<div class="got-przewijana got-przewijana-x" data-os="x" data-cel="${cel.toFixed(0)}">
    <div class="got-os got-poziom" style="overflow:visible;width:${W.toFixed(0)}px">
      <div class="sekcja" style="gap:10px">${tory.join("")}</div>
      ${m > 0 ? `<span class="teraz-linia" style="top:0;bottom:0;width:2px;left:${x(m).toFixed(1)}px"></span>` : ""}</div></div>`;
}

// --- Karta „co teraz” ---

// Krok, który trzyma Ci ręce: przy garnku albo praca na początku kroku w tle, której jeszcze nie skończyłeś.
// Krótka praca (wsypać, wstawić) mija sama po swoim czasie; dłuższa i „zaglądasz” — gdy stukniesz „Zrobione”.
const wRekach = (b, m) => b.aktywny || (b.wolne == null && (b.dogl || b.praca > KROTKA_PRACA || m < b.start + b.praca));
const zrobiony = (sesja, k, i) => (sesja.zrobione ?? []).some((b) => b.danie === k && b.krok === i);
function moznaZaczac(b, sesja, dania) {
  const s = krokDania(dania[b.danie], b.krok);
  return Boolean(s) && s.po.every((j) => zrobiony(sesja, b.danie, j));
}
const krotkaPracaWTle = (b) => b.tlo && !b.dogl && b.praca <= KROTKA_PRACA;

// Co pokazuje karta: stuknięty kafelek; krótka praca w tle, gdy przyszła jej pora (wstawić do piekarnika
// w przerwie od krojenia); krok, który trzyma Ci ręce; krok do zaczęcia; a gdy czekasz — najbliższy koniec w tle.
function coPokazac(bloki, sesja, dania, m) {
  const wybranyBlok = wybrany && bloki.find((b) => klucz(b) === wybrany);
  if (wybranyBlok) return wybranyBlok;
  if (wybrany) wybrany = null;
  const trwa = bloki.filter((b) => b.stan === "trwa");
  const reczny = trwa.find((b) => wRekach(b, m));
  const doZaczecia = bloki.filter((b) => b.stan === "plan" && moznaZaczac(b, sesja, dania)).sort((a, b) => a.start - b.start);
  const terazDoZaczecia = doZaczecia.find((b) => b.start <= m + 0.5);
  // Krótka praca w tle (wstawić do piekarnika) wchodzi przed krok w rękach, chyba że stuknąłeś „za chwilę”.
  const krotka = doZaczecia.find((b) => b.start <= m + 0.5 && krotkaPracaWTle(b) && !((odlozone.get(klucz(b)) ?? -1) > m));
  if (krotka) return krotka;
  if (terazDoZaczecia && !reczny) return terazDoZaczecia;
  return reczny ?? doZaczecia[0] ?? bloki.filter((b) => b.stan === "plan").sort((a, b) => a.start - b.start)[0]
    ?? [...trwa].sort((a, b) => a.koniec - b.koniec)[0] ?? null;
}

let notatki = {}; // Twoje notatki do przepisów — krótko w karcie
let zamiany = {}; // Twoje wersje przepisów: „ciecierzyca zamiast: fasola” (kroki są z oryginału)
let zamianyKlucz = "";
function notatkaKarty(b, dania) {
  const id = dania[b.danie].id;
  const t = notatki[id];
  return (zamiany[id] ? `<p class="notatka-karty">${esc(zamiany[id])}</p>` : "")
    + (t ? `<p class="notatka-karty"><span class="ciemny">Twoja notatka:</span> ${esc(t)}</p>` : "");
}
function ustawZamiany(app) {
  const klucz = JSON.stringify(app.dane.przepisy_zmiany ?? {});
  if (klucz === zamianyKlucz) return;
  zamianyKlucz = klucz;
  zamiany = {};
  const ids = Object.keys(app.dane.przepisy_zmiany ?? {});
  if (!ids.length) return;
  const ctx = kontekst(app.dane, tenTydzien());
  for (const id of ids) {
    const t = tekstZamian(app.dane, id, ctx);
    if (t) zamiany[id] = t;
  }
}

// W kuchni wystarczy krótka nazwa: bez dopisków w nawiasach, procentów i „mielona”.
const nazwaWKuchni = (pid) => nazwaProduktu(prod[pid]?.nazwa ?? pid)
  .replace(/\s*\([^)]*\)/g, "").replace(/\s*\/.*$/, "").replace(/\s+\d+%/g, "").replace(/\s+(mielon|mrożon)[aey]+$/i, "").trim();

// Składniki kroku z ilościami na tyle porcji, ile gotujesz; „potem” — druga partia w tym samym kroku.
function skladnikiKroku(d, s, porcje) {
  const czynnik = (porcje ?? d.p.porcje) / d.p.porcje;
  const wiersze = (s?.skl ?? []).map((x, j) => {
    const [pid, czesc] = Array.isArray(x) ? x : [x, 1];
    const sk = d.p.skladniki.find(([q]) => q === pid);
    if (!sk) return "";
    return `${j === s.potem ? `<li class="potem">potem</li>` : ""}<li><span>${esc(nazwaWKuchni(pid))}</span><b>${esc(skalujMiare(sk[2], czynnik * czesc))}</b></li>`;
  }).join("");
  return wiersze ? `<ul class="got-skl">${wiersze}</ul>` : "";
}

function karta(b, sesja, dania, m) {
  const d = dania[b.danie];
  const s = krokDania(d, b.krok);
  const glowa = `<p class="co">${esc(d.nazwa)}</p><p class="krok-tekst">${esc(b.etykieta)}</p>`
    + (s?.rada ? `<p class="got-rada">${esc(s.rada)}</p>` : "");
  // Przy rozwiniętym planie karta jest krótka (danie, krok, minutnik, przycisk) — składniki wracają po „schowaj plan”.
  const krotka = pokazPlan && !poziomo();
  const tresc = krotka ? `<p class="co">${esc(d.nazwa)}</p><p class="krok-tekst">${esc(b.etykieta)}</p>`
    : glowa + skladnikiKroku(d, s, sesja.porcje?.[b.danie]) + notatkaKarty(b, dania);
  const wroc = wybrany ? `<button type="button" class="link" data-akcja="terazWroc">wróć do teraz</button>` : "";
  if (b.stan === "trwa") {
    // Krok przy garnku: minutnik cichy, jasny dopiero w ostatnich 2 minutach (wtedy też „+1 min”).
    if (b.aktywny) {
      const zostalo = (b.koniecPlan ?? b.koniec) - m;
      const koncowka = zostalo <= 2;
      return `${tresc}<div class="got-rzad"><p class="minutnik${koncowka ? "" : " cichy"}" aria-live="off">${mmss(zostalo)}</p>
        ${koncowka ? `<button type="button" class="link" data-akcja="minuta" data-danie="${b.danie}" data-krok="${b.krok}">+1 min</button>` : ""}
        <button type="button" class="przycisk glowny" data-akcja="zrobione" data-danie="${b.danie}" data-krok="${b.krok}">Zrobione</button></div>${wroc}`;
    }
    if (wRekach(b, m)) return `${tresc}<div class="got-rzad"><span></span><button type="button" class="przycisk glowny" data-akcja="zrobione" data-danie="${b.danie}" data-krok="${b.krok}">Zrobione</button></div>${wroc}`;
    return `${tresc}<div class="got-rzad"><p class="minutnik cichy" aria-live="off">${mmss(b.koniec - m)}</p>
      <button type="button" class="przycisk" data-akcja="zrobione" data-danie="${b.danie}" data-krok="${b.krok}">Gotowe wcześniej</button></div>${wroc}`;
  }
  if (b.stan === "plan") {
    const mozna = moznaZaczac(b, sesja, dania);
    const kiedy = b.start <= m + 0.5 ? "" : `<p class="minutnik cichy">za ${Math.ceil(b.start - m)} min</p>`;
    // Krótka praca, która weszła przed krok w rękach: można ją odłożyć o 2 minuty i wrócić do garnka.
    const wRekachInny = !wybrany && sesja.wTrakcie.some((x) => wRekach(x, m));
    const pozniej = wRekachInny && krotkaPracaWTle(b) ? `<button type="button" class="link" data-akcja="pozniej" data-klucz="${klucz(b)}">za chwilę</button>` : "";
    return `${tresc}<div class="got-rzad">${kiedy || "<span></span>"}${pozniej}${mozna ? `<button type="button" class="przycisk glowny" data-akcja="startKroku" data-danie="${b.danie}" data-krok="${b.krok}">Zaczynam</button>` : ""}</div>${wroc}`;
  }
  return `${glowa}<p class="wyciszony">zrobione</p>${wroc}`;
}

// Pod kartą: co dzieje się w tle i ile mu zostało.
function listaWTle(bloki, dania, pokazany, m) {
  if (wybrany) return "";
  const tlo = bloki.filter((b) => b.stan === "trwa" && (!pokazany || klucz(b) !== klucz(pokazany))).sort((a, b) => a.koniec - b.koniec);
  if (!tlo.length) return "";
  const opis = (b) => krokDania(dania[b.danie], b.krok)?.w_tle || b.etykieta.toLowerCase();
  return `<div class="got-wtle">${tlo.map((b) => `<p><span>${esc(dania[b.danie].nazwa)} · ${esc(opis(b))}</span><b>${Math.max(0, Math.ceil(b.koniec - m))} min</b></p>`).join("")}</div>`;
}

// Alarm: krok w tle się skończył — cały ekran, dźwięk co kilka sekund, aż stukniesz.
const alarmy = (wTrakcie, m) => wTrakcie.map((b, i) => ({ ...b, i })).filter((b) => !b.aktywny && b.koniec <= m);
function rysujAlarm(b, dania) {
  document.body.classList.remove("gotowanie-poziomo");
  document.body.classList.add("gotowanie-alarm");
  const s = krokDania(dania[b.danie], b.krok);
  return `<div class="got-alarm" role="alert"><p class="co">${esc(dania[b.danie].nazwa)}</p>
    <h1>${esc(s?.alarm || `${b.e ?? s?.e ?? "Krok"} — gotowe`)}</h1>
    <button type="button" class="przycisk glowny szeroki" data-akcja="wylacz" data-danie="${b.danie}" data-krok="${b.krok}">Wyłączam</button></div>`;
}

export function rysuj(app) {
  prod = produkty(app.dane);
  document.body.classList.remove("gotowanie-alarm");
  // Sesja z dawnej wersji planera (kroki po kolei) nie pasuje do nowego planu — zaczynamy od nowa.
  // Gdy była to sesja na tydzień, zostaje koniec gotowania z „Włóż porcje do lodówki”.
  const stara = app.dane.gotowanie;
  if (stara?.start && stara.v !== 2) {
    if (stara.tydzien) {
      const dania = przygotuj(stara.dania);
      app.dane.gotowanie = {
        ...nowaSesja(app, stara.dania, stara.start, stara.tydzien),
        zrobione: dania.flatMap((d, k) => d.kroki.map((s) => ({ danie: k, krok: s.i, start: 0, koniec: 0, aktywny: true, e: s.e }))),
        koniecMin: minutaTeraz(stara),
        stara: true, // bez osi i czasu — kroki sprzed aktualizacji nie mają godzin
      };
    } else app.dane.gotowanie = null;
  }
  if (app.argument?.startsWith("razem/")) {
    const kod = app.argument.slice(6);
    const sesja = app.dane.gotowanie;
    if (!(sesja?.start && sesja.razem?.kod === kod)) return rysujDolaczenie(app, kod);
  }
  if (app.argument?.startsWith("przepis/") && !app.dane.gotowanie?.start) {
    const [idZAdresu, n] = app.argument.slice(8).split("/");
    const id = decodeURIComponent(idZAdresu);
    porcjeStartu = Number(n) > 0 ? Number(n) : null;
    if (przepisy()[id]) return rysujStart(app, [id]);
  }
  const sesja = app.dane.gotowanie;
  if (!sesja?.start) {
    // Po ugotowaniu na tydzień ekran jest czysty: bez planu gotowania, który już był.
    const planTygodnia = app.dane.tygodnie[tenTydzien()];
    if (planTygodnia?.ugotowano) return rysujUgotowane(planTygodnia);
    return rysujStart(app, daniaPlanu(app));
  }
  return rysujGotowanie(app, sesja);
}

function uloz2(os, kartaHtml, pod = "") {
  document.body.classList.toggle("gotowanie-poziomo", poziomo());
  return poziomo()
    ? `<div class="got-poziomo"><div class="got">${os}</div><div class="got"><section class="got-karta">${kartaHtml}</section>${pod}</div></div>`
    : `<div class="got">${os}<section class="got-karta">${kartaHtml}</section>${pod}</div>`;
}

function rysujUgotowane(planTygodnia) {
  document.body.classList.remove("gotowanie-poziomo");
  const nastepne = dodaj(planTygodnia.od, 7);
  return `<div class="najpierw"><h1>Ugotowane</h1>
    <span class="wyciszony">Porcje z tego tygodnia są w lodówce i zamrażarce. Następne gotowanie w poniedziałek ${Number(nastepne.slice(8))}.${nastepne.slice(5, 7)}.</span></div>`;
}

// Przed startem: ile to potrwa, pytanie o rybę z zamrażarki (tylko gdy trzeba), oś i „Zaczynam”.
function rysujStart(app, ids) {
  document.body.classList.remove("gotowanie-poziomo");
  if (!ids.length) {
    return `<div class="najpierw"><h1>Nie ma planu na ten tydzień</h1>
      <span class="wyciszony">Ułóż tydzień, a tutaj zobaczysz plan poniedziałkowego gotowania krok po kroku. Pojedynczy przepis ugotujesz z listy przepisów.</span>
      <div class="przyciski"><a class="przycisk glowny" href="#tydzien">Ułóż tydzień</a><a class="link" href="#wiecej/przepisy">przepisy</a></div></div>`;
  }
  if (zaproszenie && ids.length > 1) return rysujZaproszenie(app, ids);
  const p = przepisy();
  const rozmrazanie = ids.filter((id) => rozmrozone[id] === "nie");
  const pytania = ids.filter((id) => mrozonaRyba(p[id]).length && !rozmrozone[id]);
  const dania = przygotuj(ids, rozmrazanie);
  const plan0 = uloz(dania);
  const surowe = wszystkieBloki(dania, plan0, [], []);
  const pokazany = wybrany ? surowe.find((b) => klucz(b) === wybrany) ?? null : null;
  const bloki = uklad(surowe, pokazany);
  const gora = `<div class="got-gora"><b>ok. ${Math.round(koniecPlanu(plan0))} min</b>${przyciskWiecej("opcjeStartu", { dania: ids.join(",") })}</div>`;
  const pytanieHtml = pytania.map((id) => `<div class="got-pytanie"><span>${pytania.length > 1 || ids.length > 1 ? `Ryba do: ${esc(krotkaNazwa(p[id].nazwa))} — rozmrożona?` : "Ryba rozmrożona?"}</span>
    <span class="rzad"><button type="button" class="przycisk maly" data-akcja="rozmrozone" data-id="${esc(id)}" data-odp="tak">tak</button>
    <button type="button" class="przycisk maly" data-akcja="rozmrozone" data-id="${esc(id)}" data-odp="nie">nie</button></span></div>`).join("");
  // Przed startem oś ma cały ekran nad „Zaczynam” (miejsce na pytanie o rybę odejmujemy).
  const okno = Math.max(240, (window.innerHeight || 760) - 300 - pytania.length * 64);
  const os = poziomo() ? osPozioma(dania, bloki, 0, pokazany) : osPionowa(dania, bloki, 0, pokazany, okno);
  // Dopóki czeka pytanie o rybę, świeci pytanie, a „Zaczynam” jest szary.
  const przycisk = `<button type="button" class="przycisk${pytania.length ? "" : " glowny"} szeroki got-zaczynam" data-akcja="zacznij" data-dania="${ids.join(",")}">Zaczynam</button>`;
  document.body.classList.toggle("gotowanie-poziomo", poziomo());
  return `<div class="got got-start">${gora}${pytanieHtml}${os}${przycisk}</div>`;
}

function rysujGotowanie(app, sesja) {
  notatki = app.dane.notatki ?? {};
  ustawZamiany(app);
  const { dania, m, przyszle, wTrakcie, zrobione } = plan(sesja);
  if (sesja.koniecMin == null) {
    const [alarm] = alarmy(wTrakcie, m);
    if (alarm) return rysujAlarm(alarm, dania);
  }
  const surowe = wszystkieBloki(dania, przyszle, wTrakcie, zrobione, m);
  const koniecGotowania = !wTrakcie.length && !przyszle.length;
  const pokazany = koniecGotowania ? null : coPokazac(surowe, sesja, dania, m);
  const bloki = uklad(surowe, pokazany);
  const z = sesja.razem;
  const zOsia = !sesja.stara && (poziomo() || z || pokazPlan || koniecGotowania);
  let gora;
  if (sesja.koniecMin != null) {
    gora = `<div class="got-gora"><b>${z ? "Twoja część gotowa" : "Gotowe"}</b>${sesja.stara ? "" : `<span class="wyciszony maly">w ${odmiana(Math.round(sesja.koniecMin), "minutę", "minuty", "minut")}</span>`}</div>`;
  } else if (z) {
    const koniec = Math.max(m, koniecPlanu(bloki));
    const koniecWszystkich = Math.max(koniec, ...z.grupy.map((g, k) => (k === z.ja ? 0 : planOsoby(g).koniec)));
    gora = `<div class="got-gora"><b>${m < 0 ? `Start za ${Math.ceil(-m)} min` : `Minuta ${Math.floor(m)}`}</b><span class="wyciszony maly">${ileOsob(z.grupy.length)} · do końca ok. ${Math.max(0, Math.round(koniecWszystkich - Math.max(m, 0)))} min</span>${przyciskWiecej("opcjeGotowania")}</div>`
      + `<div class="got-postep" aria-hidden="true"><span style="width:${Math.min(100, Math.max(0, m) / Math.max(1, koniecWszystkich) * 100).toFixed(1)}%"></span></div>`;
  } else {
    gora = `<div class="got-gora">${poziomo() ? "<span></span>" : `<button type="button" class="link got-plan" data-akcja="calyPlan">${pokazPlan ? "schowaj plan" : "cały plan"}</button>`}${przyciskWiecej("opcjeGotowania")}</div>`;
  }
  let kartaHtml;
  if (koniecGotowania) {
    kartaHtml = sesja.tydzien
      ? `<p class="krok-tekst">Wszystko ugotowane</p><p class="wyciszony">Rozłóż do pudełek: część do lodówki, część do zamrażarki. Planer zapisze terminy.</p>
         <div class="rzad"><button type="button" class="przycisk glowny" data-akcja="koniec">Włóż porcje do lodówki</button></div>`
      : `<p class="krok-tekst">Gotowe. Smacznego.</p><div class="rzad"><button type="button" class="przycisk glowny" data-akcja="koniec">Zakończ</button></div>`;
  } else {
    kartaHtml = karta(bloki.find((b) => klucz(b) === klucz(pokazany)) ?? pokazany, sesja, dania, m);
  }
  if (z) kartaHtml += coRobiaInni(z, m);
  const os = !zOsia ? "" : poziomo() ? osPozioma(dania, bloki, m, pokazany) : z ? osRazem(sesja, dania, bloki, m, pokazany) : osPionowa(dania, bloki, m, pokazany);
  return uloz2(gora + os, kartaHtml, koniecGotowania ? "" : listaWTle(bloki, dania, pokazany, m));
}

// --- Gotowanie razem: zaproszenie, dołączanie i oś z kolumną dla każdej osoby ---

let zaproszenie = null; // {osoby, za} — ekran zapraszania przed startem

// Sesja: dania, porcje (ilości w karcie), rozmrażanie, kroki w trakcie i zrobione (numery kroków z przepisu).
function nowaSesja(app, ids, start, tydzien, razem = null, rozmrazanie = []) {
  const p = przepisy();
  return {
    v: 2, start, dania: ids,
    // Ilości w karcie: tyle porcji, ile gotujesz według planu tego tygodnia (albo z adresu przepisu), inaczej jak w przepisie.
    porcje: ids.map((id) => (ids.length === 1 && porcjeStartu) || porcjeDoGotowania(app.dane, tenTydzien(), id) || p[id].porcje),
    rozmrazanie, wTrakcie: [], zrobione: [], tydzien, ...(razem ? { razem } : {}),
  };
}

function rysujZaproszenie(app, ids) {
  document.body.classList.remove("gotowanie-poziomo");
  const maks = Math.min(MAKS_OSOB, ids.length);
  const n = Math.min(zaproszenie.osoby, maks);
  const grupy = podzielDania(ids, n);
  const plany = grupy.map(planOsoby);
  const razem = Math.round(Math.max(...plany.map((p) => p.koniec)));
  const sam = Math.round(planOsoby(ids).koniec);
  const start = Date.now() + zaproszenie.za * 60000;
  const maksPraca = Math.max(...plany.map((p) => p.praca), 1);
  return `<header class="naglowek"><h1>Gotujemy razem</h1>
      <p class="wyciszony">${esc(przygotuj(ids).map((d) => d.nazwa).join(", "))}</p></header>
    <section class="sekcja"><span class="ciemny maly">Ile osób gotuje</span>
      <div class="rzad" role="group" aria-label="Ile osób gotuje" style="gap:8px">${[1, 2, 3].filter((k) => k <= maks).map((k) => `
        <button type="button" class="przycisk${k === n ? " wybrany-wybor" : ""}" aria-pressed="${k === n}" data-akcja="razemOsoby" data-n="${k}" style="min-width:56px">${k === 1 ? "sam" : k}</button>`).join("")}</div></section>
    <section class="sekcja"><span class="ciemny maly">Kto co robi — każdy gotuje swoje dania od początku do końca</span>
      ${grupy.map((g, k) => `<div class="osoba-podzial">
        <div class="rozsun"><b class="${k === 0 ? "jasny" : ""}">${NAZWY_OSOB[k]}</b><span class="ciemny maly">ok. ${plany[k].praca} min przy garnku</span></div>
        <span class="wyciszony">${esc(plany[k].dania.map((d) => d.nazwa).join(", "))}</span>
        <span class="pasek-pracy" aria-hidden="true"><span style="width:${Math.round(plany[k].praca / maksPraca * 100)}%"></span></span></div>`).join("")}
      <span>${n === 1 ? `Razem ok. ${sam} min` : `Razem ok. ${razem} min (sam: ok. ${sam})`}</span></section>
    <div class="rozsun"><span>Start ${godzina(start)} · ${zaproszenie.za ? `za ${zaproszenie.za} min` : "teraz"}</span>
      <span class="rzad"><button type="button" class="link" data-akcja="razemStart" data-o="-5">wcześniej</button>
        <button type="button" class="link" data-akcja="razemStart" data-o="5">później</button></span></div>
    ${n === 1
      ? `<button type="button" class="przycisk glowny szeroki" data-akcja="zacznij" data-dania="${ids.join(",")}">Zaczynam</button>`
      : `<button type="button" class="przycisk glowny szeroki" data-akcja="razemWyslij" data-dania="${ids.join(",")}">Wyślij zaproszenie</button>
         <p class="ciemny maly">Druga osoba dostaje link, otwiera go w Safari i nic nie instaluje. Telefony nie łączą się ze sobą: każdy liczy ten sam plan od wspólnej godziny startu.</p>`}
    <button type="button" class="link" data-akcja="razemZamknij">wróć</button>`;
}

function rysujDolaczenie(app, kod) {
  document.body.classList.remove("gotowanie-poziomo");
  const z = czytajKod(kod);
  if (!z) {
    return `<div class="najpierw"><h1>Ten link nie działa</h1>
      <span class="wyciszony">Link do wspólnego gotowania jest niepełny albo pochodzi z innej wersji planera. Poproś o nowy.</span></div>`;
  }
  const wszystkie = z.grupy.flat().map((id) => planOsoby([id]).dania[0].nazwa);
  const zaIle = Math.round((z.start - Date.now()) / 60000);
  const kiedy = zaIle > 0 ? `start ${godzina(z.start)} · za ${zaIle} min` : zaIle === 0 ? `start ${godzina(z.start)} · teraz` : `trwa od ${-zaIle} min`;
  const trwa = app.dane.gotowanie?.start ? `<p class="ciemny maly">Masz otwarte inne gotowanie — dołączenie je zakończy.</p>` : "";
  const czesc = (k) => planOsoby(z.grupy[k]);
  if (z.grupy.length === 2) {
    return `<div class="najpierw"><span class="wyciszony maly">Zaproszenie do gotowania</span>
        <h1>${esc(wszystkie.join(", "))}</h1><span class="wyciszony">${kiedy}</span></div>
      <section class="sekcja"><span class="ciemny maly">Twoja część</span>
        <span class="jasny" style="font-size:19px">${esc(czesc(1).dania.map((d) => d.nazwa).join(", "))}</span>
        <span class="wyciszony">${odmiana(czesc(1).bloki.length, "krok", "kroki", "kroków")} · ok. ${czesc(1).praca} min przy garnku</span></section>
      <button type="button" class="przycisk glowny szeroki" data-akcja="razemDolacz" data-ja="1">Dołączam</button>${trwa}
      <p class="ciemny maly">Nie musisz nic instalować. Ekran nie zgaśnie, dopóki gotujecie, a minutniki zadzwonią, gdy planer jest na ekranie.</p>`;
  }
  return `<div class="najpierw"><span class="wyciszony maly">Zaproszenie do gotowania we troje</span>
      <h1>${esc(wszystkie.join(", "))}</h1><span class="wyciszony">${kiedy}</span></div>
    <section class="sekcja"><span class="ciemny maly">Którą osobą jesteś? Ustalcie to między sobą.</span>
      ${[1, 2].map((k) => `<button type="button" class="przycisk szeroki" style="justify-content:space-between;gap:12px;text-align:left" data-akcja="razemDolacz" data-ja="${k}">
        <span>${NAZWY_OSOB[k]}: ${esc(czesc(k).dania.map((d) => d.nazwa).join(", "))}</span><span class="ciemny maly">ok. ${czesc(k).praca} min</span></button>`).join("")}</section>${trwa}
    <p class="ciemny maly">Nie musisz nic instalować. Wszystko zostaje w Twoim telefonie.</p>`;
}

// Co robią pozostałe osoby według planu (telefony nie wiedzą o sobie nic więcej).
function cudzeBloki(z, m) {
  return z.grupy.flatMap((g, k) => (k === z.ja ? [] : planOsoby(g).bloki.map((b) => ({
    ...b, osoba: k, etykieta: b.e, nazwaDania: planOsoby(g).dania[b.danie].nazwa, minal: b.koniec <= m,
  }))));
}

function coRobiaInni(z, m) {
  return z.grupy.map((g, k) => {
    if (k === z.ja) return "";
    const bloki = planOsoby(g).bloki.filter((b) => b.aktywny);
    const teraz = bloki.find((b) => b.start <= m && m < b.koniec);
    const potem = bloki.find((b) => b.start > m);
    const b = teraz ?? potem;
    const kto = k === 0 && z.ja !== 0 ? "Osoba, która zaprosiła" : NAZWY_OSOB[k];
    if (!b) return `<p class="ciemny maly">${kto}: swoja część gotowa.</p>`;
    return `<p class="ciemny maly">${kto} ${teraz ? "teraz" : `za ${Math.ceil(b.start - m)} min`}: ${esc(planOsoby(g).dania[b.danie].nazwa.toLowerCase())}, ${esc(b.e.toLowerCase())}</p>`;
  }).join("");
}

// Oś 2A: kolumna „Ty”, kolumny pozostałych osób i wąski pas „samo się robi” po prawej.
function osRazem(sesja, dania, bloki, m, pokazany) {
  const z = sesja.razem;
  const mOs = Math.max(m, OD);
  const od = OD;
  const px = PX;
  const cudze = cudzeBloki(z, m);
  const H = (Math.max(zakresOsi(bloki, m), ...cudze.map((b) => b.koniec + 4)) - od) * px;
  const y = (t) => (t - od) * px;
  const n = z.grupy.length;
  const SAMO = 48;
  const kol = `((100% - 34px - ${SAMO}px - ${n * 6}px) / ${n})`;
  const kolumna = (osoba) => (osoba === z.ja ? 0 : osoba < z.ja ? osoba + 1 : osoba);
  const lewo = (osoba) => `calc(34px + ${kolumna(osoba)} * (${kol} + 6px))`;
  const moje = bloki.map((b) => ({ ...b, osoba: z.ja, moj: true }));
  const wszystkie = [...moje, ...cudze];
  // Kroki „samo się robi” wszystkich osób dzielą wąski pas; nachodzące na siebie stają obok siebie.
  const bierne = wszystkie.filter((b) => !b.aktywny).sort((a, b) => a.start - b.start);
  const tory = [];
  for (const b of bierne) {
    let t = tory.findIndex((koniec) => koniec <= b.start);
    if (t < 0) { t = tory.length; tory.push(0); }
    tory[t] = b.koniec;
    b.tor = t;
  }
  const szerToru = (SAMO - (Math.max(tory.length, 1) - 1) * 2) / Math.max(tory.length, 1);
  const kafle = wszystkie.map((b) => {
    const wys = (b.koniec - b.start) * px - 3;
    const poz = b.aktywny
      ? `left:${lewo(b.osoba)};width:calc(${kol})`
      : `left:calc(100% - ${SAMO}px + ${(b.tor * (szerToru + 2)).toFixed(1)}px);width:${szerToru.toFixed(1)}px`;
    const styl = `top:${y(b.start).toFixed(1)}px;height:${wys.toFixed(1)}px;${poz}`;
    if (!b.moj) {
      const napis = b.aktywny && wys >= 26 && !b.minal ? `${wys >= 40 ? `<span class="danie">${esc(b.nazwaDania)}</span>` : ""}<span>${esc(b.etykieta)}</span>` : "";
      return `<span class="kafel cudzy ${b.aktywny ? "aktywny" : "bierny"}${b.minal ? " minal" : ""}" style="${styl}" aria-hidden="true">${napis}</span>`;
    }
    const napis = b.aktywny && wys >= 26 && b.stan !== "zrobiony"
      ? `${wys >= 40 ? `<span class="danie">${esc(dania[b.danie].nazwa)}</span>` : ""}<span>${esc(b.etykieta)}</span>` : "";
    return `<button type="button" class="${klasyKafla(b, pokazany)}" data-akcja="wybierz" data-klucz="${klucz(b)}" aria-label="${esc(dania[b.danie].nazwa)}: ${esc(b.etykieta)}" style="${styl}">${napis}</button>`;
  });
  const podzialka = [];
  for (let t = 0; t <= od + H / px; t += 10) podzialka.push(`<span class="got-podzialka" style="left:0;top:${(y(t) - 7).toFixed(1)}px">${t}'</span>`);
  const naglowki = [...Array(n).keys()].sort((a, b) => kolumna(a) - kolumna(b)).map((k) => `<span${k === z.ja ? ' class="jasny"' : ""}>${k === z.ja ? "Ty" : k === 0 ? "Zaprasza" : NAZWY_OSOB[k]}</span>`);
  return `<div class="got-kolumny" style="grid-template-columns:34px repeat(${n},minmax(0,1fr)) ${SAMO}px"><span></span>${naglowki.join("")}<span>samo</span></div>
    ${przewijana(m, H, `<div class="got-os got-pion got-razem" style="height:__WYS__" aria-label="Oś czasu">${podzialka.join("")}${kafle.join("")}
      <span class="teraz-linia" style="left:30px;right:0;height:2px;top:${(y(mOs) - 1).toFixed(1)}px"></span></div>`)}`;
}

// Link przez okno udostępniania (AirDrop, Wiadomości…), a gdy go nie ma — do schowka.
function udostepnijZaproszenie(sesja) {
  const z = sesja.razem;
  const url = adresZaproszenia(z.kod);
  const tekst = `Gotujemy razem: ${przygotuj(z.grupy.flat()).map((d) => d.nazwa).join(", ")}. Start ${godzina(sesja.start)}.`;
  if (navigator.share) navigator.share({ title: "Gotujemy razem", text: tekst, url }).catch(() => {});
  else kopiujTekst(`${tekst} ${url}`).then(() => powiadom("Link skopiowany — wklej go drugiej osobie."));
}

// --- Minutniki, dźwięk i ekran, który nie gaśnie ---
// iPhone: dźwięk strony gra przy wyciszonym telefonie tylko w trybie „odtwarzanie” (audioSession),
// a przeglądarka odblokowuje go dopiero po stuknięciu — dlatego „Zaczynam” gra krótki sygnał.

function dzwiek() {
  try {
    if (navigator.audioSession) navigator.audioSession.type = "playback";
    if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state !== "running") audio.resume?.().catch(() => {});
    return audio;
  } catch {
    return null;
  }
}

function pik(ile = 3, glosno = 0.4) {
  const a = dzwiek();
  if (!a) return;
  try {
    for (let n = 0; n < ile; n++) {
      const t = n * 0.35;
      const osc = a.createOscillator();
      const glos = a.createGain();
      osc.frequency.value = 880;
      glos.gain.setValueAtTime(0.0001, a.currentTime + t);
      glos.gain.exponentialRampToValueAtTime(glosno, a.currentTime + t + 0.02);
      glos.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + t + 0.25);
      osc.connect(glos).connect(a.destination);
      osc.start(a.currentTime + t);
      osc.stop(a.currentTime + t + 0.3);
    }
    // Po sygnale oddajemy dźwięk innym aplikacjom (muzyka, podcast).
    clearTimeout(pik.oddaj);
    pik.oddaj = setTimeout(() => { if (navigator.audioSession) navigator.audioSession.type = "auto"; }, ile * 350 + 500);
  } catch { /* bez dźwięku */ }
}

// Każde stuknięcie w czasie gotowania budzi dźwięk, gdyby iPhone go uśpił (np. po wyjściu z planera).
document.addEventListener("pointerdown", () => { if (audio && audio.state !== "running") dzwiek(); }, { passive: true });

async function nieGasnij() {
  try {
    if ("wakeLock" in navigator && !blokada) {
      blokada = await navigator.wakeLock.request("screen");
      blokada.addEventListener("release", () => { blokada = null; });
    }
  } catch { /* przeglądarka nie pozwala — ekran zgaśnie jak zwykle */ }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && zegar) nieGasnij();
});

// Przewijanie osi: ekran odświeża się co sekundę, więc pamiętamy, gdzie ją zostawiłeś.
// Oś pionowa przewija się w dół (scrollTop), pozioma w bok (scrollLeft). Po obróceniu telefonu zaczynamy od „teraz”.
const przewin = { kiedy: 0, pozycja: 0, ustawione: -1, os: "y" };
const PAMIEC_PRZEWINIECIA_MS = 20000;
function ustawPrzewiniecie() {
  const el = document.querySelector(".got-przewijana");
  if (!el) return;
  const os = el.dataset.os === "x" ? "x" : "y";
  const wlasnosc = os === "x" ? "scrollLeft" : "scrollTop";
  if (przewin.os !== os) Object.assign(przewin, { os, kiedy: 0, pozycja: 0 });
  const reczne = Date.now() - przewin.kiedy < PAMIEC_PRZEWINIECIA_MS;
  el[wlasnosc] = reczne ? przewin.pozycja : Number(el.dataset.cel);
  przewin.ustawione = el[wlasnosc];
  el.addEventListener("scroll", () => {
    if (Math.abs(el[wlasnosc] - przewin.ustawione) < 2) return; // to nasze ustawienie, nie palec
    przewin.kiedy = Date.now();
    przewin.pozycja = el[wlasnosc];
    przewin.ustawione = -1;
  }, { passive: true });
}

export function poNarysowaniu(app) {
  sledzObrot(app);
  ustawPrzewiniecie();
  if (app.dane.gotowanie?.start && !zegar) {
    nieGasnij();
    zegar = setInterval(() => {
      // Minutniki dzwonią także wtedy, gdy zajrzysz do przepisu albo na inną zakładkę.
      const sesja = app.dane.gotowanie;
      if (!sesja?.start) return zatrzymaj();
      const m = minutaTeraz(sesja);
      if (sesja.koniecMin == null) {
        // Krok przy garnku: jeden sygnał na koniec. Krok w tle: alarm co 3 sekundy, aż stukniesz „Wyłączam”.
        for (const b of sesja.wTrakcie ?? []) {
          const klucz = `${b.danie}-${b.krok}-${b.koniec}`;
          if (b.aktywny && b.koniec <= m && !zadzwonione.has(klucz)) {
            zadzwonione.add(klucz);
            pik();
          }
        }
        if (alarmy(sesja.wTrakcie ?? [], m).length && Date.now() - ostatniAlarm > 3000) {
          ostatniAlarm = Date.now();
          pik(4, 0.6);
          navigator.vibrate?.([400, 150, 400]);
        }
      }
      if (sesja.koniecMin == null && app.ekran === "gotowanie" && document.getElementById("arkusz").hidden) app.odswiez();
    }, 1000);
  }
}

// Obrócenie telefonu przełącza oś między pionową a poziomą.
let obserwujeObrot = false;
function sledzObrot(app) {
  if (obserwujeObrot || !window.matchMedia) return;
  obserwujeObrot = true;
  window.matchMedia(POZIOMO).addEventListener?.("change", () => { if (app.ekran === "gotowanie") app.odswiez(); });
}

export function poOpuszczeniu() {
  document.body.classList.remove("gotowanie-poziomo", "gotowanie-alarm");
  wybrany = null;
}

// Koniec albo przerwanie gotowania: bez minutników i bez blokady ekranu.
function zatrzymaj() {
  poOpuszczeniu();
  clearInterval(zegar);
  zegar = null;
  blokada?.release?.();
  blokada = null;
}

// Przepis na tyle porcji, ile gotujesz z planu tego tygodnia (jak na liście zakupów).
function adresPrzepisu(app, id) {
  const n = porcjeDoGotowania(app.dane, tenTydzien(), id);
  return `#przepis/${encodeURIComponent(id)}${n ? `/${n}` : ""}`;
}

// „⋯” przy gotowaniu: przepisy dań, zaproszenie, przerwanie — rzadkie rzeczy poza kartą „Teraz”.
function opcjeGotowania(app) {
  const sesja = app.dane.gotowanie;
  if (!sesja?.start) return;
  const p = przepisy();
  arkuszOpcji("Więcej", [
    ...sesja.dania.map((id) => ({ nazwa: `Przepis: ${krotkaNazwa(p[id]?.nazwa ?? id)}`, href: adresPrzepisu(app, id) })),
    sesja.razem?.ja === 0 ? { nazwa: "Wyślij zaproszenie jeszcze raz", akcja: "razemUdostepnij" } : null,
    sesja.koniecMin == null ? { nazwa: "Przerwij gotowanie", akcja: "przerwij" } : null,
  ]);
}

// Krok w trakcie po daniu i numerze kroku (nie po pozycji na liście, która przesuwa się po każdym „Zrobione”).
const indeksKroku = (sesja, cel) => sesja.wTrakcie.findIndex((b) => b.danie === Number(cel.dataset.danie) && b.krok === Number(cel.dataset.krok));

function zakonczKrok(sesja, i, m) {
  const [b] = sesja.wTrakcie.splice(i, 1);
  if (!b) return;
  sesja.zrobione.push({ ...b, koniec: Math.max(m, b.start + 0.5) });
  const dania = przygotuj(sesja.dania, sesja.rozmrazanie);
  const zostalo = dania.some((d, k) => d.kroki.some((s) => !zrobiony(sesja, k, s.i)));
  if (!sesja.wTrakcie.length && !zostalo) sesja.koniecMin = m;
}

export const akcje = {
  opcjeGotowania(app) {
    opcjeGotowania(app);
  },
  opcjeStartu(app, cel) {
    const ids = cel.dataset.dania.split(",");
    const p = przepisy();
    arkuszOpcji("Więcej", [
      ids.length > 1 ? { nazwa: "Gotujemy razem", opis: "podziel dania między osoby", akcja: "razemOtworz" } : null,
      ...ids.map((id) => ({ nazwa: `Przepis: ${krotkaNazwa(p[id]?.nazwa ?? id)}`, href: adresPrzepisu(app, id) })),
    ]);
  },
  wybierz(app, cel) {
    wybrany = wybrany === cel.dataset.klucz ? null : cel.dataset.klucz;
    app.odswiez();
  },
  terazWroc(app) {
    wybrany = null;
    app.odswiez();
  },
  razemOtworz(app) {
    zamknijArkusz();
    zaproszenie = { osoby: 2, za: 5 };
    app.odswiez();
  },
  razemZamknij(app) {
    zaproszenie = null;
    app.odswiez();
  },
  razemOsoby(app, cel) {
    zaproszenie.osoby = Number(cel.dataset.n);
    app.odswiez();
  },
  razemStart(app, cel) {
    zaproszenie.za = Math.max(0, Math.min(120, zaproszenie.za + Number(cel.dataset.o)));
    app.odswiez();
  },
  razemWyslij(app, cel) {
    const ids = cel.dataset.dania.split(",");
    const grupy = podzielDania(ids, zaproszenie.osoby);
    const start = Math.round((Date.now() + zaproszenie.za * 60000) / 1000) * 1000;
    const kod = kodZaproszenia(start, grupy);
    const rozmrazanie = grupy[0].filter((id) => rozmrozone[id] === "nie");
    rozmrozone = {};
    app.dane.gotowanie = nowaSesja(app, grupy[0], start, tenTydzien(), { grupy, ja: 0, kod }, rozmrazanie);
    zaproszenie = null;
    pik();
    app.zapisz();
    udostepnijZaproszenie(app.dane.gotowanie);
    app.idz(`#gotowanie/razem/${kod}`);
  },
  razemUdostepnij(app) {
    zamknijArkusz();
    udostepnijZaproszenie(app.dane.gotowanie);
  },
  razemDolacz(app, cel) {
    const z = czytajKod(app.argument?.slice(6));
    if (!z) return;
    const ja = Number(cel.dataset.ja);
    zatrzymaj();
    app.dane.gotowanie = nowaSesja(app, z.grupy[ja], z.start, null, { grupy: z.grupy, ja, kod: z.kod });
    pik(); // pierwszy dźwięk po stuknięciu odblokowuje dźwięk w Safari
    app.zapisz();
    app.odswiez();
  },
  zacznij(app, cel) {
    const ids = cel.dataset.dania.split(",");
    zaproszenie = null;
    wybrany = null;
    pokazPlan = false;
    const rozmrazanie = ids.filter((id) => rozmrozone[id] === "nie");
    rozmrozone = {};
    app.dane.gotowanie = nowaSesja(app, ids, Date.now(), ids.length > 1 ? tenTydzien() : null, null, rozmrazanie);
    pik(2); // krótki sygnał: słychać, że dźwięk działa, a Safari odblokowuje go na dalsze minutniki
    const [pierwszy] = uloz(przygotuj(ids, rozmrazanie));
    if (pierwszy) akcje.startKroku(app, { dataset: { danie: String(pierwszy.danie), krok: String(pierwszy.krok) } });
    else app.zapisz();
  },
  startKroku(app, cel) {
    wybrany = null;
    const sesja = app.dane.gotowanie;
    const k = Number(cel.dataset.danie);
    const i = Number(cel.dataset.krok);
    const s = krokDania(przygotuj(sesja.dania, sesja.rozmrazanie)[k], i);
    if (!s || sesja.wTrakcie.some((b) => b.danie === k && b.krok === i) || zrobiony(sesja, k, i)) return;
    const m = minutaTeraz(sesja);
    sesja.wTrakcie.push({ danie: k, krok: i, start: m, koniec: m + s.min, aktywny: !(s.tlo || s.dogl), tlo: s.tlo, dogl: s.dogl, praca: s.praca, e: s.e });
    app.zapisz();
    app.odswiez();
  },
  zrobione(app, cel) {
    wybrany = null;
    const sesja = app.dane.gotowanie;
    const m = minutaTeraz(sesja);
    const i = indeksKroku(sesja, cel);
    const b = sesja.wTrakcie[i];
    if (!b) return;
    // Koniec pracy na początku kroku w tle: krok idzie w tło, a jego minutnik liczy się od teraz
    // (pieczenie trwa tyle, ile w przepisie, nawet gdy krojenie zajęło dłużej albo krócej).
    if (!b.aktywny && wRekach(b, m) && b.koniec > m) {
      b.koniec = m + Math.max(0, b.koniec - b.start - b.praca);
      b.wolne = m;
    } else zakonczKrok(sesja, i, m);
    app.zapisz();
    app.odswiez();
  },
  wylacz(app, cel) {
    const sesja = app.dane.gotowanie;
    zakonczKrok(sesja, indeksKroku(sesja, cel), minutaTeraz(sesja));
    app.zapisz();
    app.odswiez();
  },
  minuta(app, cel) {
    const sesja = app.dane.gotowanie;
    const b = sesja.wTrakcie[indeksKroku(sesja, cel)];
    if (!b) return;
    b.koniec = Math.max(b.koniec, minutaTeraz(sesja)) + 1;
    app.zapisz();
    app.odswiez();
  },
  calyPlan(app) {
    pokazPlan = !pokazPlan;
    wybrany = null;
    app.odswiez();
  },
  pozniej(app, cel) {
    odlozone.set(cel.dataset.klucz, minutaTeraz(app.dane.gotowanie) + 2);
    app.odswiez();
  },
  rozmrozone(app, cel) {
    rozmrozone[cel.dataset.id] = cel.dataset.odp;
    app.odswiez();
  },
  koniec(app) {
    const sesja = app.dane.gotowanie;
    if (sesja.tydzien && app.dane.tygodnie[sesja.tydzien] && !app.dane.tygodnie[sesja.tydzien].ugotowano) wlozDoLodowki(app.dane, sesja.tydzien);
    const wTygodniu = Boolean(sesja.tydzien);
    app.dane.gotowanie = null;
    zatrzymaj();
    app.zapisz();
    if (wTygodniu) {
      powiadom("Porcje są w lodówce i zamrażarce.");
      app.idz("#lodowka");
    } else app.idz("#gotowanie");
  },
  przerwij() {
    pokazArkusz(`<h1>Przerwać gotowanie?</h1><p class="wyciszony">Postęp i minutniki znikną. Porcje nie trafią do lodówki.</p>
      <button type="button" class="przycisk glowny szeroki" data-akcja="przerwijTak">Przerwij</button>
      <button type="button" class="przycisk szeroki" data-akcja="zamknij">Gotuję dalej</button>`);
  },
  przerwijTak(app) {
    app.dane.gotowanie = null;
    zatrzymaj();
    zamknijArkusz();
    app.zapisz();
    app.idz("#gotowanie");
  },
};
