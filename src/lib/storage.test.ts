/**
 * Test della persistenza locale. Le "foto" sono pochi byte con firma JPEG/PNG valida, usati solo per i test.
 */
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { createInitialState, newId } from './session';
import { deleteAllLocalData, deletePhotoBlob, exportSession, loadSession, parseSessionFile, putPhotoBlob, replaceSession, saveSession } from './storage';
import type { PhotoRecord, SessionState } from './types';

const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7, 6]);

function photo(bikeKey: 'bike1' | 'bike2', pose: 90 | 180, mimeType = 'image/jpeg'): PhotoRecord {
  return {
    id: newId(), bikeKey, pose, iteration: 0, fileName: `${bikeKey}-${pose}.jpg`, mimeType, byteSize: 14, width: 800, height: 600,
    calibration: { wheelDiameterPx: 640, rotationDeg: 1.5, facing: bikeKey === 'bike2' ? 'left' : 'right', source: 'nominal', note: '' },
    markers: { mc: { x: 0.4, y: 0.6, source: 'manual', updatedAt: '2026-12-15T10:00:00.000Z' }, knee: { x: 0.55, y: 0.3, source: 'estimated', confidence: 0.8, updatedAt: '' } },
    createdAt: '2026-12-15T10:00:00.000Z',
  };
}
async function seeded(sessionId: string): Promise<SessionState> {
  const first = photo('bike1', 90);
  const second = photo('bike2', 180, 'image/png');
  await putPhotoBlob(sessionId, first.id, new Blob([JPEG_BYTES], { type: 'image/jpeg' }));
  await putPhotoBlob(sessionId, second.id, new Blob([PNG_BYTES], { type: 'image/png' }));
  const state = createInitialState();
  state.title = 'Prova';
  state.consentAcknowledged = true;
  state.simulation.saddleVertical = 7;
  state.simulation.limits.saddleVertical = 25;
  state.iterations = [{ number: 1, label: 'sella +7', createdAt: '', photoIds: [second.id], notes: '' }];
  state.photos = [first, second];
  await saveSession(sessionId, state);
  return state;
}
async function bytesOf(url: string): Promise<number[]> { return Array.from(new Uint8Array(await (await fetch(url)).arrayBuffer())); }

describe('persistenza locale', () => {
  it('salva e ricarica sessione, marker, regolazioni e immagini', async () => {
    const id = newId();
    const saved = await seeded(id);
    const loaded = await loadSession(id);
    expect(loaded.missingPhotos).toBe(0);
    expect(loaded.state?.title).toBe('Prova');
    expect(loaded.state?.simulation.saddleVertical).toBe(7);
    expect(loaded.state?.photos).toHaveLength(2);
    expect(loaded.state?.photos[0].markers.knee).toEqual(saved.photos[0].markers.knee);
    expect(loaded.state?.photos[0].calibration.rotationDeg).toBe(1.5);
    expect(loaded.state?.photos.map((p) => p.calibration.facing)).toEqual(['right', 'left']); // il verso di marcia viene salvato per ciascuna foto
    expect(loaded.state?.photos[0].previewUrl).toMatch(/^blob:/);
  });

  it('restituisce null per una sessione mai salvata', async () => {
    expect((await loadSession(newId())).state).toBeNull();
  });

  it('scarta le foto senza immagine e le segnala; elimina i blob orfani', async () => {
    const id = newId();
    const state = await seeded(id);
    await deletePhotoBlob(state.photos[0].id);
    await putPhotoBlob(id, newId(), new Blob([JPEG_BYTES], { type: 'image/jpeg' })); // orfano
    const loaded = await loadSession(id);
    expect(loaded.missingPhotos).toBe(1);
    expect(loaded.state?.photos).toHaveLength(1);
    expect((await loadSession(id)).missingPhotos).toBe(1); // idempotente
  });
});

describe('esportazione e importazione', () => {
  it('round-trip: dati identici e immagini identiche byte per byte', async () => {
    const source = newId();
    await seeded(source);
    const state = (await loadSession(source)).state!;
    const file = await exportSession(state);
    const parsed = parseSessionFile(await file.text());
    const target = newId();
    await replaceSession(target, parsed);
    const imported = (await loadSession(target)).state!;
    expect(imported.title).toBe(state.title);
    expect(imported.simulation).toEqual(state.simulation);
    expect(imported.bikes).toEqual(state.bikes);
    expect(imported.tolerances).toEqual(state.tolerances);
    expect(imported.photos.map((p) => [p.bikeKey, p.pose, p.markers, p.calibration])).toEqual(state.photos.map((p) => [p.bikeKey, p.pose, p.markers, p.calibration]));
    expect(await bytesOf(imported.photos[0].previewUrl!)).toEqual(Array.from(JPEG_BYTES));
    expect(await bytesOf(imported.photos[1].previewUrl!)).toEqual(Array.from(PNG_BYTES));
    expect(imported.photos[0].id).not.toBe(state.photos[0].id); // id rigenerati
    expect(imported.iterations[0].photoIds).toEqual([imported.photos[1].id]); // riferimenti rimappati
    expect(imported.photos.map((p) => p.calibration.facing)).toEqual(['right', 'left']); // il verso sopravvive a esportazione e importazione
  });

  it('soglie dei controlli e diametro effettivo misurato di ogni foto sopravvivono a salvataggio, esportazione e importazione', async () => {
    const source = newId();
    const state = await seeded(source);
    state.checks = { ...state.checks, crankAngleWarnDeg: 11, anatomyErrorPct: 22 };
    state.photos[1] = { ...state.photos[1], calibration: { ...state.photos[1].calibration, source: 'effective', effectiveDiameterMm: 684.5 } };
    await saveSession(source, state);
    const loaded = (await loadSession(source)).state!;
    expect(loaded.checks.crankAngleWarnDeg).toBe(11);
    expect(loaded.photos[1].calibration.source).toBe('effective');
    expect(loaded.photos[1].calibration.effectiveDiameterMm).toBe(684.5);
    const target = newId();
    await replaceSession(target, parseSessionFile(await (await exportSession(loaded)).text()));
    const imported = (await loadSession(target)).state!;
    expect(imported.checks).toEqual(loaded.checks);
    expect(imported.photos[1].calibration.effectiveDiameterMm).toBe(684.5);
    expect(imported.photos[0].calibration.effectiveDiameterMm).toBeUndefined(); // niente valore inventato per l'altra foto
  });

  it("l'importazione sostituisce la sessione di destinazione senza lasciare foto vecchie", async () => {
    const source = newId();
    await seeded(source);
    const file = await exportSession((await loadSession(source)).state!);
    const target = newId();
    await seeded(target);
    await replaceSession(target, parseSessionFile(await file.text()));
    expect((await loadSession(target)).missingPhotos).toBe(0);
    expect((await loadSession(target)).state?.photos).toHaveLength(2);
  });

  it('rifiuta file non validi con un messaggio chiaro', async () => {
    const source = newId();
    await seeded(source);
    const good = JSON.parse(await (await exportSession((await loadSession(source)).state!)).text());
    const text = (mutate: (file: any) => void): string => { const copy = structuredClone(good); mutate(copy); return JSON.stringify(copy); };
    expect(() => parseSessionFile('non json')).toThrow(/JSON/);
    expect(() => parseSessionFile('{"format":"altro"}')).toThrow(/non è una sessione/);
    expect(() => parseSessionFile(text((f) => { f.version = 99; }))).toThrow(/Versione/);
    expect(() => parseSessionFile(text((f) => { f.photos[0].meta.mimeType = 'application/pdf'; }))).toThrow(/non è valida/);
    expect(() => parseSessionFile(text((f) => { f.photos[0].data = '!!!non-base64!!!'; }))).toThrow(/corrotta/);
    expect(() => parseSessionFile(text((f) => { f.photos[0].data = btoa('<script>alert(1)</script>'); }))).toThrow(/non corrisponde/);
    expect(() => parseSessionFile(text((f) => { f.photos[1].meta.bikeKey = f.photos[0].meta.bikeKey; f.photos[1].meta.pose = f.photos[0].meta.pose; }))).toThrow(/stesso slot/);
  });

  it('ripulisce valori fuori intervallo invece di accettarli', async () => {
    const source = newId();
    await seeded(source);
    const good = JSON.parse(await (await exportSession((await loadSession(source)).state!)).text());
    good.photos[0].meta.markers.hip = { x: 7, y: 0.2, source: 'manual', updatedAt: '' };
    good.photos[0].meta.markers.toe = { x: 0.2, y: 0.2, source: 'inventato', updatedAt: '' };
    good.photos[0].meta.calibration.wheelDiameterPx = -50;
    good.state.simulation.saddleVertical = 9999;
    good.state.bikes.bike1.crankLengthMm = 'molto lunga';
    const parsed = parseSessionFile(JSON.stringify(good));
    expect(parsed.state.photos[0].markers.hip).toBeUndefined();
    expect(parsed.state.photos[0].markers.toe).toBeUndefined();
    expect(parsed.state.photos[0].markers.mc).toBeDefined();
    expect(parsed.state.photos[0].calibration.wheelDiameterPx).toBe(0);
    expect(Math.abs(parsed.state.simulation.saddleVertical)).toBeLessThanOrEqual(parsed.state.simulation.limits.saddleVertical);
    expect(parsed.state.bikes.bike1.crankLengthMm).toBe(createInitialState().bikes.bike1.crankLengthMm);
  });

  it('verso di marcia: valori mancanti o non validi (sessioni precedenti) diventano "destra", "sinistra" resta tale', async () => {
    const source = newId();
    await seeded(source);
    const good = JSON.parse(await (await exportSession((await loadSession(source)).state!)).text());
    delete good.photos[0].meta.calibration.facing;       // sessione salvata prima dell'introduzione del verso
    good.photos[1].meta.calibration.facing = 'sopra';    // valore non valido
    expect(parseSessionFile(JSON.stringify(good)).state.photos.map((p) => p.calibration.facing)).toEqual(['right', 'right']);
    good.photos[1].meta.calibration.facing = 'left';
    expect(parseSessionFile(JSON.stringify(good)).state.photos[1].calibration.facing).toBe('left');
  });
});

describe('eliminazione dei dati', () => {
  it("deleteAllLocalData cancella sessioni e foto", async () => {
    const id = newId();
    await seeded(id);
    await deleteAllLocalData();
    expect((await loadSession(id)).state).toBeNull();
  });
});
