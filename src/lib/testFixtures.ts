/**
 * Fixture SOLO per i test (non fanno parte dell'applicazione): scene geometriche note e loro "fotografie" sintetiche.
 * La resa da scena a foto è l'inverso del procedimento dell'app, scritto indipendentemente (verità di riferimento).
 */
import type { Facing, MarkerName, PhotoRecord, Pose } from './types';

export type Mm = [number, number];
export type Scene = Partial<Record<MarkerName, Mm>>;

export interface ImageSpec { width: number; height: number; wheelDiameterPx: number; mc: { x: number; y: number } }
/** Immagine non quadrata, MC fuori centro, scala ≠ 1: nessuna coincidenza favorevole. */
export const DEFAULT_IMAGE: ImageSpec = { width: 1800, height: 1500, wheelDiameterPx: 640, mc: { x: 0.45, y: 0.8 } };

export function intersection(a: Mm, ra: number, b: Mm, rb: number): Mm {
  const dx = b[0] - a[0]; const dy = b[1] - a[1]; const d = Math.hypot(dx, dy);
  const along = (ra * ra - rb * rb + d * d) / (2 * d); const height = Math.sqrt(ra * ra - along * along);
  return [a[0] + (along * dx) / d - (height * dy) / d, a[1] + (along * dy) / d + (height * dx) / d];
}

/** Scena nel sistema della bici (X avanti, Y alto, mm, origine in MC). `hipDy`/`handlebarDx` generano una seconda bici regolata diversamente. */
export function scene(pose: Pose, hipDy = 0, handlebarDx = 0): Scene {
  const ankle: Mm = pose === 90 ? [175, 60] : [-10, -110];
  const hip: Mm = [-60, 700 + hipDy];
  const knee = intersection(hip, 420, ankle, 420);
  if (!knee.every(Number.isFinite)) throw new Error('Fixture non valida');
  return {
    hip, knee, ankle, toe: [ankle[0] + 80, ankle[1] - 20], shoulder: [180, 1100], elbow: [360 + handlebarDx / 2, 940], wrist: [430 + handlebarDx, 780],
    pedal: pose === 90 ? [172.5, 0] : [0, -172.5], saddle: [-60, 730 + hipDy], handlebar: [440 + handlebarDx, 790],
  };
}

/** Rende una scena in una fotografia (marker normalizzati). */
export function render(points: Scene, pose: Pose, facing: Facing, rotationDeg: number, image: ImageSpec = DEFAULT_IMAGE): PhotoRecord {
  const scale = 678 / image.wheelDiameterPx;
  const theta = (rotationDeg * Math.PI) / 180;
  const markers: PhotoRecord['markers'] = { mc: { ...image.mc, source: 'manual', updatedAt: '' } };
  (Object.entries(points) as Array<[MarkerName, Mm]>).forEach(([name, [x, y]]) => {
    const x0 = x * Math.cos(theta) + y * Math.sin(theta); // annulla la rotazione di calibrazione (nel sistema della bici)
    const y0 = -x * Math.sin(theta) + y * Math.cos(theta);
    const u = facing === 'right' ? x0 : -x0;               // verso destra dell'immagine
    markers[name] = { x: image.mc.x + u / (image.width * scale), y: image.mc.y - y0 / (image.height * scale), source: 'manual', updatedAt: '' };
  });
  return {
    id: `fixture-${facing}-${image.width}`, bikeKey: 'bike1', pose, iteration: 0, fileName: 'fixture', mimeType: 'image/jpeg', byteSize: 1, width: image.width, height: image.height,
    calibration: { wheelDiameterPx: image.wheelDiameterPx, rotationDeg, facing, source: 'nominal', note: '' }, markers, createdAt: '',
  };
}

/** Specchio orizzontale esatto della fotografia: x → 1 − x per ogni marker (MC compreso). Il verso si inverte, la rotazione resta. */
export function mirror(photo: PhotoRecord): PhotoRecord {
  const markers: PhotoRecord['markers'] = {};
  (Object.entries(photo.markers) as Array<[MarkerName, NonNullable<PhotoRecord['markers'][MarkerName]>]>).forEach(([name, point]) => { markers[name] = { ...point, x: 1 - point.x }; });
  return { ...photo, markers, calibration: { ...photo.calibration, facing: photo.calibration.facing === 'right' ? 'left' : 'right' } };
}
