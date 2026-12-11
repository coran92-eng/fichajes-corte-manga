---
tags: [horarios, diseño]
estado: aprobado por Coran (7 dic 2026, «sí, avanza con todo lo posible»)
fecha: 2026-12-07
---
# Diseño — Parte 2: el creador de horarios dentro de la app de Fichajes

Completa el [[Diseño - Generador de horarios]] (aprobado el 7 dic). El motor ya está hecho y Coran ha dado por buenas las semanas del 11 ene y de Semana Santa 2027. Esto cambia el punto 6 de aquel diseño («Cómo se construye»): ya no es una app nueva.

## 1. Para qué
Que el horario de Corte de Manga salga solo cada semana: el equipo pide sus días desde el móvil, la app genera, el encargado o Coran lo revisa y lo publica, y a cada uno le llega un aviso.

## 2. Lo que ha decidido Coran (7 dic)
- **Va dentro de la app de Fichajes** (la que ya usan, repositorio `fichajes-corte-manga`), no en una app nueva. Mismos empleados, mismo PIN, mismo bot de Telegram.
- **Web app que se instalan** en el móvil, con **avisos**: cuando se abre el plazo de peticiones y cuando se publica el horario.
- **Festivos: en cada uno se elige «fuerte» o «normal».** Fuerte = víspera como viernes, festivo como sábado o domingo. Normal = cada día con su plantilla de siempre (así va Semana Santa 2027). *Ya está en el motor.*
- **Sábado: 2 en sala seguidos de 9:00 a 17:30.** *Ya está en el motor.*
- **Preferencias habituales** (7 dic, al aprobar): cada empleado puede decir qué horario le va mejor o peor, para que el horario salga más certero.
- **Todo lo que pidan es deseo, no garantía** (7 dic): el horario se intenta ajustar al máximo a lo que piden; lo que no se pueda, no se cumple, y el horario se hace igual.
- **Aviso de horas** (7 dic): si a alguien le sobran o le faltan horas, la app lo avisa para ajustar jornadas y optimizar nóminas.
- **Festivos con la plantilla y extras acompañados** (10 dic). *En el motor desde el 11 dic.*
  - En un festivo fuerte y en su víspera laborable (24 y 31 dic, 5 ene…) la plantilla no libra, y los extras se mandan a días normales. Esos días no se puede pedir librar (cupo 0).
  - Un extra nunca se queda solo en sala. Si con la plantilla de la semana no se puede, el horario se hace igual y avisa con `EXTRA_SOLO_EN_SALA` y las horas.
  - Abrir o cerrar sin nadie de contrato con permiso pesa tanto como dejar la cocina sin cubrir. El aviso `CIERRE_SIN_PERMISO` sale también cuando en esa media hora solo hay extras.

## 3. Enfoques considerados
| Enfoque | A favor | En contra |
|---|---|---|
| **A. Dentro de Fichajes** ✅ | Empleados, PIN, Telegram y pantalla de horarios ya existen; una sola app para el equipo | Es una app en uso diario: hay que tocarla sin romper el fichaje |
| B. App nueva (Next.js + Supabase) | Hoja en blanco | Otra app, otro acceso, otra lista de empleados |
| C. Dentro de MADRE | Pensada para gestión de personal | Sin tocar desde julio y nadie la usa |

## 4. Cómo funciona una semana
1. **Abrir plazo** (automático 4 semanas antes, lunes 10:00, o a mano): la app calcula las plazas para librar de cada día y avisa a todos.
2. **Peticiones** (hasta el domingo siguiente): cada uno reserva su día libre si quedan plazas (el primero se lo queda; cocina 1 por día; máx. 1 sábado, domingo o festivo al mes) y marca mañana o tarde.
3. **Generar** (automático al cerrar el plazo, o con un botón): el motor tarda 3-5 min y deja el horario como **pendiente**, con los huecos para extras y las horas sobrantes si las hay.
4. **Revisar y publicar**: Coran o el encargado lo revisan en la pantalla de horarios que ya existe y lo validan. Al validar, aviso a cada uno con su horario.
5. Cada uno lo ve en su móvil (pantalla que ya existe).

## 5. Pantallas
**Empleado (móvil):**
- «Pedir días»: la semana abierta, con las plazas libres de cada día; reservar o soltar un día; marcar mañana o tarde.
- «Mis preferencias» (se rellena una vez y se cambia cuando quiera): para cada día de la semana, «mejor mañana», «mejor tarde», «mejor librar» o «me da igual».
- «Mi horario» (ya existe) y sus horas.
- Activar avisos (con una guía para instalar la app en iPhone, que es la condición para que lleguen).

**Coran / encargado:**
- Ficha de horario de cada empleado: horas de contrato (y máximo), sala/cocina, producción, puede abrir/cerrar, preferencia, turno fijo, fechas de alta y baja.
- Calendario: festivos (fuerte o normal) y días especiales.
- Ausencias: vacaciones y bajas.
- Semanas: plazos, estado (abierta / cerrada / generada / publicada), peticiones recibidas, botón Generar, huecos para extras y horas sobrantes.
- Revisar y validar: la pantalla de horarios que ya existe.
- **Informe de horas** de cada semana generada: a quién le sobran horas de contrato, cuántas horas faltan (las que van a extras) y quién de la plantilla podría hacerlas en lugar de extras (misma área y por debajo de 40 h).

### Qué pesa más al generar (de más a menos)
1. Reglas que nunca se rompen (ley, contratos, mínimos de gente, reglas de la casa).
2. Día libre reservado con plaza: casi seguro (la plaza ya garantiza que se puede), pero si un caso raro lo impide, el horario se hace igual y se avisa.
3. Mañana o tarde pedida para esa semana.
4. Preferencias habituales.
5. Reparto justo y continuidad.

## 6. Cómo se construye (decisiones de Claude, corregibles)
- **El motor corre en GitHub Actions** (gratis). Vercel no puede: en el plan gratuito una función se corta a los 10-60 s y el motor necesita unos 3 min. La app lo lanza con un botón (o a la hora del cierre) y el resultado se escribe en la base de datos.
- **Todo en el mismo repositorio** de Fichajes: el motor en una carpeta `motor/`, que Vercel ignora.
- **Base de datos: la de Fichajes (Turso).** Tablas nuevas: ficha de horario, festivos, especiales, ausencias, semanas (plazos y estado), plazas, peticiones, generaciones y suscripciones a avisos. El horario generado va a la tabla `horarios` que ya existe (tiene sala/cocina y el cambio a mitad de turno), como «pendiente».
- **Vercel gratuito admite 12 funciones y Fichajes ya usa las 12**: lo nuevo se mete dentro de las que hay (como ya se hizo con `red-local`), sin crear archivos nuevos en `api/`.
- **Avisos: notificaciones del móvil (web push)** y, a quien ya tiene el bot de Telegram vinculado, también por Telegram.
- **Mínimos de gente:** en la versión 1 se quedan en el archivo del motor (se tocan poco y ya están validados); la pantalla para editarlos va después.
- **Extras:** salen como huecos agrupados en turnos; quién los cubre se apunta a mano (como dice el diseño, P4).
- **Historial:** el motor lee la semana anterior validada de `horarios` (descanso de 12 h y reparto de fines de semana).
- **Seguridad del fichaje:** todo se hace en una rama con vista previa; a producción solo cuando Coran lo prueba y lo aprueba.

## 7. Fuera de la versión 1
Editar los mínimos desde la app · extras dentro de la app · cambios de turno entre compañeros · contadores de festivos trabajados (+40 %) · otros locales.

## 8. Lo que tendrá que hacer Coran (accesos, una vez)
- Dejar que Claude suba cambios al repositorio `fichajes-corte-manga` (se pide desde esta conversación).
- Poner en GitHub los datos de la base de datos (Turso) para que el motor la lea, y en Vercel una llave para lanzar el motor y las llaves de los avisos. Claude le dirá exactamente qué pegar y dónde.
- Confirmar los nombres exactos de cada empleado tal como están en Fichajes.

## 9. Calendario propuesto
Primer ciclo real: **semana del 18 ene 2027** (peticiones del 21 al 27 dic, publicado el 4 ene). Si todo está listo antes del 14 dic, se puede adelantar a la semana del 11 ene.

## 10. Lo que queda al que lo construye
Diseño visual (siguiendo el de Fichajes) · textos de los avisos · cómo se reparten las funciones existentes · dónde se guardan las llaves.
