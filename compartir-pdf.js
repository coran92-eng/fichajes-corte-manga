/* Sacar un PDF de la app. En el móvil abre el menú de compartir (Guardar en Archivos, Imprimir, WhatsApp…);
   en el ordenador se descarga o, con `pestana`, se abre en otra. Lo genera el servidor: imprimir desde la
   app instalada en el móvil no siempre funciona. */

/** Pide el PDF y lo devuelve como archivo; null si no se ha podido. */
async function pedirPdf(url, nombre) {
    try {
        const r = await fetch(url, { cache: 'no-store' });
        return r.ok ? new File([await r.blob()], nombre, { type: 'application/pdf' }) : null;
    } catch { return null; }
}

/** `listo`: el archivo si ya está preparado. `preparar`: cómo pedirlo si no. */
async function compartirPdf(boton, listo, preparar, { pestana = false } = {}) {
    const texto = boton.textContent;
    let file = listo;
    if (!file) {
        boton.disabled = true; boton.textContent = 'Preparando…';
        file = await preparar();
        boton.disabled = false; boton.textContent = texto;
    }
    if (!file) return alert('No se ha podido preparar el PDF. Prueba otra vez.');
    const movil = matchMedia('(pointer: coarse)').matches;
    if (movil && navigator.canShare?.({ files: [file] })) {
        try { await navigator.share({ files: [file], title: file.name }); return; }
        catch (e) {
            if (e?.name === 'AbortError') return;                       // lo ha cerrado quien lo usa
            if (e?.name === 'NotAllowedError') { boton.textContent = 'Listo: toca otra vez'; setTimeout(() => { boton.textContent = texto; }, 4000); return; }
        }
    }
    const url = URL.createObjectURL(file);
    const w = movil || !pestana ? null : window.open(url, '_blank');
    if (!w) {
        const a = document.createElement('a');
        a.href = url; a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
