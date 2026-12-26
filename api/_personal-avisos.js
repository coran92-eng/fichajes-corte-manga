/**
 * Los avisos de «Personal» (Coran, 26 dic 2026). Los lanza el reloj de la app:
 *  - Al equipo, solo a quien le falta algo: a mitad de plazo y el día antes. Si se pasa el plazo, el primer
 *    lunes de cada mes. De 12:00 a 20:00 y un solo aviso por persona y día, aunque le falten varias cosas.
 *  - A gerencia: los lunes desde las 9:00, lo que toca; y otro día, solo si algo vence en dos días, venció
 *    ayer o se acerca el fin de una prueba o de un contrato.
 */
import { fechaMadrid } from './_reloj.js';
import { avisarGerencia, avisarPersona } from './_avisos.js';
import { auditar } from './_tareas-lib.js';
import { centrosConHorario, EVENTO_AVISO, pendienteDelEquipo, verPersonal } from './_personal.js';
import { EVENTO_VACACIONES } from './_vacaciones-avisos.js';

const norm = (s) => String(s || '').trim().toLowerCase();
const horaMadrid = (ms) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hour: '2-digit', hourCycle: 'h23' }).format(new Date(ms)));
const esLunes = (f) => new Date(`${f}T12:00:00Z`).getUTCDay() === 1;
const lista = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`);
const corta = (f) => new Date(`${f}T12:00:00Z`).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', timeZone: 'UTC' }).replace('.', '');
const larga = (f) => new Date(`${f}T12:00:00Z`).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const mayuscula = (s) => s.replace(/^./, (c) => c.toUpperCase());

const hecho = async (db, clave, hoy) => (await db.execute({ sql: 'SELECT valor FROM horario_config WHERE clave = ?', args: [clave] })).rows[0]?.valor === hoy;
const apuntar = (db, clave, hoy) => db.execute({ sql: 'INSERT INTO horario_config (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor', args: [clave, hoy] });

/** ¿Toca avisar hoy al equipo de esto? En sus días y, pasado el plazo, el primer lunes de mes. */
export const tocaAvisarEquipo = (x, hoy) => x.desde <= hoy && (x.avisos.includes(hoy) || (hoy > x.limite && esLunes(hoy) && Number(hoy.slice(8, 10)) <= 7));

export async function avisarEquipo(db, ahora = Date.now(), deps = {}) {
  const hoy = fechaMadrid(ahora);
  const hora = horaMadrid(ahora);
  if (hora < 12 || hora >= 20 || await hecho(db, 'personal_equipo_avisado', hoy)) return { avisados: 0 };
  let avisados = 0;
  for (const centro of await centrosConHorario(db)) {
    const porPersona = new Map();
    for (const x of (await pendienteDelEquipo(db, centro, ahora)).filter((y) => tocaAvisarEquipo(y, hoy))) {
      for (const p of x.faltan) porPersona.set(p.nombre, [...(porPersona.get(p.nombre) || []), { x, p }]);
    }
    for (const [nombre, cosas] of porPersona) {
      const { x, p } = cosas[0];
      const limite = cosas.map((c) => c.x.limite).sort()[0];
      const hasta = limite < hoy ? 'Se ha pasado el plazo.' : `Tienes hasta el ${larga(limite)}.`;
      const carga = cosas.length === 1
        ? { titulo: x.titulo(p), cuerpo: `${x.cuerpo} ${hasta}`, url: x.url }
        : { titulo: `Te faltan ${cosas.length} cosas en la app`, cuerpo: `${mayuscula(lista(cosas.map((c) => c.x.corto(c.p))))}. ${hasta} Entra y las tienes en el inicio.`, url: '/' };
      const r = await avisarPersona(db, nombre, carga, `personal|${norm(nombre)}|${hoy}`, deps);
      if (r?.repetido) continue;
      avisados++;
      for (const c of cosas) {
        await auditar(db, { headers: {} }, {
          tipo_evento: c.x.tipo === 'vacaciones' ? EVENTO_VACACIONES : EVENTO_AVISO, entidad: 'personal', empleado: nombre, centro,
          payload: { proceso: c.x.clave, dia: hoy, llego: Number(r?.enviados || 0) > 0, ...(c.x.anio ? { anio: c.x.anio, quedan: c.p.quedan } : {}) },
        });
      }
    }
  }
  await apuntar(db, 'personal_equipo_avisado', hoy);
  return { avisados };
}

/** ¿Avisa hoy (que no es lunes) de esto a gerencia? */
const venceAlgo = (p) => (p.avisar_dias || [2, -1]).includes(p.quedan);
const cuando = (p) => (p.vencido ? `venció el ${corta(p.limite)}` : p.quedan === 0 ? 'vence hoy' : p.quedan === 1 ? 'vence mañana' : `hasta el ${corta(p.limite)}`);

export async function avisarGerenciaPersonal(db, ahora = Date.now(), deps = {}) {
  const hoy = fechaMadrid(ahora);
  const hora = horaMadrid(ahora);
  if (hora < 9 || hora >= 20 || await hecho(db, 'personal_gerencia_avisado', hoy)) return { avisado: false };
  const v = await verPersonal(db, ahora);
  const lunes = esLunes(hoy);
  // Los lunes, lo que vence en las próximas dos semanas o ya venció; lo demás está en la pantalla.
  const toca = lunes ? v.ahora.filter((p) => p.quedan <= 14) : [...v.ahora, ...v.siguiente].filter(venceAlgo);
  await apuntar(db, 'personal_gerencia_avisado', hoy);
  if (!toca.length) return { avisado: false };
  const texto = toca.slice(0, 5).map((p) => `${p.titulo}: ${cuando(p)}`).join('. ');
  const r = await avisarGerencia(db, {
    nivel: 'momento', tipo: 'personal', centro: '', clave: `personal-${hoy}`, url: '/personal.html',
    titulo: lunes ? `Esta semana con el equipo: ${toca.length} ${toca.length === 1 ? 'cosa' : 'cosas'}` : toca.length === 1 ? 'Personal: vence un plazo' : `Personal: vencen ${toca.length} plazos`,
    texto: `${texto}.${toca.length > 5 ? ` Y ${toca.length - 5} más.` : ''}`,
  }, deps);
  return { avisado: !!r.guardado, cosas: toca.length };
}

