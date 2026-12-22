document.addEventListener('DOMContentLoaded', () => {
    // Si ya tiene sesión válida, redirige a admin
    const token = sessionStorage.getItem('adminToken');
    if (token) {
        window.location.href = 'hoy.html';
    }

    // Configurar form
    document.getElementById('loginForm').addEventListener('submit', (e) => {
        e.preventDefault();
        intentarLogin();
    });

    // Toggle mostrar/ocultar contraseña
    const toggleBtn = document.getElementById('togglePassword');
    if (toggleBtn) {
        toggleBtn.addEventListener('click', () => {
            const input = document.getElementById('password');
            const icon = document.getElementById('toggleIcon');
            const visible = input.type === 'text';
            input.type = visible ? 'password' : 'text';
            if (icon) icon.setAttribute('data-lucide', visible ? 'eye' : 'eye-off');
            toggleBtn.setAttribute('aria-label', visible ? 'Mostrar contraseña' : 'Ocultar contraseña');
            if (typeof lucide !== 'undefined') lucide.createIcons();
        });
    }
});

async function intentarLogin() {
    const email = document.getElementById('usuario').value.trim();
    const password = document.getElementById('password').value;

    if (!email || !password) {
        mostrarMensaje('⚠️ Completa correo y contraseña', 'error');
        return;
    }

    try {
        deshabilitarBotones(true);
        mostrarMensaje('Autenticando...', 'info');

        const response = await fetch('/api/auth', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ password })
        });

        const data = await response.json().catch(() => ({}));

        if (!response.ok) {
            // 503 = el servidor no tiene configurado este acceso (no una contraseña
            // mala): decirlo tal cual evita que parezca "se me olvidó la clave".
            throw new Error(data.error || 'Credenciales incorrectas');
        }

        // Guardar la sesión (también para cuando se vuelva a abrir la app)
        window.SesionGestion.guardar({ adminToken: data.token });

        mostrarMensaje('✓ Acceso correcto. Redirigiendo...', 'success');
        setTimeout(() => {
            window.location.href = window.paginaDeVuelta?.() || 'hoy.html';
        }, 500);

    } catch (error) {
        console.error("Error en login:", error);
        mostrarMensaje(`✗ ${error.message || 'Contraseña incorrecta o error de conexión'}`, 'error');
        deshabilitarBotones(false);
    }
}

function deshabilitarBotones(deshabilitado) {
    const btn = document.querySelector('.btn-login');
    btn.disabled = deshabilitado;
    btn.style.opacity = deshabilitado ? '0.5' : '1';
    btn.style.cursor = deshabilitado ? 'not-allowed' : 'pointer';
}

function mostrarMensaje(texto, tipo) {
    const msgEl = document.getElementById('message');
    msgEl.textContent = texto;
    msgEl.className = `message ${tipo}`;
}
