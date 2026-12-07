import { parseCollectionNumbers, buildVariants, headlinePrice } from './match.js?v=7';
import { identify, searchByName, getCard, getSets, imageUrl, ApiError } from './api.js?v=7';
import { readCard, warmUp, release } from './ocr.js?v=7';
import { loadRates, toUSD, toMXN, currentRate } from './fx.js?v=7';

const $ = (sel) => document.querySelector(sel);
const CARD_RATIO = 63 / 88; // ancho / alto de una carta
const STORAGE_KEY = 'pkm-coleccion';
const APP_VERSION = '7 · 6 dic 2026';

const state = {
  stream: null,
  frame: null, // rectángulo del marco en pixeles del video
  current: null, // carta abierta en detalle
  variants: [],
  variantIndex: 0,
  lastNumber: null,
  log: [], // pasos del último escaneo, para el diagnóstico en pantalla
  logStart: 0,
  scans: 0,
  lastVideoTime: null, // tiempo del video en la última foto, para detectar video congelado
};

/** Anota un paso del escaneo con el tiempo transcurrido. */
function log(msg) {
  const t = state.logStart ? ((performance.now() - state.logStart) / 1000).toFixed(1) : '0.0';
  state.log.push(`${t}s ${msg}`);
  console.log('[escaneo]', msg);
}

function resetLog(origin) {
  state.scans++;
  state.log = [];
  state.logStart = performance.now();
  log(`escaneo #${state.scans} (${origin}) · versión ${APP_VERSION}`);
}

// ---------- utilidades de interfaz ----------

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== null && v !== undefined) node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

function money(amount, currency) {
  if (typeof amount !== 'number' || !(amount > 0)) return '—';
  return new Intl.NumberFormat('es-MX', { style: 'currency', currency, currencyDisplay: 'code' }).format(amount);
}

/** Cantidad en su moneda y, abajo, el equivalente en pesos mexicanos. */
function dual(amount, currency) {
  const mxn = toMXN(amount, currency);
  return el('span', { class: 'dual' },
    money(amount, currency),
    mxn && amount > 0 ? el('small', {}, `≈ ${money(mxn, 'MXN')}`) : null
  );
}

function setStatus(text) {
  if (text) {
    $('#status-text').textContent = text;
    $('#status').hidden = false;
  } else {
    $('#status').hidden = true;
  }
}

let toastTimer;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2200);
}

function show(view) {
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
  const tabFor = { scan: 'scan', search: 'search', collection: 'collection' }[view];
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === tabFor));
  // La cámara se abre una sola vez y se queda encendida entre escaneos:
  // en iPhone, cerrarla y volver a pedirla a veces falla o da imagen negra.
  clearTimeout(state.idleTimer);
  if (view === 'scan') ensureCamera();
  else state.idleTimer = setTimeout(stopCamera, 3 * 60 * 1000); // ahorro de batería si no se usa
  if (view === 'collection') loadRates().then(renderCollection);
  window.scrollTo({ top: 0 });
}

// ---------- cámara ----------

// Navegadores dentro de otras apps (Instagram, Facebook, Gmail, Google, TikTok…) suelen bloquear la cámara
const IN_APP_BROWSER = /FBAN|FBAV|FB_IAB|Instagram|Line\/|GSA\/|Twitter|TikTok|musical_ly|Snapchat|LinkedInApp|Messenger|WhatsApp|Gmail/i;
const IS_IOS = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** Explica en español por qué no abrió la cámara y qué hacer. */
function cameraProblem(reason, code = '') {
  const help = {
    'in-app': 'Parece que abriste el link dentro de otra app (Instagram, Facebook, Gmail, Google…), y esas apps no dejan usar la cámara. ' +
      'Toca el menú (··· o el ícono de compartir) y elige “Abrir en Safari” o “Abrir en el navegador”.',
    insecure: 'La página tiene que abrirse con https:// para poder usar la cámara.',
    unsupported: 'Este navegador no permite usar la cámara en páginas web. Ábrela en Safari (iPhone) o Chrome (Android).',
    denied: IS_IOS
      ? 'El permiso de cámara está bloqueado. En Safari toca “aA” (o el ícono a la izquierda de la dirección) → Ajustes del sitio web → Cámara → Permitir. ' +
        'También revisa Ajustes del iPhone → Safari → Cámara → Preguntar o Permitir. Luego toca “Activar cámara”.'
      : 'El permiso de cámara está bloqueado. Toca el candado junto a la dirección → Permisos → Cámara → Permitir, y luego “Activar cámara”.',
    busy: 'Otra app está usando la cámara (videollamada, otra pestaña…). Ciérrala y toca “Activar cámara”.',
    notfound: 'No encontré ninguna cámara en este dispositivo.',
    other: 'Algo falló al abrir la cámara. Toca “Activar cámara” para intentar de nuevo.',
  }[reason];
  $('#camera-help').textContent = help;
  $('#camera-code').textContent = code ? `Código: ${code}` : '';
  $('#camera-off').hidden = false;
  $('#btn-capture').disabled = true;
}

async function openStream() {
  // Primero pedimos buena resolución; si el teléfono no la acepta, algo más sencillo
  const attempts = [
    { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    { facingMode: 'environment' },
    true,
  ];
  let lastError;
  for (const video of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: false, video });
    } catch (err) {
      lastError = err;
      // Si el usuario negó el permiso, no tiene caso seguir intentando
      if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') break;
    }
  }
  throw lastError;
}

async function startCamera() {
  if (state.stream || state.cameraStarting) return;
  if (!window.isSecureContext) return cameraProblem('insecure');
  if (!navigator.mediaDevices?.getUserMedia) {
    return cameraProblem(IN_APP_BROWSER.test(navigator.userAgent) ? 'in-app' : 'unsupported', 'sin mediaDevices');
  }
  state.cameraStarting = true;
  try {
    const stream = await openStream();
    if (!$('#view-scan').classList.contains('active')) {
      // El usuario se cambió de pestaña mientras esperábamos el permiso
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    state.stream = stream;
    const video = freshVideo();
    video.srcObject = stream;
    // Si iOS corta la cámara (llamada, otra app…), la reabrimos al volver a Escanear
    stream.getVideoTracks()[0]?.addEventListener('ended', () => {
      if (state.stream === stream) state.stream = null;
    });
    video.play().catch(() => {});
    $('#camera-off').hidden = true;
    $('#btn-capture').disabled = state.busy;
    if (video.videoWidth) layoutCamera();
    else video.addEventListener('loadedmetadata', layoutCamera, { once: true });
  } catch (err) {
    console.warn('Cámara no disponible:', err);
    const name = err?.name || 'Error';
    const reason =
      name === 'NotAllowedError' || name === 'SecurityError'
        ? IN_APP_BROWSER.test(navigator.userAgent) ? 'in-app' : 'denied'
        : name === 'NotReadableError' || name === 'AbortError' ? 'busy'
        : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'notfound'
        : 'other';
    cameraProblem(reason, `${name}${err?.message ? ' – ' + err.message : ''}`);
  } finally {
    state.cameraStarting = false;
  }
}

function stopCamera() {
  if (!state.stream) return;
  state.stream.getTracks().forEach((t) => t.stop());
  state.stream = null;
  freshVideo();
  $('#btn-capture').disabled = true;
}

/** Cambia el <video> por uno nuevo: Safari a veces se queda con el anterior trabado. */
function freshVideo() {
  const old = $('#video');
  const video = document.createElement('video');
  video.id = 'video';
  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.setAttribute('playsinline', '');
  video.setAttribute('muted', '');
  old.replaceWith(video);
  return video;
}

function cameraLive() {
  const track = state.stream?.getVideoTracks()[0];
  return Boolean(track && track.readyState === 'live');
}

/** Si la cámara sigue viva solo la reanuda; si no, la vuelve a abrir. */
function ensureCamera() {
  if (cameraLive()) {
    const video = $('#video');
    if (video.paused) video.play().catch(() => {});
    $('#camera-off').hidden = true;
    $('#btn-capture').disabled = state.busy;
    return;
  }
  if (state.stream) stopCamera();
  startCamera();
}

async function restartCamera() {
  stopCamera();
  await startCamera();
}

/** Brillo promedio de una imagen (0 a 255), para detectar cuadros negros. */
function brightness(canvas) {
  const small = document.createElement('canvas');
  small.width = 32;
  small.height = 32;
  const ctx = small.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0, 32, 32);
  const d = ctx.getImageData(0, 0, 32, 32).data;
  release(small);
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += (d[i] + d[i + 1] + d[i + 2]) / 3;
  return sum / (d.length / 4);
}

/** Ajusta la caja de la cámara a la proporción real del video y dibuja el marco de la carta. */
function layoutCamera() {
  const video = $('#video');
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return;

  const box = $('#camera');
  const maxW = box.parentElement.clientWidth;
  const maxH = window.innerHeight * 0.6;
  const scale = Math.min(maxW / vw, maxH / vh);
  box.style.width = `${vw * scale}px`;
  box.style.height = `${vh * scale}px`;

  // Marco de la carta: 85% del alto del video, o 90% del ancho si no cabe
  let fh = vh * 0.85;
  let fw = fh * CARD_RATIO;
  if (fw > vw * 0.9) {
    fw = vw * 0.9;
    fh = fw / CARD_RATIO;
  }
  const fx = (vw - fw) / 2;
  const fy = (vh - fh) / 2;
  state.frame = { x: fx, y: fy, w: fw, h: fh };

  const frame = $('#frame');
  frame.style.left = `${(fx / vw) * 100}%`;
  frame.style.top = `${(fy / vh) * 100}%`;
  frame.style.width = `${(fw / vw) * 100}%`;
  frame.style.height = `${(fh / vh) * 100}%`;
}

function captureFrame() {
  const video = $('#video');
  const f = state.frame;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(f.w);
  canvas.height = Math.round(f.h);
  canvas.getContext('2d').drawImage(video, f.x, f.y, f.w, f.h, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function loadFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const max = 2400;
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('No se pudo abrir la imagen'));
    };
    img.src = url;
  });
}

// ---------- flujo de escaneo ----------

async function processImage(canvas) {
  if (state.busy) return; // evita dos escaneos a la vez por doble toque
  state.busy = true;
  $('#btn-capture').disabled = true;
  try {
    setStatus('Preparando el lector…');
    log(`foto ${canvas.width}x${canvas.height}`);
    state.debug = { image: thumbnail(canvas), text: '' };
    const { numberText, fullText } = await readCard(canvas, setStatus, log);
    release(canvas);
    state.debug.text = `${numberText}\n---\n${fullText}`.trim();
    const numbers = parseCollectionNumbers(`${numberText}\n${fullText}`);
    log(`números encontrados: ${numbers.map((n) => `${n.num}/${n.total}`).join(', ') || 'ninguno'}`);

    state.lastNumber = numbers[0] || null;
    if (!numbers.length) {
      setStatus(null);
      showResults([], 'No pude leer el número de la carta (abajo, ej. 025/165). Intenta con más luz y sin reflejos, o búscala a mano.', { debug: true });
      return;
    }
    state.lastRead = { numbers, fullText };
    await lookUp(numbers, fullText);
  } catch (err) {
    console.error(err);
    log(`ERROR: ${err.message}`);
    setStatus(null);
    showResults([], `Algo falló al leer la carta (${err.message}). Intenta de nuevo.`, { debug: true });
  } finally {
    state.busy = false;
    $('#btn-capture').disabled = !state.stream;
  }
}

/** Busca la carta en TCGdex con lo que leyó el OCR. Se puede repetir sin volver a tomar la foto. */
async function lookUp(numbers, fullText) {
  const n = numbers[0];
  try {
    setStatus('Buscando la carta…');
    const matches = await identify(numbers, fullText);
    setStatus(null);
    log(`TCGdex: ${matches.length} carta(s): ${matches.slice(0, 3).map((m) => m.card.name).join(', ')}`);

    const cards = matches.map((m) => m.card);
    // Preparamos la lista por si la carta que abrimos no es la correcta
    showResults(cards, cards.length
      ? `Leí el número ${n.num}/${n.total}. Toca la que se parezca a tu carta.`
      : `Leí ${n.num}/${n.total}, pero no encontré esa carta. Puede que haya leído mal algún dígito; intenta de nuevo o búscala a mano.`,
      { debug: !cards.length });

    const [best, second] = matches;
    const clearWinner = best && (matches.length === 1 || (best.name >= 0.75 && (!second || second.name < 0.5)));
    if (clearWinner) openDetail(best.card, matches.length > 1);
  } catch (err) {
    console.error(err);
    log(`ERROR al buscar: ${err.message}`);
    setStatus(null);
    if (err instanceof ApiError) {
      showResults([], `Leí el número ${n.num}/${n.total}, pero la base de cartas (TCGdex) no respondió; a veces se satura unos segundos. Toca “Intentar de nuevo”.`,
        { emptyTitle: 'Sin respuesta de la base de cartas', retry: true, debug: true });
    } else {
      showResults([], `Algo falló al buscar la carta (${err.message}).`, { retry: true, debug: true });
    }
  }
}

/** Copia chica de la foto para mostrarla en pantalla. */
function thumbnail(canvas) {
  const w = 360;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = Math.round((canvas.height / canvas.width) * w);
  c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.8);
}

function showResults(cards, subtitle, { title = '¿Cuál es tu carta?', emptyTitle = 'No encontré la carta', retry = false, debug = false } = {}) {
  $('#results-title').textContent = cards.length ? title : emptyTitle;
  const showDebug = debug && state.debug;
  $('#scan-debug').hidden = !showDebug;
  if (showDebug) {
    $('#debug-img').src = state.debug.image;
    $('#debug-text').textContent = state.debug.text.slice(0, 800) || '(nada)';
    $('#debug-log').textContent = state.log.join('\n');
  }
  $('#results-sub').textContent = subtitle;
  $('#btn-retry-lookup').hidden = !retry;
  const grid = $('#results-grid');
  grid.replaceChildren(
    ...cards.map((c) =>
      el('button', { class: 'card-option', onclick: () => openDetail(c, cards.length > 1) },
        el('img', { src: imageUrl(c), alt: c.name, loading: 'lazy' }),
        el('div', { class: 'name' }, c.name),
        el('div', { class: 'meta' }, c.set ? `${c.set.name} · ${c.localId}/${c.set.cardCount?.official ?? '?'}` : `#${c.localId}`)
      )
    )
  );
  show('results');
}

// ---------- detalle y precios ----------

async function openDetail(cardOrSummary, hasAlternatives = false) {
  $('#btn-other-options').hidden = !hasAlternatives;
  try {
    let card = cardOrSummary;
    if (!card.pricing) {
      // Los resultados de búsqueda vienen resumidos: pedimos la ficha completa con precios
      setStatus('Buscando precio…');
      card = await getCard(card.id);
    }
    await loadRates();
    setStatus(null);
    if (!card) throw new Error('No encontré los datos de esa carta');

    state.current = card;
    state.variants = buildVariants(card.pricing);
    state.variantIndex = 0;

    $('#detail-img').src = imageUrl(card, 'high') || '';
    $('#detail-img').alt = card.name;
    $('#detail-name').textContent = card.name;
    const total = card.set?.cardCount?.official;
    $('#detail-meta').textContent = [
      card.set?.name,
      `#${card.localId}${total ? '/' + total : ''}`,
      card.rarity,
    ].filter(Boolean).join(' · ');

    renderPrices();
    show('detail');
  } catch (err) {
    console.error(err);
    log(`ERROR al abrir la carta: ${err.message}`);
    setStatus(null);
    toast(err.message);
  }
}

function renderPrices() {
  const card = state.current;
  const variants = state.variants;
  const v = variants[state.variantIndex];

  $('#variant-chips').replaceChildren(
    ...(variants.length > 1
      ? variants.map((variant, i) =>
          el('button', {
            class: `chip${i === state.variantIndex ? ' active' : ''}`,
            onclick: () => { state.variantIndex = i; renderPrices(); },
          }, variant.label))
      : [])
  );

  const head = headlinePrice(v);
  // Mostramos siempre dólares y pesos; si el precio viene en euros, lo convertimos
  const usd = head ? toUSD(head.amount, head.currency) : null;
  const mxn = head ? toMXN(head.amount, head.currency) : null;
  $('#price-main').textContent = !head
    ? 'Sin precio'
    : usd !== null
      ? `${head.currency === 'USD' ? '' : '≈ '}${money(usd, 'USD')}`
      : money(head.amount, head.currency);
  $('#price-mxn').textContent = mxn !== null ? `≈ ${money(mxn, 'MXN')}` : '';
  const rate = currentRate();
  $('#price-source').textContent = head
    ? `${v.label} · ${head.source}${head.currency === 'EUR' ? ', convertido de euros' : ''}` +
      (rate ? ` · Tipo de cambio: 1 USD = ${rate.toFixed(2)} MXN` : '')
    : 'No hay precios publicados para esta carta. Puede ser muy nueva, rara o de una edición sin mercado.';

  const rows = [];
  if (v?.usd) {
    const link = v.usd.productId
      ? el('a', { href: `https://www.tcgplayer.com/product/${v.usd.productId}`, target: '_blank', rel: 'noopener' }, 'ver')
      : null;
    rows.push(el('tr', {}, el('th', { colspan: 2 }, 'TCGplayer (EE. UU.) ', link)));
    rows.push(el('tr', {}, el('td', {}, 'Más bajo'), el('td', {}, dual(v.usd.low, 'USD'))));
    rows.push(el('tr', {}, el('td', {}, 'Mercado'), el('td', {}, dual(v.usd.market, 'USD'))));
    rows.push(el('tr', {}, el('td', {}, 'Medio'), el('td', {}, dual(v.usd.mid, 'USD'))));
    rows.push(el('tr', {}, el('td', {}, 'Más alto publicado'), el('td', {}, dual(v.usd.high, 'USD'))));
  }
  if (v?.eur) {
    rows.push(el('tr', {}, el('th', { colspan: 2 }, 'Cardmarket (Europa)')));
    rows.push(el('tr', {}, el('td', {}, 'Más bajo'), el('td', {}, dual(v.eur.low, 'EUR'))));
    rows.push(el('tr', {}, el('td', {}, 'Tendencia'), el('td', {}, dual(v.eur.trend, 'EUR'))));
    rows.push(el('tr', {}, el('td', {}, 'Promedio 30 días'), el('td', {}, dual(v.eur.avg30, 'EUR'))));
  }
  $('#price-table').replaceChildren(...rows);

  const updated = card.pricing?.tcgplayer?.updated || card.pricing?.cardmarket?.updated;
  $('#price-updated').textContent = updated
    ? `Precios actualizados: ${new Date(updated).toLocaleDateString('es-MX', { dateStyle: 'medium' })}`
    : '';
  $('#btn-add').disabled = !head;
}

// ---------- colección (se guarda solo en este teléfono) ----------

function loadCollection() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) || [];
  } catch {
    return [];
  }
}

function saveCollection(items) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  updateCount(items);
}

function updateCount(items = loadCollection()) {
  const badge = $('#collection-count');
  badge.textContent = items.length;
  badge.hidden = !items.length;
}

function addCurrent() {
  const card = state.current;
  const v = state.variants[state.variantIndex];
  const head = headlinePrice(v);
  if (!card || !head) return;
  const items = loadCollection();
  items.push({
    uid: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    id: card.id,
    name: card.name,
    set: card.set?.name || '',
    number: `${card.localId}${card.set?.cardCount?.official ? '/' + card.set.cardCount.official : ''}`,
    variant: v.label,
    image: imageUrl(card),
    amount: head.amount,
    currency: head.currency,
    addedAt: new Date().toISOString(),
  });
  saveCollection(items);
  toast('Agregada a tu colección');
}

function renderCollection() {
  const items = loadCollection();
  $('#collection-empty').hidden = items.length > 0;

  // Total en dólares (lo que venga en euros se convierte) y su equivalente en pesos
  let totalUSD = 0;
  let missing = 0;
  for (const it of items) {
    const usd = toUSD(it.amount, it.currency);
    if (usd === null) missing++;
    else totalUSD += usd;
  }
  $('#collection-total').textContent = items.length ? money(totalUSD, 'USD') : '—';
  const totalMXN = toMXN(totalUSD, 'USD');
  $('#collection-total-mxn').textContent = items.length && totalMXN !== null
    ? `≈ ${money(totalMXN, 'MXN')}${missing ? ` (sin contar ${missing} carta${missing === 1 ? '' : 's'})` : ''}`
    : '';

  $('#collection-list').replaceChildren(
    ...items
      .slice()
      .reverse()
      .map((it) =>
        el('li', {},
          el('img', { src: it.image, alt: '', loading: 'lazy' }),
          el('div', { class: 'info' },
            el('b', {}, it.name),
            el('span', { class: 'muted small' }, `${it.set} · ${it.number} · ${it.variant}`)
          ),
          el('div', { class: 'price' }, dual(it.amount, it.currency)),
          el('button', {
            class: 'link-danger',
            'aria-label': `Quitar ${it.name}`,
            onclick: () => {
              saveCollection(loadCollection().filter((x) => x.uid !== it.uid));
              renderCollection();
            },
          }, '✕')
        )
      )
  );
}

// ---------- búsqueda manual ----------

async function runSearch(event) {
  event.preventDefault();
  const name = $('#search-name').value.trim();
  const numRaw = $('#search-number').value.trim();
  if (!name) return;
  const m = numRaw.match(/(\d+)/);
  const num = m ? parseInt(m[1], 10) : null;
  try {
    setStatus('Buscando…');
    const results = await searchByName(name, num);
    setStatus(null);
    showResults(results, results.length
      ? `${results.length} resultado${results.length === 1 ? '' : 's'}${results.length === 60 ? ' (mostrando los primeros 60)' : ''}. Toca tu carta.`
      : 'Sin resultados. Revisa cómo se escribe el nombre (en inglés o español).', { title: 'Resultados' });
  } catch (err) {
    setStatus(null);
    toast('No se pudo buscar. Revisa tu conexión.');
  }
}

// ---------- arranque ----------

function init() {
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => show(t.dataset.view)));
  document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => show(b.dataset.go)));

  $('#btn-camera-retry').addEventListener('click', startCamera);

  $('#btn-capture').addEventListener('click', async () => {
    if (!state.frame || state.busy) return;
    resetLog('cámara');
    const video = $('#video');
    const track = state.stream?.getVideoTracks()[0];
    log(`cámara: pista ${track?.readyState ?? 'ninguna'}, video ${video.videoWidth}x${video.videoHeight}, ` +
      `listo ${video.readyState}, pausado ${video.paused}, t=${video.currentTime.toFixed(1)}`);
    const frame = cameraLive() && video.readyState >= 2 ? captureFrame() : null;
    const light = frame ? brightness(frame) : 0;
    // Si el video no avanzó desde la foto anterior, está congelado (iPhone lo pausa al ocultarlo)
    const frozen = frame && state.lastVideoTime !== null && video.currentTime === state.lastVideoTime;
    if (frame) log(`brillo ${light.toFixed(0)}${frozen ? ', video congelado' : ''}`);
    if (!frame || light < 8 || frozen) {
      // La cámara se trabó, dio un cuadro negro o se quedó congelada: la reiniciamos
      release(frame);
      state.lastVideoTime = null;
      toast('Reiniciando la cámara…');
      await restartCamera();
      toast('Listo, intenta de nuevo');
      return;
    }
    state.lastVideoTime = video.currentTime;
    processImage(frame);
  });

  $('#file-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      resetLog('foto');
      processImage(await loadFile(file));
    } catch (err) {
      toast(err.message);
    }
  });

  $('#btn-retry-lookup').addEventListener('click', () => {
    if (state.lastRead) lookUp(state.lastRead.numbers, state.lastRead.fullText);
  });

  $('#btn-not-found').addEventListener('click', () => {
    $('#search-number').value = state.lastNumber ? `${state.lastNumber.num}/${state.lastNumber.total}` : '';
    show('search');
    $('#search-name').focus();
  });

  $('#search-form').addEventListener('submit', runSearch);
  $('#btn-add').addEventListener('click', addCurrent);
  window.addEventListener('resize', layoutCamera);
  // Al salir de la app se apaga la cámara; al volver se reabre si estás en Escanear
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopCamera();
    else if ($('#view-scan').classList.contains('active')) ensureCamera();
  });

  // Cualquier error inesperado queda en el diagnóstico y se avisa en pantalla
  window.addEventListener('error', (e) => { log(`ERROR JS: ${e.message}`); toast(`Error: ${e.message}`); });
  window.addEventListener('unhandledrejection', (e) => { log(`ERROR: ${e.reason?.message || e.reason}`); });

  $('#app-version').textContent = APP_VERSION;
  updateCount();
  show('scan');

  // Precargas en segundo plano
  getSets().catch(() => {});
  loadRates();
  if (window.Tesseract) warmUp();
  else window.addEventListener('load', () => window.Tesseract && warmUp());
}

// Para pruebas desde la consola: window.__scanner.processImageUrl('https://…/carta.png')
window.__scanner = {
  async processImageUrl(url) {
    const blob = await (await fetch(url)).blob();
    return processImage(await loadFile(blob));
  },
};

init();
