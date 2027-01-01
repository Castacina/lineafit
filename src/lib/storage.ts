/**
 * Persistenza locale (IndexedDB). Nessun dato lascia il browser.
 *  - store `sessions`: stato della sessione (parametri, marker, calibrazioni, regolazioni, iterazioni) + metadati foto
 *  - store `photoBlobs`: byte originali delle foto, mai modificati (contratto §11)
 * Le immagini sono salvate come ArrayBuffer (più robusto dei Blob tra i browser).
 */
import { ALLOWED_IMAGE_TYPES, MAX_PHOTO_BYTES, newId, normalizePhotoMeta, normalizeSessionState } from './session';
import type { PhotoRecord, SessionState } from './types';

const DB_NAME = 'lineafit';
const DB_VERSION = 1;
const SESSIONS = 'sessions';
const BLOBS = 'photoBlobs';
const SESSION_FILE_FORMAT = 'lineafit-session';
const SESSION_FILE_VERSION = 1;
const MAX_FILE_PHOTOS = 64;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB non disponibile')); return; }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(SESSIONS)) db.createObjectStore(SESSIONS, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(BLOBS)) db.createObjectStore(BLOBS, { keyPath: 'id' }).createIndex('bySession', 'sessionId');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Apertura archivio locale non riuscita'));
  });
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('Transazione non riuscita'));
    transaction.onabort = () => reject(transaction.error ?? new Error('Transazione annullata'));
  });
}
function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
}

interface PhotoBlobRecord { id: string; sessionId: string; mimeType: string; data: ArrayBuffer }
type PhotoMeta = Omit<PhotoRecord, 'previewUrl'>;

function withoutRuntime(photo: PhotoRecord): PhotoMeta {
  const { previewUrl: _previewUrl, ...meta } = photo;
  return meta;
}

export async function saveSession(sessionId: string, state: SessionState): Promise<void> {
  const db = await openDb();
  const transaction = db.transaction(SESSIONS, 'readwrite');
  transaction.objectStore(SESSIONS).put({ id: sessionId, updatedAt: new Date().toISOString(), state: { ...state, photos: state.photos.map(withoutRuntime) } });
  await done(transaction);
}

export async function putPhotoBlob(sessionId: string, photoId: string, file: Blob): Promise<void> {
  const data = await file.arrayBuffer();
  const db = await openDb();
  const transaction = db.transaction(BLOBS, 'readwrite');
  transaction.objectStore(BLOBS).put({ id: photoId, sessionId, mimeType: file.type, data } satisfies PhotoBlobRecord);
  await done(transaction);
}

export async function deletePhotoBlob(photoId: string): Promise<void> {
  const db = await openDb();
  const transaction = db.transaction(BLOBS, 'readwrite');
  transaction.objectStore(BLOBS).delete(photoId);
  await done(transaction);
}

/** Carica la sessione. Le foto senza immagine in archivio vengono scartate e contate; i blob orfani vengono eliminati. */
export async function loadSession(sessionId: string): Promise<{ state: SessionState | null; missingPhotos: number }> {
  const db = await openDb();
  const transaction = db.transaction([SESSIONS, BLOBS], 'readwrite');
  const record = await result(transaction.objectStore(SESSIONS).get(sessionId)) as { state?: unknown } | undefined;
  const blobs = await result(transaction.objectStore(BLOBS).index('bySession').getAll(sessionId)) as PhotoBlobRecord[];
  if (!record) { await done(transaction); return { state: null, missingPhotos: 0 }; }
  const rawPhotos = photosOf(record.state);
  const state = normalizeSessionState(record.state);
  const byId = new Map(blobs.map((blob) => [blob.id, blob]));
  let missingPhotos = 0;
  const kept = new Set<string>();
  const photos: PhotoRecord[] = [];
  rawPhotos.forEach((raw) => {
    const meta = normalizePhotoMeta(raw);
    if (!meta) { missingPhotos += 1; return; }
    const blob = byId.get(meta.id);
    if (!blob) { missingPhotos += 1; return; }
    kept.add(meta.id);
    photos.push({ ...meta, previewUrl: URL.createObjectURL(new Blob([blob.data], { type: blob.mimeType })) });
  });
  blobs.forEach((blob) => { if (!kept.has(blob.id)) transaction.objectStore(BLOBS).delete(blob.id); });
  await done(transaction);
  return { state: { ...state, photos }, missingPhotos };
}

function photosOf(state: unknown): unknown[] {
  const photos = typeof state === 'object' && state !== null ? (state as { photos?: unknown }).photos : undefined;
  return Array.isArray(photos) ? photos : [];
}

/** Cancella l'intero archivio locale (foto e sessioni). */
export async function deleteAllLocalData(): Promise<void> {
  if (dbPromise) { try { (await dbPromise).close(); } catch { /* già chiuso */ } }
  dbPromise = null;
  if (typeof indexedDB === 'undefined') return;
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Chiudi le altre schede di LineaFit e riprova.'));
  });
}

// ---- Esportazione / importazione ----

interface SessionFile {
  format: typeof SESSION_FILE_FORMAT;
  version: typeof SESSION_FILE_VERSION;
  exportedAt: string;
  state: Omit<SessionState, 'photos'>;
  photos: Array<{ meta: PhotoMeta; data: string }>;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}
function fromBase64(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function readPhotoBytes(photo: PhotoRecord): Promise<Uint8Array> {
  const db = await openDb().catch(() => null);
  if (db) {
    const record = await result(db.transaction(BLOBS).objectStore(BLOBS).get(photo.id)) as PhotoBlobRecord | undefined;
    if (record) return new Uint8Array(record.data);
  }
  if (photo.previewUrl) return new Uint8Array(await (await fetch(photo.previewUrl)).arrayBuffer());
  throw new Error(`Immagine non disponibile: ${photo.fileName}`);
}

/** File JSON con parametri, marker, calibrazioni, regolazioni, iterazioni e immagini originali (base64). */
export async function exportSession(state: SessionState): Promise<Blob> {
  const photos: SessionFile['photos'] = [];
  for (const photo of state.photos) photos.push({ meta: withoutRuntime(photo), data: toBase64(await readPhotoBytes(photo)) });
  const { photos: _photos, ...rest } = state;
  const file: SessionFile = { format: SESSION_FILE_FORMAT, version: SESSION_FILE_VERSION, exportedAt: new Date().toISOString(), state: rest, photos };
  return new Blob([JSON.stringify(file)], { type: 'application/json' });
}

export interface ParsedSession { state: SessionState; photos: Array<{ meta: PhotoMeta; data: ArrayBuffer }> }

function hasValidSignature(mimeType: string, bytes: Uint8Array): boolean {
  if (mimeType === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mimeType === 'image/png') return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  return bytes.length > 12 && String.fromCharCode(...bytes.subarray(4, 8)) === 'ftyp';
}

/** Valida un file di sessione. Non scrive nulla; genera nuovi id per le foto. Lancia Error con messaggio leggibile. */
export function parseSessionFile(text: string): ParsedSession {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error('Il file non è un JSON valido.'); }
  if (typeof raw !== 'object' || raw === null) throw new Error('Il file non è una sessione LineaFit.');
  const file = raw as Partial<SessionFile>;
  if (file.format !== SESSION_FILE_FORMAT) throw new Error('Il file non è una sessione LineaFit.');
  if (file.version !== SESSION_FILE_VERSION) throw new Error('Versione del file di sessione non supportata.');
  if (!Array.isArray(file.photos) || file.photos.length > MAX_FILE_PHOTOS) throw new Error('Elenco delle foto non valido.');

  const idMap = new Map<string, string>();
  const slots = new Set<string>();
  const photos: ParsedSession['photos'] = [];
  for (const entry of file.photos) {
    const meta = normalizePhotoMeta(entry?.meta);
    if (!meta || typeof entry.data !== 'string') throw new Error('Una foto del file non è valida.');
    const slot = `${meta.bikeKey}-${meta.pose}-${meta.iteration}`;
    if (slots.has(slot)) throw new Error(`Il file contiene due foto per lo stesso slot (${slot}).`);
    slots.add(slot);
    if (entry.data.length * 0.75 > MAX_PHOTO_BYTES * 1.01) throw new Error(`La foto ${meta.fileName} supera il limite di 20 MB.`);
    let bytes: Uint8Array;
    try { bytes = fromBase64(entry.data); } catch { throw new Error(`Immagine corrotta nel file: ${meta.fileName}.`); }
    if (bytes.length === 0 || bytes.length > MAX_PHOTO_BYTES) throw new Error(`Dimensione non valida per ${meta.fileName}.`);
    if (!(ALLOWED_IMAGE_TYPES as readonly string[]).includes(meta.mimeType) || !hasValidSignature(meta.mimeType, bytes)) throw new Error(`Il contenuto di ${meta.fileName} non corrisponde al formato dichiarato.`);
    const freshId = newId();
    idMap.set(meta.id, freshId);
    photos.push({ meta: { ...meta, id: freshId, byteSize: bytes.length }, data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer });
  }
  const state = normalizeSessionState(file.state);
  state.iterations = state.iterations.map((item) => ({ ...item, photoIds: item.photoIds.map((id) => idMap.get(id)).filter((id): id is string => id !== undefined) }));
  return { state: { ...state, photos: photos.map((photo) => ({ ...photo.meta })) }, photos };
}

/** Sostituisce per intero la sessione `sessionId` con quella importata (un'unica transazione). */
export async function replaceSession(sessionId: string, parsed: ParsedSession): Promise<void> {
  const db = await openDb();
  const transaction = db.transaction([SESSIONS, BLOBS], 'readwrite');
  const blobs = transaction.objectStore(BLOBS);
  const existing = await result(blobs.index('bySession').getAllKeys(sessionId));
  existing.forEach((key) => blobs.delete(key));
  parsed.photos.forEach((photo) => blobs.put({ id: photo.meta.id, sessionId, mimeType: photo.meta.mimeType, data: photo.data } satisfies PhotoBlobRecord));
  transaction.objectStore(SESSIONS).put({ id: sessionId, updatedAt: new Date().toISOString(), state: parsed.state });
  await done(transaction);
}
