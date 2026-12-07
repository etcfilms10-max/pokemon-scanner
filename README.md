# Valor de cartas Pokémon

Web app personal: escaneas una carta con la cámara del celular y te da un estimado de su valor.
Todo es gratis: no hay servidor propio, ni claves, ni cobros.

## Cómo funciona

1. **Foto:** cámara en vivo con un marco guía, o "Tomar o subir foto" (usa la cámara normal del teléfono, que suele enfocar mejor).
2. **Lectura (OCR):** [Tesseract.js](https://tesseract.projectnaptha.com/) lee la carta **dentro del teléfono**; la foto no se manda a ningún lado.
   Busca el número de colección (ej. `025/165`) y el nombre.
3. **Identificación:** con el número busca en [TCGdex](https://tcgdex.dev) las expansiones que tienen ese total de cartas, y usa el nombre leído para escoger la correcta. Si hay duda, te muestra las opciones con imagen para que elijas.
4. **Precio:** TCGdex trae precios de TCGplayer (USD) y Cardmarket (EUR) por variante (normal, holo, reverse holo, 1ª edición).
   Todo se muestra en dólares y en pesos mexicanos, con el tipo de cambio del día de [ExchangeRate-API](https://www.exchangerate-api.com) (gratis, sin clave; se guarda 12 horas en el teléfono).
5. **Colección:** puedes guardar cartas y ver el total. Se guarda solo en ese navegador/teléfono.

Si el escaneo falla, la pestaña **Buscar** permite buscar por nombre (inglés o español) y número.

## Probarla en la computadora

```bash
node dev-server.mjs
```

Y abre http://localhost:5173. En la computadora la cámara en vivo funciona en `localhost`; también puedes subir fotos.

## Usarla en el celular

El navegador del teléfono solo permite la cámara en vivo si la página está en **https://**. La forma más fácil es publicarla gratis:

- **Netlify Drop:** entra a https://app.netlify.com/drop y arrastra la carpeta `pokemon-scanner`. Te da un link `https://….netlify.app`.
- **Vercel** o **GitHub Pages** también sirven; es una página estática, no necesita configuración.

Después, en el iPhone: abre el link en Safari → Compartir → **Agregar a pantalla de inicio**, y queda como app.

## Archivos

- `index.html`, `styles.css`: la interfaz.
- `js/app.js`: cámara, pantallas y colección.
- `js/ocr.js`: lectura de texto con Tesseract.
- `js/api.js`: consultas a TCGdex.
- `js/match.js`: interpretar el texto leído y armar los precios (sin dependencias del navegador).
- `dev-server.mjs`: servidor local para pruebas.

## Límites conocidos

- Los precios son de cartas sueltas en buen estado (Near Mint), sin graduar.
- Las cartas con número especial (ej. `TG05/TG30`, `GG12/GG70`, promos `SVP 001`) no se detectan solas: usa **Buscar**.
- Cartas en japonés: TCGdex tiene cobertura limitada.
- Con reflejos fuertes (holos) o poca luz, el OCR puede fallar. Ayuda inclinar un poco la carta.
