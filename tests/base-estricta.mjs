// La base de las pruebas es un fichero; la de producción va por HTTP y es más estricta: una consulta
// { sql } sin args funciona en el fichero y revienta en producción. Así estuvo rota desde el 18 dic 2026
// la lista de turnos sin cerrar del iPad, con todas las pruebas en verde. Aquí cada consulta pasa antes
// por la misma conversión que hace el cliente de producción.
import { stmtToHrana } from '../node_modules/@libsql/client/lib-esm/hrana.js';
import { Sqlite3Client } from '../node_modules/@libsql/client/lib-esm/sqlite3.js';

const comprobar = (s) => { stmtToHrana(Array.isArray(s) ? { sql: s[0], args: s[1] ?? [] } : s); };
const { execute, batch } = Sqlite3Client.prototype;
Sqlite3Client.prototype.execute = async function (s, args) {
  comprobar(args === undefined ? s : { sql: s, args });
  return execute.call(this, s, args);
};
Sqlite3Client.prototype.batch = async function (consultas, modo) {
  consultas.forEach(comprobar);
  return batch.call(this, consultas, modo);
};
