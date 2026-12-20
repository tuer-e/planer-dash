// Dane planera: wszystko zapisane tylko w tym telefonie (pamięć przeglądarki), bez konta i serwera.
// Lodówka zamiast grafiku: po poniedziałkowym gotowaniu porcje trafiają do lodówki lub zamrażarki
// z terminem „dobre do”; jesz, na co masz ochotę, a planer tylko podpowiada, co zjeść najpierw.
import { Kontekst, generujOdNowa, generujTydzien, podmien, porcje, przepisyGrupy, slotyJedzone, zZamrazarki } from "../silnik/generator.js";
import { produktyZKatalogu, przepisyZKatalogu } from "../silnik/katalog.js";
import { dodaj, dzis, poniedzialek, roznica } from "./narzedzia.js";
import { nazwaProduktu } from "./miary.js";

const KLUCZ = "planer-dash";
const WERSJA_DANYCH = 1;
const TYGODNIE_HISTORII = 3;

// Neutralne ustawienia startowe — każdy wpisuje swoje przy pierwszym uruchomieniu.
export const DOMYSLNY_PROFIL = {
  plec: "M", wiek: 30, wzrost_cm: 175, waga_kg: 75, waga_docelowa_kg: 70, aktywnosc: "lekka", deficyt_kcal: 450,
  kcal_reczne: null, limit_sodu_mg: 2300, budzet_tydzien_zl: 170, tolerancja_budzetu_proc: 10,
  budzet_gosc_zl: 60, budzet_rodzinny_zl: 80, zamrazarka_pudelka: 8, wykluczone: [],
  dom: "dom", wyjazd: "wyjazd",
};

function puste() {
  return {
    wersja: WERSJA_DANYCH,
    profil: { ...DOMYSLNY_PROFIL },
    profil_ustawiony: false,
    zamiany_stale: {},
    produkty_zmiany: {},
    produkty_wlasne: {},
    zapasy: {},
    tygodnie: {},
    lodowka: [],
    gotowanie: null,
    kupione: {},
    dodatkowe: {},
    dopisane_produkty: {},
    notatki: {},
    przepisy_zmiany: {},
    uwagi: [],
    ostatnia_kopia: null,
  };
}

export function wczytaj() {
  let dane = null;
  try {
    dane = JSON.parse(localStorage.getItem(KLUCZ));
  } catch { /* brak dostępu do pamięci — zaczynamy od zera */ }
  const wynik = { ...puste(), ...(dane || {}) };
  wynik.profil = { ...DOMYSLNY_PROFIL, ...wynik.profil };
  zmianyPrzepisow = wynik.przepisy_zmiany ?? {};
  return wynik;
}

export function zapisz(dane) {
  zmianyPrzepisow = dane.przepisy_zmiany ?? {};
  try {
    localStorage.setItem(KLUCZ, JSON.stringify(dane));
    return true;
  } catch {
    return false;
  }
}

// Prośba do iPhone'a, żeby nie czyścił danych planera przy braku miejsca.
export async function poprosOTrwalosc() {
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch { /* nie wszystkie przeglądarki to obsługują */ }
}

// --- Katalog (produkty, przepisy, reguły) ---

let katalog = null;
export async function wczytajKatalog() {
  if (katalog) return katalog;
  const pobierz = (plik) => fetch(`dane/${plik}`).then((r) => r.json());
  const [produkty, przepisy, reguly, smaki] = await Promise.all([pobierz("produkty.json"), pobierz("przepisy.json"), pobierz("reguly-dash.json"),
    pobierz("smaki.json").catch(() => ({ grupy: {}, produkty: {} }))]);
  katalog = { produkty, przepisy, reguly, smaki };
  return katalog;
}

// Twoje wersje przepisów (zmienione składniki) nakładane na katalog — planer używa ich wszędzie:
// lista zakupów, wartości porcji, gotowanie, Kuchnia. Oryginał zostaje w katalogu.
// {idPrzepisu: {skladniki: [{produkt, gramy, miara, zamiast?, dodany?}], zmieniono}}
let zmianyPrzepisow = {};

// Grupy smakowe produktów: {id: ["kwasne", …]} — pierwsza grupa najważniejsza.
export function smaki() {
  return katalog?.smaki ?? { grupy: {}, produkty: {} };
}

// Zamienniki według smaku: najpierw ta sama pierwsza grupa, potem wspólna druga.
export function podobneWSmaku(id, produkty) {
  const s = smaki().produkty;
  const moje = s[id] ?? [];
  if (!moje.length) return [];
  // Produkty bez grup (np. herbata) nie są zamiennikami składników.
  // Ta sama pierwsza grupa najwyżej; wśród nich najpierw te o identycznym smaku (cytryna → ocet przed jogurtem).
  const takieSame = (inne) => inne.length === moje.length && inne.every((g) => moje.includes(g));
  const ocena = (inne) => (inne[0] === moje[0] ? 0 : inne.includes(moje[0]) ? 1 : moje[1] && inne.includes(moje[1]) ? 2 : 9) + (takieSame(inne) ? 0 : 0.5);
  // Przyprawy zamieniamy tylko na przyprawy, a produkty tylko na produkty (papryka ≠ papryka mielona).
  const przyprawa = (pid) => Boolean(produkty[pid]?.przyprawa);
  return Object.entries(s).filter(([pid, g]) => pid !== id && produkty[pid] && przyprawa(pid) === przyprawa(id) && ocena(g) < 9.5)
    .sort((a, b) => ocena(a[1]) - ocena(b[1]) || produkty[a[0]].nazwa.localeCompare(produkty[b[0]].nazwa, "pl"))
    .map(([pid]) => pid);
}

export function przepisy() {
  const wynik = przepisyZKatalogu(katalog.przepisy);
  for (const [id, z] of Object.entries(zmianyPrzepisow)) {
    if (!wynik[id] || !z?.skladniki?.length) continue;
    wynik[id] = { ...wynik[id], skladniki: z.skladniki.map((x) => [x.produkt, x.gramy, x.miara]), twoja_wersja: z.zmieniono ?? true };
  }
  return wynik;
}

export function przepisOryginalny(id) {
  return przepisyZKatalogu(katalog.przepisy)[id];
}

export function wersjaPrzepisu(dane, id) {
  return dane.przepisy_zmiany?.[id] ?? null;
}

// Zapis Twojej wersji. Gdy składniki są takie jak w oryginale, wersja znika (nie ma czego pamiętać).
export function zapiszWersjePrzepisu(dane, id, skladniki, dzien = dzis()) {
  const oryg = przepisOryginalny(id);
  const tak = (a, b) => a.length === b.length && a.every((x, i) => x.produkt === b[i][0] && Math.abs(x.gramy - b[i][1]) < 0.5 && x.miara === b[i][2]);
  dane.przepisy_zmiany ??= {};
  if (!oryg || tak(skladniki, oryg.skladniki)) delete dane.przepisy_zmiany[id];
  else dane.przepisy_zmiany[id] = { skladniki: skladniki.map((x) => ({ ...x, gramy: Math.round(x.gramy * 10) / 10 })), zmieniono: dzien };
  zmianyPrzepisow = dane.przepisy_zmiany;
}

// Kroki zostają z oryginału — przy zamianach krótka uwaga, czego użyć zamiast tego, co w nich napisane.
export function tekstZamian(dane, id, ctx) {
  const z = opisZmian(dane, id);
  if (!z?.zamiany.length) return "";
  const n = (pid) => nazwaProduktu(ctx.produkty[pid]?.nazwa ?? pid).toLowerCase();
  return `W Twojej wersji: ${z.zamiany.map((x) => `${n(x.nowy)} zamiast: ${n(x.stary)}`).join("; ")}.`;
}

export function przywrocOryginal(dane, id) {
  if (dane.przepisy_zmiany) delete dane.przepisy_zmiany[id];
  zmianyPrzepisow = dane.przepisy_zmiany ?? {};
}

// Co różni Twoją wersję od oryginału: zamiany (nowy zamiast starego), dodane, usunięte i zmienione ilości.
export function opisZmian(dane, id) {
  const w = wersjaPrzepisu(dane, id);
  const oryg = przepisOryginalny(id);
  if (!w || !oryg) return null;
  const zamiany = w.skladniki.filter((x) => x.zamiast).map((x) => ({ nowy: x.produkt, stary: x.zamiast }));
  const dodane = w.skladniki.filter((x) => x.dodany).map((x) => x.produkt);
  const obecne = new Set(w.skladniki.flatMap((x) => [x.produkt, x.zamiast].filter(Boolean)));
  const usuniete = oryg.skladniki.map(([p]) => p).filter((p) => !obecne.has(p));
  const ilosci = w.skladniki.filter((x) => !x.zamiast && !x.dodany).filter((x) => {
    const o = oryg.skladniki.find(([p]) => p === x.produkt);
    return o && o[2] !== x.miara;
  }).map((x) => ({ produkt: x.produkt, bylo: oryg.skladniki.find(([p]) => p === x.produkt)[2], jest: x.miara }));
  return { zamiany, dodane, usuniete, ilosci, zmieniono: w.zmieniono };
}

// Produkty z katalogu z Twoimi zmianami (nazwy, własne produkty) — bez liczenia całego kontekstu planu.
export function produkty(dane) {
  return produktyZKatalogu(katalog.produkty, dane.produkty_zmiany, dane.produkty_wlasne);
}

export function kontekst(dane, od) {
  const historia = Object.values(dane.tygodnie)
    .filter((p) => roznica(od, p.od) >= 7 && roznica(od, p.od) <= TYGODNIE_HISTORII * 7)
    .sort((a, b) => (a.od < b.od ? -1 : 1));
  const produkty = produktyZKatalogu(katalog.produkty, dane.produkty_zmiany, dane.produkty_wlasne);
  return new Kontekst(od, dane.profil, przepisy(), produkty, katalog.reguly, historia, dane.zamiany_stale);
}

// --- Tygodnie ---

export function tenTydzien(dzisiaj = dzis()) {
  return poniedzialek(dzisiaj);
}

const daniaGrup = (plan) => plan.grupy.filter((g) => g.rodzaj !== "zamrazarka").map((g) => `${g.id}:${przepisyGrupy(g).join("+")}`).sort().join("|");
const takieSameDania = (a, b) => daniaGrup(a) === daniaGrup(b);

// odNowa: „Ułóż od nowa” — omiń dania obecnego planu i wcześniejszych prób z tego tygodnia (dania z zamrażarki zostają).
export function ulozTydzien(dane, od, poza, polowki = {}, osobyDni = {}, { odNowa = false } = {}) {
  const ctx = kontekst(dane, od);
  const stary = dane.tygodnie[od];
  const unikaj = odNowa && stary ? [...(stary.odrzucone ?? []), ...stary.grupy.filter((g) => g.rodzaj !== "zamrazarka").flatMap((g) => przepisyGrupy(g))] : [];
  const opcje = { poza, polowki, osobyDni, zamrazarka: wZamrazarce(dane, ctx) };
  let plan = unikaj.length ? generujOdNowa(od, "sam", ctx, opcje, unikaj) : generujTydzien(od, "sam", ctx, opcje);
  // Po wielu próbach lista odrzuconych obejmuje prawie wszystko i plan przestaje się zmieniać — zaczynamy ją od nowa
  // (omijamy tylko dania z obecnego planu).
  if (unikaj.length && stary.odrzucone?.length && takieSameDania(plan, stary)) {
    plan = generujOdNowa(od, "sam", kontekst(dane, od), opcje, stary.grupy.filter((g) => g.rodzaj !== "zamrazarka").flatMap((g) => przepisyGrupy(g)));
  }
  plan.zamiany_produktow = {};
  dane.tygodnie[od] = plan;
  delete dane.kupione[od];
  return plan;
}

export function zamienDanie(dane, od, idGrupy, idPrzepisu) {
  const ctx = kontekst(dane, od);
  dane.tygodnie[od] = podmien(dane.tygodnie[od], idGrupy, idPrzepisu, ctx);
}

// Dania dopisane do zakupów spoza planu (np. dla gości): {od: [{id, przepis, porcje}]}.
// Twoje notatki do przepisów: {idPrzepisu: "tekst"}. Pusty tekst usuwa notatkę.
export const MAKS_NOTATKI = 2000;
export function ustawNotatke(dane, id, tekst) {
  const t = String(tekst ?? "").trim().slice(0, MAKS_NOTATKI);
  dane.notatki ??= {};
  if (t) dane.notatki[id] = t;
  else delete dane.notatki[id];
}

export function notatka(dane, id) {
  return dane.notatki?.[id] ?? "";
}

export function dopiszDoZakupow(dane, od, przepis, ile) {
  (dane.dodatkowe[od] ?? (dane.dodatkowe[od] = [])).push({ id: noweId(), przepis, porcje: ile });
}

export function usunDopisane(dane, od, id) {
  dane.dodatkowe[od] = (dane.dodatkowe[od] ?? []).filter((x) => x.id !== id);
}

// Plan tygodnia razem z dopisanymi daniami — do listy zakupów i kosztu.
export function planZDopisanymi(dane, od) {
  const plan = dane.tygodnie[od];
  const dopisane = dane.dodatkowe[od] ?? [];
  if (!plan || !dopisane.length) return plan;
  return {
    ...plan,
    grupy: [...plan.grupy, ...dopisane.map((x) => ({
      id: `dopisane_${x.id}`, posilek: "kolacja", rodzaj: "dopisane", przepis: x.przepis,
      sloty: [[8, "kolacja"]], osoby: x.porcje, dwoje: [], usuniete: [],
    }))],
  };
}

// Ile porcji dania gotujesz w tym tygodniu na raz: partia z poniedziałkowego gotowania, a gdy dania tam nie ma —
// dopisane spoza planu (np. dla gości); null, gdy nie ma go w planie.
export function porcjeDoGotowania(dane, od, id) {
  const grupy = (planZDopisanymi(dane, od)?.grupy ?? []).filter((g) => g.przepis === id || (g.dodatkowe ?? []).includes(id));
  const ile = (rodzaj) => grupy.filter((g) => g.rodzaj === rodzaj).reduce((s, g) => s + porcje(g), 0);
  return ile("partia") || ile("dopisane") || null;
}

// Porcje w zamrażarce, które planer może wziąć do planu (tylko dania z poniedziałkowego gotowania).
function wZamrazarce(dane, ctx) {
  const wynik = {};
  for (const x of dane.lodowka) {
    if (x.miejsce === "zamrazarka" && x.porcje > 0 && ctx.przepisy[x.przepis]?.na_zapas) {
      wynik[x.przepis] = Math.min(20, (wynik[x.przepis] ?? 0) + x.porcje);
    }
  }
  return wynik;
}

// --- Lodówka ---

let licznikId = 0;
const noweId = () => `p${Date.now().toString(36)}${(licznikId++).toString(36)}`;

// Po poniedziałkowym gotowaniu: porcje dań z planu idą do lodówki (z terminem) i do zamrażarki.
export function wlozDoLodowki(dane, od, dzien = dzis()) {
  const plan = dane.tygodnie[od];
  const ctx = kontekst(dane, od);
  for (const g of plan.grupy) {
    if (g.rodzaj !== "partia" || !g.przepis || !slotyJedzone(g).length) continue;
    const p = ctx.przepisy[g.przepis];
    const wszystkie = porcje(g);
    const doZamrazarki = porcje(g, slotyJedzone(g).filter((s) => zZamrazarki(g, s[0], ctx)));
    const wspolne = { przepis: g.przepis, nazwa: p.nazwa, ugotowano: dzien, trwalosc_dni: p.trwalosc_dni, mrozi: Boolean(p.mrozi_sie), tydzien: od };
    if (wszystkie - doZamrazarki > 0) {
      dane.lodowka.push({ ...wspolne, id: noweId(), miejsce: "lodowka", porcje: wszystkie - doZamrazarki, start: wszystkie - doZamrazarki, dobre_do: dodaj(dzien, p.trwalosc_dni) });
    }
    if (doZamrazarki > 0) {
      dane.lodowka.push({ ...wspolne, id: noweId(), miejsce: "zamrazarka", porcje: doZamrazarki, start: doZamrazarki, dobre_do: null });
    }
  }
  plan.ugotowano = dzien;
}

export function zjedz(dane, id, dzien = dzis()) {
  const x = dane.lodowka.find((y) => y.id === id);
  if (x && x.porcje > 0) {
    x.porcje -= 1;
    x.zmieniono = dzien;
  }
}

export function cofnijZjedzenie(dane, id) {
  const x = dane.lodowka.find((y) => y.id === id);
  if (x && x.porcje < x.start) x.porcje += 1;
}

// Wyrzucone (zepsute albo zjedzone poza planem): wszystkie porcje znikają z lodówki lub zamrażarki.
// Do końca dnia można cofnąć (porzadkuj zostawia pozycję z dzisiejszą zmianą).
export function wyrzuc(dane, id, dzien = dzis()) {
  const x = dane.lodowka.find((y) => y.id === id);
  if (!x || x.porcje < 1) return;
  x.wyrzucone = x.porcje;
  x.porcje = 0;
  x.zmieniono = dzien;
}

export function cofnijWyrzucenie(dane, id) {
  const x = dane.lodowka.find((y) => y.id === id);
  if (!x?.wyrzucone) return;
  x.porcje += x.wyrzucone;
  delete x.wyrzucone;
}

// Rozmrożona porcja: do lodówki, dobra przez 2 dni.
export function przelozDoLodowki(dane, id, dzien = dzis()) {
  const x = dane.lodowka.find((y) => y.id === id);
  if (!x || x.porcje < 1) return null;
  x.porcje -= 1;
  x.start = Math.max(x.porcje, x.start - 1);
  const nowa = { ...x, id: noweId(), miejsce: "lodowka", porcje: 1, start: 1, dobre_do: dodaj(dzien, 2), trwalosc_dni: 2, ugotowano: dzien, z_zamrazarki: true, z: x.id, zmieniono: dzien };
  delete nowa.wyrzucone;
  dane.lodowka.push(nowa);
  return nowa.id;
}

export function cofnijPrzelozenie(dane, id) {
  const x = dane.lodowka.find((y) => y.id === id);
  const zrodlo = x && dane.lodowka.find((y) => y.id === x.z);
  if (!x || !zrodlo || x.porcje < 1) return;
  zrodlo.porcje += 1;
  zrodlo.start += 1;
  dane.lodowka = dane.lodowka.filter((y) => y.id !== id);
}

// Porcje, które nie zostaną zjedzone przed terminem (np. przed wyjazdem), można zamrozić — wszystkie albo `ile`.
export function zamroz(dane, id, ile = null) {
  const x = dane.lodowka.find((y) => y.id === id);
  if (!x || !x.mrozi || x.porcje < 1) return;
  const n = Math.min(x.porcje, ile ?? x.porcje);
  const nowa = { ...x, id: noweId(), miejsce: "zamrazarka", porcje: n, start: n, dobre_do: null };
  delete nowa.wyrzucone;
  dane.lodowka.push(nowa);
  x.porcje -= n;
  x.start = Math.max(x.porcje, x.start - n);
  if (x.porcje === 0) dane.lodowka = dane.lodowka.filter((y) => y.id !== id);
}

// Zjedzone do końca pozycje znikają następnego dnia (do tego czasu można cofnąć).
export function porzadkuj(dane, dzien = dzis()) {
  dane.lodowka = dane.lodowka.filter((x) => x.porcje > 0 || (x.start > 0 && x.zmieniono === dzien));
}

export function lodowka(dane) {
  return dane.lodowka.filter((x) => x.miejsce === "lodowka" && (x.porcje > 0 || x.start > 0)).sort((a, b) => (a.dobre_do < b.dobre_do ? -1 : 1));
}

export function zamrazarka(dane) {
  return dane.lodowka.filter((x) => x.miejsce === "zamrazarka" && x.porcje > 0);
}

// --- Kopia zapasowa ---

export function eksport(dane) {
  return JSON.stringify({ ...dane, eksport: new Date().toISOString(), aplikacja: "planer-dash-telefon" }, null, 1);
}

// Plik z telefonu albo kopia z wersji na Maca (planer-dash-kopia-*.json).
export function importuj(tekst) {
  const z = JSON.parse(tekst);
  if (!z || typeof z !== "object" || !z.profil) throw new Error("To nie wygląda na kopię danych planera.");
  const dane = puste();
  if (z.aplikacja === "planer-dash-telefon") return { ...dane, ...z, profil: { ...DOMYSLNY_PROFIL, ...z.profil } };
  // Kopia z Maca: profil, zamiany, zapasy i ostatnie tygodnie (do rotacji dań). Dziennika nie przenosimy.
  dane.profil = { ...DOMYSLNY_PROFIL, ...z.profil }; // miasta (dom, wyjazd) ustawiasz w Profilu
  dane.profil_ustawiony = true;
  dane.zamiany_stale = z.zamiany_stale ?? {};
  dane.produkty_zmiany = z.produkty_zmiany ?? {};
  dane.produkty_wlasne = z.produkty_wlasne ?? {};
  dane.zapasy = z.zapasy ?? {};
  dane.tygodnie = z.tygodnie ?? {};
  for (const [przepis, ile] of Object.entries(z.zamrazarka ?? {})) {
    if (ile > 0) dane.lodowka.push({ id: noweId(), przepis, nazwa: przepis, miejsce: "zamrazarka", porcje: ile, start: ile, dobre_do: null, mrozi: true });
  }
  return dane;
}
