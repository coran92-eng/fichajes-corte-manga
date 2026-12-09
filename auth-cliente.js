/**
 * Sesión de encargado/gerencia en el cliente.
 *
 * El valor guardado en sessionStorage ya no es una cadena fija que se pueda
 * adivinar o copiar del propio código —es una firma que solo el servidor
 * sabe validar—, así que aquí ya no se puede saber con certeza si "vale" o
 * qué nivel es. Solo el servidor lo sabe de verdad.
 *
 * Por eso esto hace dos cosas, y son las dos que puede hacer honestamente:
 *  - exigirSesion(): evita el parpadeo de contenido antes de redirigir si no
 *    hay NADA guardado. No es el control de acceso real.
 *  - siNoAutorizado(): después de cualquier fetch a un endpoint protegido,
 *    si el servidor contesta 401/403 (sesión caducada, contraseña cambiada,
 *    o nunca hubo sesión de verdad), saca de la pantalla.
 */

/**
 * Adónde mandar a quien no tiene sesión. En vez de la pantalla de correo y contraseña, al
 * teclado del PIN (Dani y los demás entran con PIN; ahí sigue «Coran» para entrar con correo).
 * En el iPad del local, «/» es el código del bar: ahí se mantiene la pantalla de siempre.
 */
function destinoSinSesion(destino) {
    let ipad = false;
    try { ipad = localStorage.getItem('dispositivoDeConfianza') === '1'; } catch {}
    return destino === 'login.html' && !ipad ? '/' : destino;
}

function exigirSesion(destino) {
    const hay = sessionStorage.getItem('adminToken') || sessionStorage.getItem('encargadoToken');
    if (!hay) window.location.href = destinoSinSesion(destino);
}

/**
 * Para pantallas cuya API exige gerencia y nada menos (mantenimiento.html):
 * si solo hay sesión de encargado, la página cargaría pero cada petición
 * devolvería 403 en silencio. Mejor mandarlo a login directamente.
 */
function exigirSesionAdmin(destino) {
    if (!sessionStorage.getItem('adminToken')) window.location.href = destinoSinSesion(destino);
}

function siNoAutorizado(response, destino) {
    if (response && (response.status === 401 || response.status === 403)) {
        // Fuera también la guardada para cuando se vuelva a abrir la app (api-cliente.js).
        const habia = window.SesionGestion ? window.SesionGestion.hay() : '';
        if (window.SesionGestion) window.SesionGestion.cerrar();
        if (habia) {
            try { sessionStorage.setItem('avisoPin', 'Tu sesión ya no vale (ha caducado o te han cambiado el PIN). Entra otra vez.'); } catch {}
        }
        window.location.href = destinoSinSesion(destino);
        return true;
    }
    return false;
}
