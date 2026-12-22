import { createClient } from "@libsql/client";

/**
 * El fetch que trae el cliente de la base abre la respuesta dos veces: en cuanto pasa de unos 64 KB nadie
 * la termina de leer y la petición se queda colgada hasta que Vercel la corta a los 30 s. Le pasaba a
 * «Mis horas» desde que el mes tenía bastantes fichajes (dic 2026). Con el fetch de Node no ocurre.
 */
export async function fetchDeNode(peticion) {
  const conCuerpo = peticion.method !== "GET" && peticion.method !== "HEAD";
  return globalThis.fetch(peticion.url, {
    method: peticion.method,
    headers: Object.fromEntries(peticion.headers),
    ...(conCuerpo ? { body: await peticion.text() } : {}),
  });
}

export function getDbClient() {
  const url = process.env.TURSO_DATABASE_URL;
  const authToken = process.env.TURSO_AUTH_TOKEN;

  if (!url || !authToken) {
    throw new Error("Missing Turso database credentials in environment variables");
  }

  return createClient({
    url,
    authToken,
    fetch: fetchDeNode,
  });
}
