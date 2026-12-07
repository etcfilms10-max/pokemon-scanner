// Lectura de texto (OCR) en el propio teléfono con Tesseract.js. Gratis, no sale nada a ningún servidor.
// Tesseract se carga desde CDN en index.html (variable global `Tesseract`).

let workerPromise = null;

function getWorker(onProgress) {
  if (!workerPromise) {
    workerPromise = Tesseract.createWorker('eng', 1, {
      logger: (m) => {
        if (onProgress && m.status === 'recognizing text') onProgress(m.progress);
      },
    });
  }
  return workerPromise;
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
export async function readCard(source, onProgress = () => {}) {
  const w = source.width;
  const h = source.height;
  const worker = await getWorker();

  // 1) Franja inferior ampliada: ahí va el número "025/165"
  onProgress('Leyendo el número de la carta…');
  // Sin limitar a solo dígitos: si no, el OCR pega los años del copyright con el número
  await worker.setParameters({ tessedit_pageseg_mode: '11', tessedit_char_whitelist: '' });
  const bottom = prepare(source, 0, h * 0.82, w, h * 0.18, 2000);
  const r1 = await worker.recognize(bottom);

  // 2) Carta completa: para el nombre y por si el número quedó en otro lado
  onProgress('Leyendo el nombre…');
  await worker.setParameters({ tessedit_pageseg_mode: '11', tessedit_char_whitelist: '' });
  const full = prepare(source, 0, 0, w, h, Math.min(1600, Math.max(w, 1000)));
  const r2 = await worker.recognize(full);

  return { numberText: r1.data.text, fullText: r2.data.text };
}

/** Precarga Tesseract en segundo plano para que el primer escaneo sea más rápido. */
export function warmUp() {
  getWorker().catch(() => {
    workerPromise = null;
  });
}
