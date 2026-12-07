// Funciones puras para interpretar el texto del OCR y ordenar candidatos.
// No dependen del navegador, así que se pueden probar con Node.

/** Quita acentos, pasa a minúsculas y deja solo letras/números/espacios. */
export function normalize(text) {
  return (text || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Busca números de colección tipo "025/165" en el texto del OCR.
 * Devuelve pares { num, total, confidence } sin repetir, los más confiables primero.
 */
export function parseCollectionNumbers(text) {
  const found = new Map();
  const add = (num, total, confidence) => {
    const n = parseInt(num, 10);
    const t = parseInt(total, 10);
    if (!n || !t || t < 10) return;
    if (n > t + 150) return; // las secretas pasan del total, pero no tanto
    const key = `${n}/${t}`;
    const prev = found.get(key);
    if (!prev || prev.confidence < confidence) found.set(key, { num: n, total: t, confidence });
  };

  const src = text || '';

  // Caso normal: "025/165", "58 / 102", a veces el OCR lee la diagonal como | o \
  // Si hay más dígitos pegados antes (ej. "©1995,96,98,99 4/102" leído como "99994/102"),
  // probamos con los últimos 1, 2 y 3 dígitos; el nombre de la carta decide cuál es.
  for (const m of src.matchAll(/(\d+)\s*[\/|\\⁄]\s*(\d{2,3})(?!\d)/g)) {
    const run = m[1];
    if (run.length <= 3) add(run, m[2], 3);
    else for (const len of [3, 2, 1]) add(run.slice(-len), m[2], 2);
  }

  // El OCR a veces se come la diagonal o la lee como 1, 7 o l
  for (const m of src.matchAll(/(?<!\d)(\d{3})[17lI](\d{3})(?!\d)/g)) add(m[1], m[2], 1);
  for (const m of src.matchAll(/(?<!\d)(\d{3})(\d{3})(?!\d)/g)) add(m[1], m[2], 1);

  return [...found.values()].sort((a, b) => b.confidence - a.confidence);
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/**
 * Qué tanto aparece el nombre de una carta dentro del texto leído (0 a 1).
 * Compara cada palabra del nombre contra las palabras del OCR, tolerando errores.
 */
export function nameScore(cardName, ocrText) {
  const nameWords = normalize(cardName).split(' ').filter((w) => w.length >= 2);
  const ocrWords = normalize(ocrText).split(' ').filter(Boolean);
  if (!nameWords.length || !ocrWords.length) return 0;

  let total = 0;
  for (const nw of nameWords) {
    let best = 0;
    for (const ow of ocrWords) {
      if (Math.abs(ow.length - nw.length) > 3) continue;
      const sim = 1 - levenshtein(nw, ow) / Math.max(nw.length, ow.length);
      if (sim > best) best = sim;
      if (best === 1) break;
    }
    total += best;
  }
  return total / nameWords.length;
}

/** Variantes de TCGplayer con nombre en español. */
export const VARIANT_LABELS = {
  normal: 'Normal',
  holofoil: 'Holo',
  'reverse-holofoil': 'Reverse holo',
  '1stEditionHolofoil': '1ª edición holo',
  '1stEditionNormal': '1ª edición',
  '1st-edition-holofoil': '1ª edición holo',
  '1st-edition-normal': '1ª edición',
  unlimitedHolofoil: 'Holo (unlimited)',
  'unlimited-holofoil': 'Holo (unlimited)',
};

export function variantLabel(key) {
  return VARIANT_LABELS[key] || key;
}

/**
 * Arma la lista de variantes con sus precios a partir del campo `pricing` de TCGdex.
 * Cada variante: { key, label, usd: {low, mid, market, high, productId} | null, eur: {...} | null }
 */
export function buildVariants(pricing) {
  const tcg = pricing?.tcgplayer || null;
  const cm = pricing?.cardmarket || null;
  const variants = [];

  const cmFor = (isReverse) => {
    if (!cm) return null;
    const s = isReverse ? '-holo' : '';
    const v = {
      low: cm[`low${s}`],
      trend: cm[`trend${s}`],
      avg: cm[`avg${s}`],
      avg30: cm[`avg30${s}`],
    };
    return Object.values(v).some((x) => typeof x === 'number' && x > 0) ? v : null;
  };

  if (tcg) {
    for (const [key, p] of Object.entries(tcg)) {
      if (!p || typeof p !== 'object') continue; // salta "unit", "updated"
      variants.push({
        key,
        label: variantLabel(key),
        usd: {
          low: p.lowPrice,
          mid: p.midPrice,
          market: p.marketPrice,
          high: p.highPrice,
          productId: p.productId,
        },
        eur: cmFor(key.includes('reverse')),
      });
    }
  }

  if (!variants.length && cm) {
    const normal = cmFor(false);
    const holo = cmFor(true);
    if (normal) variants.push({ key: 'normal', label: 'Normal', usd: null, eur: normal });
    if (holo) variants.push({ key: 'reverse-holofoil', label: 'Reverse / holo', usd: null, eur: holo });
  }

  const order = ['normal', 'holofoil', 'reverse-holofoil'];
  variants.sort((a, b) => {
    const ia = order.indexOf(a.key);
    const ib = order.indexOf(b.key);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  return variants;
}

/** El precio que mostramos como "valor estimado" para una variante. */
export function headlinePrice(variant) {
  if (!variant) return null;
  const u = variant.usd;
  const usd = u?.market || u?.mid || u?.low || null;
  if (usd) return { amount: usd, currency: 'USD', source: 'TCGplayer (precio de mercado)' };
  const e = variant.eur;
  const eur = e?.trend || e?.avg30 || e?.avg || null;
  if (eur) return { amount: eur, currency: 'EUR', source: 'Cardmarket (tendencia)' };
  return null;
}
