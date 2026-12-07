// Lectura de texto (OCR) en el propio teléfono con Tesseract.js. Gratis, no sale nada a ningún servidor.
// Tesseract se carga desde CDN en index.html (variable global `Tesseract`).

let workerPromise = null;

function getWorker() {
  if (!workerPromise) {
    workerPromise = Tesseract.createWorker('eng', 1);
    workerPromise.catch(() => { workerPromise = null; });
  }
  return workerPromise;
}

/** Tira el lector actual (si se trabó o se quedó sin memoria) para crear uno nuevo. */
function resetWorker() {
  const old = workerPromise;
  workerPromise = null;
  old?.then((w) => w.terminate()).catch(() => {});
}

/** Falla si la promesa tarda más de `ms`: en iPhone el lector a veces se cuelga sin avisar. */
function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} tardó más de ${ms / 1000} s`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

/** Libera la memoria de un canvas ya usado (Safari tiene un límite de memoria para canvas). */
export function release(canvas) {
  if (canvas) { canvas.width = 0; canvas.height = 0; }
}

/** Copia una región de la imagen a un canvas, en escala de grises con más contraste. */
function prepare(source, sx, sy, sw, sh, targetWidth) {
  const scale = targetWidth / sw;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(sw * scale);
  canvas.height = Math.round(sh * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);

  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  let min = 255;
  let max = 0;
  for (let i = 0; i < d.length; i += 4) {
    const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    d[i] = g;
    if (g < min) min = g;
    if (g > max) max = g;
  }
  const range = Math.max(1, max - min);
  for (let i = 0; i < d.length; i += 4) {
    const v = ((d[i] - min) / range) * 255;
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/**
 * Lee la carta. `source` es un canvas o imagen con la carta (idealmente llenando el cuadro).
 * Hace dos pasadas: la parte de abajo ampliada (número de colección) y la carta completa (nombre).
 */
export async function readCard(source, onProgress = () => {}, log = () => {}) {
  try {
    return await readOnce(source, onProgress, log);
  } catch (err) {
    // Lector trabado o caído: creamos uno nuevo y lo intentamos una vez más
    log(`OCR falló (${err.message}); reinicio el lector y reintento`);
    resetWorker();
    onProgress('Reiniciando el lector…');
    return await readOnce(source, onProgress, log);
  }
}

async function readOnce(source, onProgress, log) {
  const w = source.width;
  const h = source.height;
  let t = performance.now();
  const lap = () => { const s = ((performance.now() - t) / 1000).toFixed(1); t = performance.now(); return s; };

  const worker = await withTimeout(getWorker(), 60000, 'Cargar el lector');
  log(`lector listo (${lap()} s)`);

  // 1) Franja inferior ampliada: ahí va el número "025/165"
  onProgress('Leyendo el número de la carta…');
  // Sin limitar a solo dígitos: si no, el OCR pega los años del copyright con el número
  await worker.setParameters({ tessedit_pageseg_mode: '11', tessedit_char_whitelist: '' });
  const bottom = prepare(source, 0, h * 0.82, w, h * 0.18, 1800);
  let r1;
  try {
    r1 = await withTimeout(worker.recognize(bottom), 30000, 'Leer el número');
  } finally {
    release(bottom);
  }
  log(`número leído (${lap()} s)`);

  // 2) Carta completa: para el nombre y por si el número quedó en otro lado
  onProgress('Leyendo el nombre…');
  const full = prepare(source, 0, 0, w, h, Math.min(1400, Math.max(w, 1000)));
  let r2;
  try {
    r2 = await withTimeout(worker.recognize(full), 40000, 'Leer la carta');
  } finally {
    release(full);
  }
  log(`carta leída (${lap()} s)`);

  return { numberText: r1.data.text, fullText: r2.data.text };
}

/** Precarga Tesseract en segundo plano para que el primer escaneo sea más rápido. */
export function warmUp() {
  getWorker().catch(() => {});
}
