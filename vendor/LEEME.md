# vendor/

Código de terceros que se guarda dentro del repositorio a propósito.

## `qr.mjs`

Generador de códigos QR. **QR Code Generator for JavaScript**, de Kazuhiko Arase
(<http://www.d-project.com/>), publicado como `qrcode-generator@2.0.4` bajo
licencia **MIT**. El aviso de copyright y de licencia va en la cabecera del
propio archivo; no se ha modificado ni una línea.

Está aquí y no en un CDN por un motivo concreto: lo usa `qr.html`, la pantalla
que muestra el código en el iPad del bar y que tiene que estar encendida todo el
servicio. Si dependiera de que unpkg responda, una caída suya dejaría al equipo
sin poder fichar desde el móvil. El service worker lo cachea.

## `jsqr.js`

Lector de códigos QR. **jsQR**, de Cosmo Wolfe, publicado como `jsqr@1.4.0`
(`dist/jsQR.js`, sin modificar) bajo licencia **Apache-2.0**; el texto de la
licencia va al lado, en `jsqr.LICENSE`.

Lo usa el lector de QR de la propia app (`app.js`, `leerCodigoDelBar`): al tocar
Entrada o Salida sin código reciente se abre la cámara dentro de la app y se lee
el código de la tablet. Hace falta porque en iPhone el navegador no trae lector
de QR propio (`BarcodeDetector`); en Android, si lo trae, se usa ese y este
archivo ni se descarga. Se carga solo al abrir la cámara y el service worker lo
guarda para la próxima vez.

## `lucide.js`

Iconos de **lucide 1.95.0** (licencia **ISC**, en `lucide.LICENSE`), solo los que usa la app. Antes se
bajaban de un CDN al abrir cada pantalla: con mala señal, la de fichar se quedaba colgada. Si se pide un
icono que no está, avisa `tests/iconos.test.mjs`.

## `xlsx.mini.min.js`

**SheetJS 0.18.5** (versión mini, licencia **Apache-2.0**), sin modificar. Lo carga «Registros» solo al
exportar a Excel.
