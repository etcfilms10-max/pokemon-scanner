// Tipo de cambio gratis (sin clave). Se guarda en el teléfono 12 horas.
// Principal: open.er-api.com. Respaldo: currency-api en jsDelivr.

const CACHE_KEY = 'pkm-tipo-cambio';
const MAX_AGE_MS = 12 * 60 * 60 * 1000;

let rates = null; // { MXN: pesos por 1 USD, EUR: euros por 1 USD, date }

function fromCache(allowOld = false) {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY));
    if (c?.MXN && c?.EUR && (allowOld || Date.now() - c.savedAt < MAX_AGE_MS)) return c;
  } catch {}
  return null;
}

async function fetchRates() {
  try {
    const r = await fetch('https://open.er-api.com/v6/latest/USD');
    const d = await r.json();
    if (d.result === 'success' && d.rates?.MXN && d.rates?.EUR) {
      return { MXN: d.rates.MXN, EUR: d.rates.EUR, date: d.time_last_update_utc };
    }
  } catch {}
  const r = await fetch('https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.min.json');
  const d = await r.json();
  return { MXN: d.usd.mxn, EUR: d.usd.eur, date: d.date };
}

/** Carga el tipo de cambio (del caché si es reciente). Nunca lanza error. */
export async function loadRates() {
  if (rates) return rates;
  rates = fromCache();
  if (rates) return rates;
  try {
    rates = { ...(await fetchRates()), savedAt: Date.now() };
    localStorage.setItem(CACHE_KEY, JSON.stringify(rates));
  } catch {
    rates = fromCache(true); // sin internet: usamos el último que tengamos, aunque sea viejo
  }
  return rates;
}

/** Convierte una cantidad a dólares. Devuelve null si no se puede. */
export function toUSD(amount, currency) {
  if (typeof amount !== 'number') return null;
  if (currency === 'USD') return amount;
  if (currency === 'EUR' && rates?.EUR) return amount / rates.EUR;
  return null;
}

/** Convierte una cantidad a pesos mexicanos. Devuelve null si no se puede. */
export function toMXN(amount, currency) {
  const usd = toUSD(amount, currency);
  return usd !== null && rates?.MXN ? usd * rates.MXN : null;
}

export function currentRate() {
  return rates?.MXN || null;
}
