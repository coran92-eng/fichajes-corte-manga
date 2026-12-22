/**
 * Avisos por Telegram.
 *
 * Sin TELEGRAM_BOT_TOKEN o TELEGRAM_CHAT_ID no se manda nada: configurarlo es
 * una decisión, no un requisito para que la app funcione (mismo criterio que
 * QR_SECRET). Un fallo al avisar nunca debe tumbar la petición que lo dispara
 * —fichar o completar una tarea no puede depender de que Telegram esté
 * arriba—, así que va envuelto en su propio try/catch.
 *
 * OJO: hay que esperar a que termine (`await avisarTelegram(...)`) antes de
 * responder. Una función serverless puede congelarse en cuanto se manda la
 * respuesta, y un `fetch` sin esperar se queda a medias — el mensaje se
 * pierde en silencio. Cuesta unos cientos de ms más por fichaje, pero es la
 * diferencia entre que el aviso llegue de verdad o no.
 */

export function hayTelegramConfigurado() {
  return !!(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);
}

// Si APP_URL no está puesta, se usa el dominio conocido de producción: mejor
// un enlace que funciona sin configurar nada más que uno roto por defecto.
const APP_URL_DEFAULT = 'https://fichaje-corte-manga.vercel.app';

/** Enlace al panel del dueño, listo para pegar en cualquier aviso. */
export function enlacePanel(centro) {
  const base = (process.env.APP_URL || APP_URL_DEFAULT).replace(/\/+$/, '');
  return `${base}/panel.html?centro=${encodeURIComponent(centro || '')}`;
}

/**
 * Añade el enlace al panel al final de un aviso, en su propia línea. Se usa
 * en casi todos los avisos —por eso vive aquí y no repetido en cada sitio—,
 * salvo cuando no aplica (por ejemplo, un aviso que ya no es de un centro
 * concreto).
 */
export function conEnlacePanel(texto, centro) {
  if (!centro) return texto;
  return `${texto}\n<a href="${enlacePanel(centro)}">Ver el panel</a>`;
}

/** Escapa lo mínimo que exige el HTML de Telegram (parse_mode: 'HTML'). */
export function escTelegram(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Teclado fijo con lo que hoy se puede pedir al bot, para no tener que
 * escribir el comando. A diferencia del bot de empleados, aquí no hay un
 * paso de "vincular" donde mandarlo la primera vez —el dueño es un chat fijo,
 * no alguien que se da de alta—, así que se cuelga de los dos sitios donde ya
 * se le escribe de todas formas: la respuesta a cualquier comando y el
 * resumen diario del cron, que le llega solo cada mañana sin que el dueño
 * tenga que hacer nada. Vive aquí (no en telegram-webhook.js ni en
 * aviso-diario.js) porque lo usan las dos rutas y no hay que duplicarlo.
 *
 * Deliberadamente NO están aquí las acciones que ya tienen su propio
 * formulario en el panel (dar de alta o borrar empleados, cambiar un PIN,
 * configurar la red o la ubicación del centro): son operaciones con más de
 * un campo y consecuencias que conviene ver bien antes de confirmar, así que
 * se quedan en la app. Lo que hay aquí es todo lo que es "consultar algo" o
 * "aprobar/rechazar con un toque" — lo que de verdad gana con ser un botón
 * de chat en vez de abrir el panel.
 */
export const TECLADO_DUENO = {
  keyboard: [
    ['📋 Resumen de hoy', '📅 Horarios'],
    ['✏️ Solicitudes', '🔧 Incidencias'],
    ['🚪 Turnos abiertos', '📱 Móviles compartidos'],
    ['💰 Caja'],
  ],
  resize_keyboard: true,
  is_persistent: true,
};

const ESPERA_TELEGRAM_MS = 3500;

/**
 * Bajo nivel: llama a un método cualquiera de la Bot API
 * (https://core.telegram.org/bots/api#available-methods) sin lanzar si algo
 * falla. Devuelve el JSON que responde Telegram, o null si no se pudo llamar
 * (sin configurar, sin red, respuesta que no es JSON...).
 */
async function llamarApiTelegram(metodo, payload) {
  if (!hayTelegramConfigurado()) return null;
  const token = process.env.TELEGRAM_BOT_TOKEN;
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/${metodo}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      // Telegram colgado no puede dejar colgado un fichaje.
      signal: AbortSignal.timeout(ESPERA_TELEGRAM_MS),
    });
    const json = await r.json();
    // Telegram contesta 200 con {ok:false} para cosas como "mensaje demasiado
    // largo" o HTML mal cerrado. Sin esto, el aviso desaparecía sin dejar ni
    // rastro en los logs: justo lo peor que puede hacer un canal cuyo trabajo
    // es que te enteres de todo.
    if (json && json.ok === false) {
      console.error(`Telegram rechazó ${metodo}:`, json.description || json);
    }
    return json;
  } catch (error) {
    console.error(`Telegram no respondió a ${metodo}:`, error.message);
    return null;
  }
}

/**
 * `opciones.reply_markup` permite adjuntar botones (inline_keyboard) sin
 * tener que montar el payload a mano en cada sitio que quiera mandar uno —
 * ver `marcarVencidas` en tareas.js para un ejemplo real.
 *
 * Si no se pasa `reply_markup`, se adjunta TECLADO_DUENO por defecto: así el
 * teclado fijo del dueño se pone al día solo con recibir CUALQUIER aviso
 * (una tarea completada, un móvil compartido, el resumen del cron...), sin
 * depender de que escriba /hoy o toque un botón para "refrescarlo" — mismo
 * criterio que avisarEmpleado en _telegram-empleados.js. Para no tocar el
 * teclado (dejar el que ya hubiera puesto), se pasa `{ reply_markup: null }`.
 */
export async function avisarTelegram(texto, opciones = {}) {
  if (!hayTelegramConfigurado()) return;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  const reply_markup = 'reply_markup' in opciones ? opciones.reply_markup : TECLADO_DUENO;
  // Devuelve la respuesta de Telegram (null si no llegó): el cron la mira para reintentar.
  return llamarApiTelegram('sendMessage', {
    chat_id: chatId,
    text: texto,
    parse_mode: 'HTML',
    ...(reply_markup ? { reply_markup } : {}),
  });
}

/**
 * Contesta a un callback_query (toque de un botón inline). Telegram exige
 * responder a todos: si no, el botón se queda "cargando" en el móvil de
 * quien lo tocó aunque ya se haya hecho lo que pedía.
 */
export async function responderCallbackTelegram(callbackQueryId, texto = '') {
  await llamarApiTelegram('answerCallbackQuery', { callback_query_id: callbackQueryId, text: texto });
}

/**
 * Quita (o sustituye) los botones de un mensaje ya mandado, sin tocar su
 * texto. Se usa en vez de reescribir el mensaje entero al resolver una
 * tarea desde Telegram: Telegram devuelve el texto de `callback_query.message`
 * ya "aplanado" (sin las etiquetas HTML con las que se mandó), así que
 * reconstruirlo con formato sería frágil — más simple quitar el botón y
 * mandar la confirmación como mensaje aparte.
 */
export async function editarBotonesTelegram(chatId, messageId, replyMarkup) {
  await llamarApiTelegram('editMessageReplyMarkup', {
    chat_id: chatId,
    message_id: messageId,
    reply_markup: replyMarkup,
  });
}

/**
 * Igual que avisarTelegram, pero con la foto de la tarea como imagen del
 * mensaje en vez de solo nombrarla. `fotoBase64` puede venir con el prefijo
 * "data:image/...;base64," (así la guarda tareas.js) o sin él.
 *
 * El texto va como caption, que Telegram limita a 1024 caracteres. Si la foto
 * falla por lo que sea (demasiado grande, formato que Telegram no traga, sin
 * conexión), no se pierde el aviso: cae al mensaje de texto de siempre.
 */
const MAX_CAPTION = 1024;

/**
 * Recorta a lo que cabe en un pie de foto, pero por líneas enteras: cortar a
 * pelo en el carácter 1024 puede partir una etiqueta <b> por la mitad, y
 * entonces Telegram rechaza el mensaje entero por HTML mal formado —se
 * perdería la foto por recortar mal el texto—.
 */
function recortarCaption(texto) {
  if (texto.length <= MAX_CAPTION) return texto;
  const lineas = texto.split('\n');
  let salida = '';
  for (const linea of lineas) {
    if ((salida + linea).length + 1 > MAX_CAPTION) break;
    salida += (salida ? '\n' : '') + linea;
  }
  return salida || texto.slice(0, MAX_CAPTION);
}

export async function avisarTelegramConFoto(texto, fotoBase64, mime = 'image/jpeg') {
  if (!hayTelegramConfigurado()) return;
  if (!fotoBase64) return avisarTelegram(texto);

  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;

  try {
    const limpio = String(fotoBase64).replace(/^data:[^;]+;base64,/, '');
    const buf = Buffer.from(limpio, 'base64');

    const form = new FormData();
    form.append('chat_id', chatId);
    form.append('parse_mode', 'HTML');
    form.append('caption', recortarCaption(texto));
    form.append('photo', new Blob([buf], { type: mime }), 'evidencia.jpg');

    const r = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(ESPERA_TELEGRAM_MS * 2),
    });
    if (!r.ok) {
      console.error('Telegram rechazó sendPhoto:', await r.text().catch(() => r.status));
      await avisarTelegram(texto);
    }
  } catch (error) {
    console.error('Telegram no respondió a sendPhoto:', error.message);
    await avisarTelegram(texto).catch(() => {});
  }
}
