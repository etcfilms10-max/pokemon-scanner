// Acceso a TCGdex (https://tcgdex.dev): datos de cartas y precios, gratis y sin clave.
import { nameScore } from './match.js?v=7';

const BASE = 'https://api.tcgdex.net/v2';

// Sets de Pokémon TCG Pocket (juego digital): no tienen precio, los ignoramos.
let digitalSetIds = null;
let setsCache = null;
const SETS_KEY = 'pkm-expansiones';
const SETS_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Error de conexión con TCGdex (distinto de "esa carta no existe"). */
export class ApiError extends Error {}

const memo = new Map(); // respuestas ya pedidas en esta sesión
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Pide un JSON a TCGdex. Devuelve null si no existe (404).
 * TCGdex se satura a ratos y responde 503 por unos segundos (el navegador lo reporta
 * como error de conexión), así que reintentamos con pausas cada vez más largas.
 */
async function getJson(url) {
  if (memo.has(url)) return memo.get(url);
  const delays = [600, 1200, 2500, 4000];
  let lastProblem = '';
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      // Si TCGdex no contesta en 12 s, cortamos y reintentamos (si no, se queda esperando para siempre)
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12000);
      let res;
      try {
        res = await fetch(url, { signal: ctrl.signal });
      } finally {
        clearTimeout(timer);
      }
      if (res.status === 404) {
        memo.set(url, null);
        return null;
      }
      if (res.ok) {
        const data = await res.json();
        memo.set(url, data);
        return data;
      }
      lastProblem = `HTTP ${res.status}`;
      if (res.status !== 429 && res.status < 500) break; // error que no se arregla reintentando
    } catch (err) {
      lastProblem = err?.message || 'sin conexión';
    }
    if (attempt < delays.length) await wait(delays[attempt]);
  }
  throw new ApiError(`No pude conectar con la base de cartas (${lastProblem})`);
}

// Los IDs de TCG Pocket tienen forma A1, A2a, B1, P-A… (respaldo si no se pudo bajar la lista)
const DIGITAL_ID = /^(?:[AB]\d+[a-z]?|P-[AB])$/;

async function loadDigitalSets() {
  if (digitalSetIds) return digitalSetIds;
  try {
    const serie = await getJson(`${BASE}/en/series/tcgp`);
    digitalSetIds = new Set((serie?.sets || []).map((s) => s.id));
    return digitalSetIds;
  } catch {
    return new Set(); // se vuelve a intentar la próxima vez
  }
}

function isDigital(cardOrSetId) {
  const setId = cardOrSetId.includes('-') && !cardOrSetId.startsWith('P-')
    ? cardOrSetId.slice(0, cardOrSetId.lastIndexOf('-'))
    : cardOrSetId.replace(/^(P-[AB])-.*$/, '$1');
  return DIGITAL_ID.test(setId) || Boolean(digitalSetIds?.has(setId));
}

/** Lista de expansiones físicas (en inglés, los IDs son iguales en todos los idiomas). */
export async function getSets() {
  if (setsCache) return setsCache;
  try {
    const saved = JSON.parse(localStorage.getItem(SETS_KEY));
    if (saved?.sets?.length && Date.now() - saved.savedAt < SETS_MAX_AGE_MS) {
      setsCache = saved.sets;
      return setsCache;
    }
  } catch {}
  const [sets] = await Promise.all([getJson(`${BASE}/en/sets`), loadDigitalSets()]);
  setsCache = (sets || [])
    .filter((s) => !isDigital(s.id))
    .map((s) => ({ id: s.id, name: s.name, cardCount: s.cardCount }));
  try {
    localStorage.setItem(SETS_KEY, JSON.stringify({ sets: setsCache, savedAt: Date.now() }));
  } catch {}
  return setsCache;
}

export function imageUrl(card, quality = 'low') {
  return card?.image ? `${card.image}/${quality}.webp` : null;
}

/** Ficha completa de una carta, con precios. */
export async function getCard(id) {
  return getJson(`${BASE}/en/cards/${encodeURIComponent(id)}`);
}

/**
 * Busca cartas por número de colección ("25/165") en todas las expansiones con ese total.
 * Devuelve fichas completas.
 */
export async function findByNumber(num, total) {
  const sets = await getSets();
  const matching = sets.filter((s) => s.cardCount?.official === total);
  const localId = String(num); // TCGdex acepta "25" aunque la carta sea "025"
  const results = await Promise.allSettled(
    matching.map((s) => getJson(`${BASE}/en/sets/${encodeURIComponent(s.id)}/${localId}`))
  );
  const cards = results.filter((r) => r.status === 'fulfilled' && r.value).map((r) => r.value);
  const failed = results.find((r) => r.status === 'rejected');
  // Si no encontramos nada y alguna consulta falló, es problema de conexión, no que no exista
  if (!cards.length && failed) throw failed.reason;
  return cards;
}

/**
 * Busca por nombre (inglés y, si no hay resultados, español).
 * Si se da número, filtra por él. Devuelve resúmenes (id, name, image, localId).
 */
export async function searchByName(name, num = null) {
  await loadDigitalSets();
  const q = encodeURIComponent(name.trim());
  let list = (await getJson(`${BASE}/en/cards?name=${q}`)) || [];
  if (!list.length) list = (await getJson(`${BASE}/es/cards?name=${q}`)) || [];
  list = list.filter((c) => !isDigital(c.id) && c.image);
  if (num) list = list.filter((c) => parseInt(c.localId, 10) === num);
  // Primero los nombres más parecidos a lo que se escribió
  list.sort((a, b) => nameScore(b.name, name) - nameScore(a.name, name));
  return list.slice(0, 60);
}

/**
 * A partir de lo que leyó el OCR, arma la lista de cartas candidatas, mejor primero.
 * numbers: [{num,total,confidence}], text: todo el texto leído.
 */
export async function identify(numbers, text) {
  const seen = new Map();
  for (const n of numbers.slice(0, 4)) {
    const cards = await findByNumber(n.num, n.total);
    for (const c of cards) {
      if (seen.has(c.id)) continue;
      const name = nameScore(c.name, text); // 0 a 1: qué tanto coincide el nombre con lo leído
      seen.set(c.id, { card: c, name, score: n.confidence + 2 * name });
    }
    if (seen.size && n.confidence >= 3) break; // con un número claro es suficiente
  }
  // [{ card, name, score }], la más probable primero
  return [...seen.values()].sort((a, b) => b.score - a.score);
}
