/**
 * Sovrapposizione geometricamente corretta di Bici 1 e Bici 2 (contratto V4.0 §6).
 *
 * Tutto avviene nel sistema di riferimento comune: origine nel movimento centrale (MC), X avanti, Y in alto, mm.
 *  - ogni fotografia è posizionata con la PROPRIA calibrazione (scala mm/px, verso di marcia, rotazione) tramite una matrice affine
 *    derivata da `normalizedToMm`, la stessa funzione che dà le coordinate dei marker → foto e marker coincidono per costruzione;
 *  - la scala di visualizzazione è unica (px per mm): due foto scattate a distanze diverse risultano alla stessa scala fisica;
 *  - la scena è calcolata da funzioni pure; `drawOverlayScene` la disegna. Anteprima e PNG usano ESATTAMENTE lo stesso codice.
 * Misurato e simulato restano distinti: la simulazione è sempre tratteggiata, con marker vuoti, e mai mescolata alle misure.
 */
import { computePoseMetrics, normalizedToMm, photoDiameterMm, pointsToMm, simulatePose, type PointMm, type SimulatedPose } from './geometry';
import type { BikeConfig, BikeKey, MarkerName, PhotoRecord, Pose, SimulationAdjustments } from './types';

export const BIKE1_COLOR = '#256fa9';
export const BIKE2_COLOR = '#db6b26';
export const REFERENCE_FRAME_NOTE = 'Origine nel movimento centrale (MC) · X positivo verso l’anteriore · Y positivo verso l’alto · scala comune in mm';

export type OverlayView = 'both' | 'bike1' | 'bike2' | 'simulated';

export interface OverlayOptions {
  view: OverlayView;
  showPhotos: boolean;
  showMarkers: boolean;
  showSkeletons: boolean;
  lowerLimbOnly: boolean;
  /** 0-1 */
  opacity1: number;
  /** 0-1 */
  opacity2: number;
}

export const DEFAULT_OVERLAY_OPTIONS: OverlayOptions = {
  view: 'both', showPhotos: true, showMarkers: true, showSkeletons: true, lowerLimbOnly: false, opacity1: 0.5, opacity2: 0.5,
};

/** Matrice affine nel formato canvas/CSS: x' = a·x + c·y + e ; y' = b·x + d·y + f. */
export type Matrix = [number, number, number, number, number, number];
export interface Pt { x: number; y: number }

export interface ViewTransform {
  width: number;
  height: number;
  /** pixel di visualizzazione per mm */
  k: number;
  /** punto (mm) al centro dell'area */
  centerX: number;
  centerY: number;
}

export function mmToDisplay(view: ViewTransform, point: PointMm): Pt {
  return { x: view.width / 2 + (point.x - view.centerX) * view.k, y: view.height / 2 - (point.y - view.centerY) * view.k };
}

export function applyMatrix(matrix: Matrix, x: number, y: number): Pt {
  return { x: matrix[0] * x + matrix[2] * y + matrix[4], y: matrix[1] * x + matrix[3] * y + matrix[5] };
}

/**
 * Matrice che porta i pixel dell'immagine originale alle coordinate di visualizzazione.
 * Ricavata valutando `normalizedToMm` in tre punti: ogni effetto della calibrazione (scala, verso, rotazione) è incluso.
 */
export function photoMatrix(photo: PhotoRecord, diameterMm: number, view: ViewTransform): Matrix | null {
  const origin = normalizedToMm(photo, 0, 0, diameterMm);
  const stepX = normalizedToMm(photo, 1 / photo.width, 0, diameterMm);
  const stepY = normalizedToMm(photo, 0, 1 / photo.height, diameterMm);
  if (!origin || !stepX || !stepY) return null;
  const p0 = mmToDisplay(view, origin);
  const px = mmToDisplay(view, stepX);
  const py = mmToDisplay(view, stepY);
  return [px.x - p0.x, px.y - p0.y, py.x - p0.x, py.y - p0.y, p0.x, p0.y];
}

export interface Bounds { minX: number; maxX: number; minY: number; maxY: number }

/** Inquadratura: scala unica che contiene i limiti (con margine), centrata su di essi. */
export function fitView(bounds: Bounds | null, width: number, height: number): ViewTransform {
  const box = bounds ?? { minX: -500, maxX: 500, minY: -250, maxY: 950 };
  const spanX = Math.max(box.maxX - box.minX, 300);
  const spanY = Math.max(box.maxY - box.minY, 300);
  const margin = 0.14;
  const k = Math.min(width / (spanX * (1 + 2 * margin)), height / (spanY * (1 + 2 * margin)));
  return { width, height, k, centerX: (box.minX + box.maxX) / 2, centerY: (box.minY + box.maxY) / 2 };
}

const FULL_CHAINS: MarkerName[][] = [['shoulder', 'hip', 'knee', 'ankle', 'toe'], ['shoulder', 'elbow', 'wrist'], ['mc', 'pedal'], ['saddle', 'handlebar']];
const LOWER_CHAINS: MarkerName[][] = [['hip', 'knee', 'ankle', 'toe'], ['mc', 'pedal'], ['heel', 'toe']];
const LOWER_MARKERS: ReadonlySet<MarkerName> = new Set<MarkerName>(['mc', 'pedal', 'hip', 'knee', 'ankle', 'toe', 'heel', 'saddle']);

export type ShapeState = 'bike1-measured' | 'bike2-measured' | 'bike2-simulated';

export interface SceneShape {
  state: ShapeState;
  color: string;
  dashed: boolean;
  segments: Array<{ from: MarkerName; to: MarkerName; a: Pt; b: Pt }>;
  markers: Array<{ name: MarkerName; x: number; y: number }>;
}

export interface ScenePhoto {
  bike: BikeKey;
  photoId: string;
  matrix: Matrix;
  width: number;
  height: number;
  alpha: number;
  color: string;
  /** angoli della foto in coordinate di visualizzazione */
  corners: Pt[];
}

export interface OverlayScene {
  width: number;
  height: number;
  view: ViewTransform;
  /** posizione di MC (0, 0) a schermo: comune a entrambe le foto */
  origin: Pt;
  photos: ScenePhoto[];
  shapes: SceneShape[];
  label: { text: string; tone: 'ok' | 'sim' | 'warn' };
  scaleBar: { mm: number; px: number };
  notes: string[];
  simulated: SimulatedPose | null;
}

export interface OverlayInput {
  photo1?: PhotoRecord;
  photo2?: PhotoRecord;
  bike1: BikeConfig;
  bike2: BikeConfig;
  simulation: SimulationAdjustments;
  options: OverlayOptions;
  width: number;
  height: number;
  /** Foto che il browser non riesce a decodificare (es. HEIC): vengono segnalate nella scena. */
  undecodable?: BikeKey[];
}

function boundsOf(points: PointMm[]): Bounds | null {
  if (!points.length) return null;
  return {
    minX: Math.min(...points.map((point) => point.x)),
    maxX: Math.max(...points.map((point) => point.x)),
    minY: Math.min(...points.map((point) => point.y)),
    maxY: Math.max(...points.map((point) => point.y)),
  };
}

function buildShape(state: ShapeState, color: string, dashed: boolean, points: Partial<Record<MarkerName, PointMm>>, view: ViewTransform, options: OverlayOptions): SceneShape {
  const chains = options.lowerLimbOnly ? LOWER_CHAINS : FULL_CHAINS;
  const allowed = (name: MarkerName): boolean => !options.lowerLimbOnly || LOWER_MARKERS.has(name);
  const display = (name: MarkerName): Pt | null => (points[name] && allowed(name) ? mmToDisplay(view, points[name]!) : null);
  const segments: SceneShape['segments'] = [];
  if (options.showSkeletons) {
    chains.forEach((chain) => chain.slice(1).forEach((to, index) => {
      const from = chain[index];
      const a = display(from);
      const b = display(to);
      if (a && b) segments.push({ from, to, a, b }); // nessun collegamento attraverso un punto mancante
    }));
  }
  const markers: SceneShape['markers'] = [];
  if (options.showMarkers) {
    (Object.keys(points) as MarkerName[]).forEach((name) => {
      const position = name === 'mc' ? null : display(name); // MC è l'origine comune, già segnata dal mirino
      if (position) markers.push({ name, x: position.x, y: position.y });
    });
  }
  return { state, color, dashed, segments, markers };
}

function pickScaleBar(view: ViewTransform): { mm: number; px: number } {
  const options = [20, 50, 100, 200, 500];
  const fitting = options.filter((mm) => mm * view.k <= view.width * 0.28);
  const mm = fitting.length ? fitting[fitting.length - 1] : options[0];
  return { mm, px: mm * view.k };
}

export function buildOverlayScene(input: OverlayInput): OverlayScene {
  const { photo1, photo2, bike1, bike2, simulation, options, width, height, undecodable = [] } = input;
  const notes: string[] = [];
  const measured1 = photo1 ? pointsToMm(photo1, bike1) : {};
  const measured2 = photo2 ? pointsToMm(photo2, bike2) : {};
  const simulated = photo2 ? simulatePose(computePoseMetrics(photo2, bike2), simulation) : null;
  const simulatedUsable = simulated !== null && simulated.status !== 'unavailable';

  // Inquadratura stabile: dipende solo dalle MISURE di entrambe le bici, non dai controlli di visibilità né dalle regolazioni
  // simulate (altrimenti muovendo uno slider si sposterebbero anche gli scheletri misurati).
  const inFrame = (name: MarkerName): boolean => !options.lowerLimbOnly || LOWER_MARKERS.has(name);
  const framed: PointMm[] = [{ x: 0, y: 0 }];
  [measured1, measured2].forEach((points) => {
    (Object.entries(points) as Array<[MarkerName, PointMm]>).forEach(([name, point]) => { if (inFrame(name)) framed.push(point); });
  });
  const view = fitView(boundsOf(framed), width, height);

  const showBike1 = options.view === 'both' || options.view === 'bike1' || options.view === 'simulated';
  const photoBikes: BikeKey[] = options.view === 'both' ? ['bike1', 'bike2'] : options.view === 'bike1' ? ['bike1'] : ['bike2'];

  const photos: ScenePhoto[] = [];
  if (options.showPhotos) {
    photoBikes.forEach((bikeKey) => {
      const photo = bikeKey === 'bike1' ? photo1 : photo2;
      const bike = bikeKey === 'bike1' ? bike1 : bike2;
      const alpha = bikeKey === 'bike1' ? options.opacity1 : options.opacity2;
      if (!photo) { notes.push(`Foto ${bikeKey === 'bike1' ? 'Bici 1' : 'Bici 2'} non caricata`); return; }
      const diameterMm = photoDiameterMm(photo, bike);
      const matrix = diameterMm === null ? null : photoMatrix(photo, diameterMm, view);
      if (!matrix) { notes.push(`${bikeKey === 'bike1' ? 'Bici 1' : 'Bici 2'}: servono diametro ruota (px), diametro in mm${photo.calibration.source === 'effective' ? ' effettivo (obbligatorio)' : ''} e MC per posizionare la foto`); return; }
      if (undecodable.includes(bikeKey)) notes.push(`${bikeKey === 'bike1' ? 'Bici 1' : 'Bici 2'}: anteprima non disponibile (formato non supportato dal browser)`);
      if (alpha <= 0) return;
      const corners = ([[0, 0], [photo.width, 0], [photo.width, photo.height], [0, photo.height]] as Array<[number, number]>).map(([x, y]) => applyMatrix(matrix, x, y));
      photos.push({ bike: bikeKey, photoId: photo.id, matrix, width: photo.width, height: photo.height, alpha, color: bikeKey === 'bike1' ? BIKE1_COLOR : BIKE2_COLOR, corners });
    });
  }

  const shapes: SceneShape[] = [];
  if (showBike1 && photo1) shapes.push(buildShape('bike1-measured', BIKE1_COLOR, false, measured1, view, options));
  if (options.view === 'both' || options.view === 'bike2') { if (photo2) shapes.push(buildShape('bike2-measured', BIKE2_COLOR, false, measured2, view, options)); }
  if (options.view === 'simulated' && simulatedUsable) shapes.push(buildShape('bike2-simulated', BIKE2_COLOR, true, simulated.points, view, options));

  let label: OverlayScene['label'];
  if (options.view === 'simulated') {
    label = !simulated || simulated.status === 'unavailable' ? { text: 'Simulazione non disponibile: marker mancanti', tone: 'warn' }
      : simulated.status === 'infeasible' ? { text: 'Bici 2 simulata · configurazione non realizzabile', tone: 'warn' }
      : simulated.status === 'partial' ? { text: 'Bici 2 simulata · parziale (marker mancanti)', tone: 'sim' }
      : { text: 'Bici 2 simulata · non è una misura', tone: 'sim' };
  } else {
    label = { text: options.view === 'both' ? 'Sovrapposizione misurata' : options.view === 'bike1' ? 'Bici 1 · misurata' : 'Bici 2 · misurata', tone: 'ok' };
  }

  return { width, height, view, origin: mmToDisplay(view, { x: 0, y: 0 }), photos, shapes, label, scaleBar: pickScaleBar(view), notes, simulated };
}

// ---------------------------------------------------------------------------
// Disegno (identico per anteprima e PNG)
// ---------------------------------------------------------------------------

export type OverlayImages = Record<string, CanvasImageSource | undefined>;

const FONT = '600 12px "DM Sans", system-ui, -apple-system, "Segoe UI", sans-serif';
const BACKGROUND = '#e9eff0';

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Disegna la scena in unità logiche (0..width, 0..height). Chi chiama imposta l'eventuale fattore di scala dei pixel. */
export function drawOverlayScene(ctx: CanvasRenderingContext2D, scene: OverlayScene, images: OverlayImages): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, scene.width, scene.height);
  ctx.clip();
  ctx.fillStyle = BACKGROUND;
  ctx.fillRect(0, 0, scene.width, scene.height);

  // 1) Fotografie, ciascuna con la propria matrice, in moltiplicazione come nell'anteprima originale.
  scene.photos.forEach((photo) => {
    const image = images[photo.photoId];
    if (!image) return;
    ctx.save();
    ctx.globalAlpha = photo.alpha;
    ctx.globalCompositeOperation = 'multiply';
    ctx.transform(...photo.matrix);
    ctx.drawImage(image, 0, 0, photo.width, photo.height);
    ctx.restore();
  });
  // Cornice di ogni foto nel colore della bici: mostra l'estensione reale dopo scala, verso e rotazione.
  scene.photos.forEach((photo) => {
    ctx.save();
    ctx.globalAlpha = 0.55;
    ctx.strokeStyle = photo.color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    photo.corners.forEach((corner, index) => (index === 0 ? ctx.moveTo(corner.x, corner.y) : ctx.lineTo(corner.x, corner.y)));
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
  });

  // 2) Mirino su MC: origine comune.
  ctx.save();
  ctx.strokeStyle = '#10283f';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(scene.origin.x - 11, scene.origin.y);
  ctx.lineTo(scene.origin.x + 11, scene.origin.y);
  ctx.moveTo(scene.origin.x, scene.origin.y - 11);
  ctx.lineTo(scene.origin.x, scene.origin.y + 11);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(scene.origin.x, scene.origin.y, 6, 0, Math.PI * 2);
  ctx.stroke();
  ctx.font = FONT;
  ctx.fillStyle = '#10283f';
  ctx.fillText('MC', scene.origin.x + 9, scene.origin.y - 8);
  ctx.restore();

  // 3) Scheletri e 4) marker.
  scene.shapes.forEach((shape) => {
    ctx.save();
    ctx.strokeStyle = shape.color;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.setLineDash(shape.dashed ? [8, 5] : []);
    shape.segments.forEach((segment) => {
      ctx.beginPath();
      ctx.moveTo(segment.a.x, segment.a.y);
      ctx.lineTo(segment.b.x, segment.b.y);
      ctx.stroke();
    });
    ctx.setLineDash([]);
    shape.markers.forEach((marker) => {
      ctx.beginPath();
      ctx.arc(marker.x, marker.y, 4.5, 0, Math.PI * 2);
      if (shape.dashed) { ctx.fillStyle = '#ffffff'; ctx.fill(); ctx.lineWidth = 2; ctx.stroke(); } // simulato: marker vuoto
      else { ctx.fillStyle = shape.color; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = '#ffffff'; ctx.stroke(); ctx.strokeStyle = shape.color; }
    });
    ctx.restore();
  });

  // 5) Etichetta di stato: misurato / simulato.
  ctx.save();
  ctx.font = '700 12px "DM Sans", system-ui, sans-serif';
  const labelWidth = ctx.measureText(scene.label.text).width + 20;
  const tones = { ok: ['#e8eff5', '#10283f', '#c8d6e2'], sim: ['#fdf1e8', BIKE2_COLOR, '#f1c9aa'], warn: ['#fbeceb', '#b3261e', '#edc1bd'] } as const;
  const [fill, text, border] = tones[scene.label.tone];
  roundedRect(ctx, 12, 12, labelWidth, 26, 7);
  ctx.fillStyle = fill; ctx.fill(); ctx.strokeStyle = border; ctx.lineWidth = 1; ctx.stroke();
  ctx.fillStyle = text;
  ctx.fillText(scene.label.text, 22, 29);
  ctx.restore();

  // 6) Barra della scala (comune a tutte le foto) e legenda.
  ctx.save();
  ctx.font = FONT;
  ctx.strokeStyle = '#10283f'; ctx.fillStyle = '#10283f'; ctx.lineWidth = 2;
  const barY = scene.height - 18;
  ctx.beginPath();
  ctx.moveTo(14, barY); ctx.lineTo(14 + scene.scaleBar.px, barY);
  ctx.moveTo(14, barY - 5); ctx.lineTo(14, barY + 5);
  ctx.moveTo(14 + scene.scaleBar.px, barY - 5); ctx.lineTo(14 + scene.scaleBar.px, barY + 5);
  ctx.stroke();
  ctx.fillText(`${scene.scaleBar.mm} mm`, 14, barY - 9);
  ctx.textAlign = 'right';
  let lineY = scene.height - 14;
  [...scene.notes].reverse().forEach((note) => { ctx.fillStyle = '#b3261e'; ctx.fillText(note, scene.width - 14, lineY); lineY -= 16; });
  const legend: Array<[string, string, boolean]> = [];
  if (scene.shapes.some((shape) => shape.state === 'bike1-measured')) legend.push(['Bici 1 · misurata', BIKE1_COLOR, false]);
  if (scene.shapes.some((shape) => shape.state === 'bike2-measured')) legend.push(['Bici 2 · misurata', BIKE2_COLOR, false]);
  if (scene.shapes.some((shape) => shape.state === 'bike2-simulated')) legend.push(['Bici 2 · simulata', BIKE2_COLOR, true]);
  [...legend].reverse().forEach(([name, color, dashed]) => {
    ctx.fillStyle = '#10283f';
    ctx.fillText(name, scene.width - 14, lineY);
    const textWidth = ctx.measureText(name).width;
    ctx.strokeStyle = color; ctx.lineWidth = 3; ctx.setLineDash(dashed ? [5, 3] : []);
    ctx.beginPath(); ctx.moveTo(scene.width - 14 - textWidth - 30, lineY - 4); ctx.lineTo(scene.width - 14 - textWidth - 8, lineY - 4); ctx.stroke();
    ctx.setLineDash([]);
    lineY -= 16;
  });
  ctx.restore();

  ctx.restore();
}

// ---------------------------------------------------------------------------
// Esportazione PNG: la sovrapposizione identica all'anteprima + una fascia di didascalia sotto
// ---------------------------------------------------------------------------

export interface CanvasLike {
  width: number;
  height: number;
  getContext(contextId: '2d'): CanvasRenderingContext2D | null;
}
export type CanvasFactory = (width: number, height: number) => CanvasLike;

const CAPTION_LINE = 16;

export function captionBandHeight(lines: string[]): number {
  return lines.length ? lines.length * CAPTION_LINE + 18 : 0;
}

/** Testo della didascalia: data, posa, stato misurato/simulato e parametri di calibrazione di ciascuna foto. */
export function buildCaptionLines(input: { pose: Pose; scene: OverlayScene; photo1?: PhotoRecord; photo2?: PhotoRecord; bike1: BikeConfig; bike2: BikeConfig; date: Date }): string[] {
  const { pose, scene, photo1, photo2, bike1, bike2, date } = input;
  const describe = (name: string, photo: PhotoRecord | undefined, bike: BikeConfig): string => {
    if (!photo) return `${name}: foto non caricata`;
    const diameter = photoDiameterMm(photo, bike);
    const scale = photo.calibration.wheelDiameterPx > 0 && diameter !== null ? `${(diameter / photo.calibration.wheelDiameterPx).toFixed(3)} mm/px (${photo.calibration.source === 'effective' ? 'diametro effettivo misurato' : 'diametro nominale'})` : 'scala non calibrata';
    return `${name}: verso ${photo.calibration.facing === 'right' ? 'destra' : 'sinistra'}, rotazione ${photo.calibration.rotationDeg}°, ${scale}`;
  };
  return [
    `LineaFit · Sovrapposizione posa ${pose}° · ${scene.label.text} · ${date.toLocaleDateString('it-IT')}`,
    `${describe('Bici 1 (blu)', photo1, bike1)}  |  ${describe('Bici 2 (arancione)', photo2, bike2)}`,
    `${REFERENCE_FRAME_NOTE}.${scene.shapes.some((shape) => shape.dashed) ? ' La posizione simulata non è un dato osservato.' : ''}`,
  ];
}

/** Compone l'esportazione: in alto la scena IDENTICA all'anteprima (stessa funzione di disegno), sotto la didascalia. */
export function exportOverlayCanvas(factory: CanvasFactory, scene: OverlayScene, images: OverlayImages, captionLines: string[], pixelScale: number): CanvasLike {
  const band = captionBandHeight(captionLines);
  const canvas = factory(Math.round(scene.width * pixelScale), Math.round((scene.height + band) * pixelScale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D non disponibile');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.scale(pixelScale, pixelScale);
  drawOverlayScene(ctx, scene, images);
  if (band > 0) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, scene.height, scene.width, band);
    ctx.font = '500 11px "DM Sans", system-ui, sans-serif';
    ctx.fillStyle = '#334455';
    captionLines.forEach((line, index) => ctx.fillText(line, 12, scene.height + 18 + index * CAPTION_LINE));
  }
  ctx.restore();
  return canvas;
}
