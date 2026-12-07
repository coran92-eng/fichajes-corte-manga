/**
 * Cifrado de los datos de la plantilla que van en el repositorio (que es público).
 *
 * Formato (lo genera el motor en Python, `horarios.cifrado`): una llave AES-256-GCM al azar cifra el
 * JSON; esa llave va cifrada con la llave pública RSA de la app (OAEP + SHA-256). Solo la app, que
 * guarda la privada en su base de datos, puede descifrarlo. Todo en base64.
 *   { "version": 1, "llave": <RSA(llave AES)>, "iv": <12 bytes>, "etiqueta": <16 bytes>, "datos": <AES-GCM> }
 */
import crypto from 'node:crypto';

export function generarParDeLlaves() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 3072,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { publica: publicKey, privada: privateKey };
}

export function cifrar(publicaPem, texto) {
  const llave = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', llave, iv);
  const datos = Buffer.concat([c.update(Buffer.from(texto, 'utf8')), c.final()]);
  const llaveCifrada = crypto.publicEncrypt({ key: publicaPem, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, llave);
  return { version: 1, llave: llaveCifrada.toString('base64'), iv: iv.toString('base64'),
    etiqueta: c.getAuthTag().toString('base64'), datos: datos.toString('base64') };
}

export function descifrar(privadaPem, sobre) {
  if (!sobre || sobre.version !== 1) throw new Error('Formato de datos cifrados desconocido');
  const llave = crypto.privateDecrypt({ key: privadaPem, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(sobre.llave, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', llave, Buffer.from(sobre.iv, 'base64'));
  d.setAuthTag(Buffer.from(sobre.etiqueta, 'base64'));
  return Buffer.concat([d.update(Buffer.from(sobre.datos, 'base64')), d.final()]).toString('utf8');
}
