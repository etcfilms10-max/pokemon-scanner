// Acceso a TCGdex (https://tcgdex.dev): datos de cartas y precios, gratis y sin clave.
import { nameScore } from './match.js';

const BASE = 'https://api.tcgdex.net/v2';

// Sets de Pokémon TCG Pocket (juego digital): no tienen precio, los ignoramos.
let digitalSetIds = null;
let setsCache = null;

async function getJson(url) {
  const res = await fetch(url);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`TCGdex respondió ${res.status}`);
  return res.json();
}

async function loadDigitalSets() {
  if (digitalSetIds) return digitalSetIds;
  try {
    const serie = await getJson(`${BASE}/en/series/tcgp`);
    digitalSetIds = new Set((serie?.sets || []).map((s) => s.id));
  } catch {
    digitalSetIds = new Set();
  }
  return digitalSetIds;
}

function isDigital(cardOrSetId) {
  if (!digitalSetIds) return false;
  const setId = cardOrSetId.includes('-') ? cardOrSetId.slice(0, cardOrSetId.lastIndexOf('-')) : cardOrSetId;
  return digitalSetIds.has(setId);
}

/** Lista de expansiones físicas (en inglés, los IDs son iguales en todos los idiomas). */
export async function getSets() {
  if (setsCache) return setsCache;
  const [sets] = await Promise.all([getJson(`${BASE}/en/sets`), loadDigitalSets()]);
  setsCache = (sets || []).filter((s) => !isDigital(s.id));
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
  const cards = await Promise.all(
    matching.map((s) =>
      getJson(`${BASE}/en/sets/${encodeURIComponent(s.id)}/${localId}`).catch(() => null)
    )
  );
  return cards.filter(Boolean);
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
