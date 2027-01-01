import type { BikeConfig, Facing, MarkerMap, MarkerName, MarkerPoint, MetricValue, PhotoRecord, Pose, SimulationAdjustments, Tolerances } from './types';

export interface PointMm {
  x: number;
  y: number;
}

export interface PoseMetrics {
  complete: boolean;
  missing: MarkerName[];
  points: Partial<Record<MarkerName, PointMm>>;
  values: Record<string, number>;
}

export const REQUIRED_MARKERS: MarkerName[] = ['toe', 'ankle', 'knee', 'hip', 'shoulder', 'elbow', 'wrist', 'mc', 'pedal', 'saddle', 'handlebar'];

export function nominalWheelDiameter(etrto: string): number {
  const match = etrto.trim().match(/^(\d+(?:\.\d+)?)\s*[-xX]\s*(\d+(?:\.\d+)?)/);
  if (!match) return 0;
  return Number(match[2]) + Number(match[1]) * 2;
}

/**
 * SISTEMA DI RIFERIMENTO COMUNE (misure, simulazione, ottimizzazione, report): origine nel movimento centrale (MC),
 * X positivo verso l'ANTERIORE della bici, Y positivo verso l'alto, unità mm.
 *
 * Da pixel a mm, in quest'ordine:
 *  1. scala della ruota (mm/px) → (u, v): u verso destra dell'immagine, v verso l'alto;
 *  2. verso di marcia: se la bici è rivolta a sinistra u cambia segno, così X punta sempre verso l'anteriore;
 *  3. rotazione di calibrazione, nel sistema della bici (positiva = parte anteriore più alta).
 * Per una bici rivolta a destra equivale alla formula usata prima dell'introduzione del verso.
 * Una foto specchiata (verso opposto, stessa rotazione) dà quindi le stesse coordinate.
 */
export function normalizedToMm(photo: PhotoRecord, normalizedX: number, normalizedY: number, diameterMm: number): PointMm | null {
  const mc = photo.markers.mc;
  if (!mc || !photo.calibration.wheelDiameterPx || !photo.width || !photo.height) return null;
  const scale = diameterMm / photo.calibration.wheelDiameterPx;
  const right = (normalizedX - mc.x) * photo.width * scale;
  const up = (mc.y - normalizedY) * photo.height * scale;
  const forward = photo.calibration.facing === 'left' ? -right : right;
  const radians = photo.calibration.rotationDeg * (Math.PI / 180);
  return {
    x: forward * Math.cos(radians) - up * Math.sin(radians),
    y: forward * Math.sin(radians) + up * Math.cos(radians),
  };
}

export function pointToMm(photo: PhotoRecord, marker: MarkerName, diameterMm: number): PointMm | null {
  const point = photo.markers[marker];
  return point ? normalizedToMm(photo, point.x, point.y, diameterMm) : null;
}

/**
 * Diametro (mm) con cui si calibra la scala di UNA foto, secondo la fonte scelta:
 *  - "nominale": il diametro ricavato dall'ETRTO della bici (valore approssimato);
 *  - "effettivo": il valore MISURATO inserito dall'utente (per la foto, altrimenti quello della bici). È obbligatorio:
 *    se manca si restituisce null e la foto NON è calibrata. Non si ricade mai sul nominale.
 */
export function photoDiameterMm(photo: PhotoRecord, bike: BikeConfig): number | null {
  if (photo.calibration.source === 'effective') {
    const measured = photo.calibration.effectiveDiameterMm ?? bike.effectiveDiameterMm;
    return measured !== undefined && Number.isFinite(measured) && measured > 0 ? measured : null;
  }
  return Number.isFinite(bike.nominalDiameterMm) && bike.nominalDiameterMm > 0 ? bike.nominalDiameterMm : null;
}

/** Da dove viene il diametro in uso (per mostrarlo): ETRTO, misura della foto o misura della bici. */
export function diameterSource(photo: PhotoRecord, bike: BikeConfig): 'nominal' | 'effective-photo' | 'effective-bike' | null {
  if (photoDiameterMm(photo, bike) === null) return null;
  if (photo.calibration.source === 'nominal') return 'nominal';
  return photo.calibration.effectiveDiameterMm !== undefined && photo.calibration.effectiveDiameterMm > 0 ? 'effective-photo' : 'effective-bike';
}

export function pointsToMm(photo: PhotoRecord, bike: BikeConfig): Partial<Record<MarkerName, PointMm>> {
  const diameterMm = photoDiameterMm(photo, bike);
  if (diameterMm === null) return {}; // foto non calibrata: nessuna coordinata in mm
  const output: Partial<Record<MarkerName, PointMm>> = {};
  Object.keys(photo.markers).forEach((key) => {
    const marker = key as MarkerName;
    const point = pointToMm(photo, marker, diameterMm);
    if (point) output[marker] = point;
  });
  return output;
}

/** Inversa di `pointToMm`: da (x, y) in mm nel sistema della bici alle coordinate normalizzate (0-1) della foto. Tiene conto di verso e rotazione. */
export function mmToNormalized(photo: PhotoRecord, point: PointMm, diameterMm: number): { x: number; y: number } | null {
  const mc = photo.markers.mc;
  if (!mc || !photo.calibration.wheelDiameterPx || !photo.width || !photo.height) return null;
  const scale = diameterMm / photo.calibration.wheelDiameterPx;
  const radians = photo.calibration.rotationDeg * (Math.PI / 180);
  const forward = point.x * Math.cos(radians) + point.y * Math.sin(radians);
  const up = -point.x * Math.sin(radians) + point.y * Math.cos(radians);
  const right = photo.calibration.facing === 'left' ? -forward : forward;
  return { x: mc.x + right / (photo.width * scale), y: mc.y - up / (photo.height * scale) };
}

/** Indizi sul verso di marcia dai marker (manubrio davanti alla sella, punta del piede davanti al malleolo): un voto per indizio. */
export function facingVotes(photo: PhotoRecord): Facing[] {
  const minShift = 0.01; // 1% della larghezza dell'immagine
  const votes: Facing[] = [];
  const vote = (front: MarkerPoint | undefined, back: MarkerPoint | undefined): void => {
    if (!front || !back) return;
    const shift = front.x - back.x;
    if (Math.abs(shift) >= minShift) votes.push(shift > 0 ? 'right' : 'left');
  };
  vote(photo.markers.handlebar, photo.markers.saddle);
  vote(photo.markers.toe, photo.markers.ankle);
  return votes;
}

/**
 * Suggerimento del verso di marcia (solo controllo di coerenza, non sostituisce la scelta dell'utente).
 * Null se mancano indizi o sono in conflitto.
 */
export function inferFacing(photo: PhotoRecord): Facing | null {
  const votes = facingVotes(photo);
  return votes.length > 0 && votes.every((value) => value === votes[0]) ? votes[0] : null;
}

function distance(a: PointMm | undefined, b: PointMm | undefined): number | undefined {
  if (!a || !b) return undefined;
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function angle(a: PointMm | undefined, vertex: PointMm | undefined, c: PointMm | undefined): number | undefined {
  if (!a || !vertex || !c) return undefined;
  const first = { x: a.x - vertex.x, y: a.y - vertex.y };
  const second = { x: c.x - vertex.x, y: c.y - vertex.y };
  const denominator = Math.hypot(first.x, first.y) * Math.hypot(second.x, second.y);
  if (!denominator) return undefined;
  const cosine = Math.min(1, Math.max(-1, (first.x * second.x + first.y * second.y) / denominator));
  return Math.acos(cosine) * (180 / Math.PI);
}

/** Tutte le misure geometriche, calcolate esclusivamente dalle coordinate (mm rispetto a MC). Usata per misurato e simulato. */
export function valuesFromPoints(points: Partial<Record<MarkerName, PointMm>>): Record<string, number> {
  const values: Record<string, number> = {};
  const add = (key: string, value: number | undefined): void => {
    if (value !== undefined && Number.isFinite(value)) values[key] = value;
  };
  add('kneeAngle', angle(points.hip, points.knee, points.ankle));
  add('hipAngle', angle(points.shoulder, points.hip, points.knee));
  add('ankleAngle', angle(points.knee, points.ankle, points.toe));
  add('elbowAngle', angle(points.shoulder, points.elbow, points.wrist));
  add('femurInclination', inclination(points.hip, points.knee));
  add('tibiaInclination', inclination(points.knee, points.ankle));
  add('torsoInclination', inclination(points.hip, points.shoulder));
  add('femurLength', distance(points.hip, points.knee));
  add('tibiaLength', distance(points.knee, points.ankle));
  add('footLength', distance(points.heel, points.toe));
  add('armLength', distance(points.shoulder, points.elbow));
  add('forearmLength', distance(points.elbow, points.wrist));
  add('hipX', points.hip?.x);
  add('hipY', points.hip?.y);
  add('kneeX', points.knee?.x);
  add('kneeY', points.knee?.y);
  add('ankleX', points.ankle?.x);
  add('ankleY', points.ankle?.y);
  add('shoulderX', points.shoulder?.x);
  add('shoulderY', points.shoulder?.y);
  add('mcPedal', distance(points.mc, points.pedal));
  add('saddleX', points.saddle?.x);
  add('saddleY', points.saddle?.y);
  add('handlebarX', points.handlebar?.x);
  add('handlebarY', points.handlebar?.y);
  return values;
}

export function computePoseMetrics(photo: PhotoRecord, bike: BikeConfig): PoseMetrics {
  const points = pointsToMm(photo, bike);
  const missing = REQUIRED_MARKERS.filter((marker) => !points[marker]);
  const values = valuesFromPoints(points);
  if (Number.isFinite(bike.crankLengthMm)) values.crankLength = bike.crankLengthMm;
  return { complete: missing.length === 0, missing, points, values };
}

function inclination(a: PointMm | undefined, b: PointMm | undefined): number | undefined {
  if (!a || !b) return undefined;
  return Math.atan2(b.y - a.y, b.x - a.x) * (180 / Math.PI);
}

export function getPhoto(photos: PhotoRecord[], bikeKey: 'bike1' | 'bike2', pose: Pose, iteration = 0): PhotoRecord | undefined {
  return photos.find((photo) => photo.bikeKey === bikeKey && photo.pose === pose && photo.iteration === iteration);
}

export function metricsForPose(photos: PhotoRecord[], bikes: Record<'bike1' | 'bike2', BikeConfig>, pose: Pose, iteration = 0): { bike1: PoseMetrics; bike2: PoseMetrics } {
  const photo1 = getPhoto(photos, 'bike1', pose, 0);
  const photo2 = getPhoto(photos, 'bike2', pose, iteration);
  return {
    bike1: photo1 ? computePoseMetrics(photo1, bikes.bike1) : emptyMetrics(),
    bike2: photo2 ? computePoseMetrics(photo2, bikes.bike2) : emptyMetrics(),
  };
}

function emptyMetrics(): PoseMetrics {
  return { complete: false, missing: REQUIRED_MARKERS, points: {}, values: {} };
}

const METRIC_DEFS: Array<[string, string, '°' | 'mm', 'angle' | 'coordinate' | 'distance' | 'bike']> = [
  ['kneeAngle', 'Angolo ginocchio', '°', 'angle'],
  ['hipAngle', 'Angolo anca', '°', 'angle'],
  ['ankleAngle', 'Angolo caviglia', '°', 'angle'],
  ['elbowAngle', 'Angolo gomito', '°', 'angle'],
  ['femurInclination', 'Inclinazione femore', '°', 'angle'],
  ['tibiaInclination', 'Inclinazione tibia', '°', 'angle'],
  ['torsoInclination', 'Inclinazione busto', '°', 'angle'],
  ['femurLength', 'Lunghezza apparente femore', 'mm', 'distance'],
  ['tibiaLength', 'Lunghezza apparente tibia', 'mm', 'distance'],
  ['footLength', 'Lunghezza apparente piede', 'mm', 'distance'],
  ['armLength', 'Lunghezza braccio', 'mm', 'distance'],
  ['forearmLength', 'Lunghezza avambraccio', 'mm', 'distance'],
  ['hipX', 'Anca X rispetto a MC', 'mm', 'coordinate'],
  ['hipY', 'Anca Y rispetto a MC', 'mm', 'coordinate'],
  ['kneeX', 'Ginocchio X rispetto a MC', 'mm', 'coordinate'],
  ['kneeY', 'Ginocchio Y rispetto a MC', 'mm', 'coordinate'],
  ['ankleX', 'Malleolo X rispetto a MC', 'mm', 'coordinate'],
  ['ankleY', 'Malleolo Y rispetto a MC', 'mm', 'coordinate'],
  ['shoulderX', 'Spalla X rispetto a MC', 'mm', 'coordinate'],
  ['shoulderY', 'Spalla Y rispetto a MC', 'mm', 'coordinate'],
  ['mcPedal', 'Distanza MC-pedale', 'mm', 'distance'],
  ['saddleX', 'Sella X rispetto a MC', 'mm', 'bike'],
  ['saddleY', 'Sella Y rispetto a MC', 'mm', 'bike'],
  ['handlebarX', 'Manubrio X rispetto a MC', 'mm', 'bike'],
  ['handlebarY', 'Manubrio Y rispetto a MC', 'mm', 'bike'],
  ['crankLength', 'Lunghezza pedivella', 'mm', 'bike'],
];

export function buildMetricRows(first: PoseMetrics, second: PoseMetrics, tolerance: Tolerances): MetricValue[] {
  return METRIC_DEFS.map(([key, label, unit, category]) => ({
    key,
    label,
    unit,
    category,
    bike1: first.values[key],
    bike2: second.values[key],
    tolerance: unit === '°' ? tolerance.angleDeg : tolerance.coordinateMm,
  }));
}

// ---------------------------------------------------------------------------
// Simulazione geometrica vincolata (contratto V4.0 §7)
// I dati misurati (PoseMetrics) non vengono mai modificati: la simulazione produce un oggetto
// distinto (SimulatedPose) le cui misure derivano solo dalle coordinate simulate.
// ---------------------------------------------------------------------------

export type AdjustmentField = 'saddleVertical' | 'saddleHorizontal' | 'handlebarVertical' | 'handlebarHorizontal';
export type SimulationStatus = 'ok' | 'partial' | 'infeasible' | 'unavailable';

export interface SimulationViolation {
  code: 'invalid-adjustment' | 'limit-exceeded' | 'leg-out-of-reach' | 'leg-too-folded' | 'trunk-arm-out-of-reach' | 'trunk-arm-too-close';
  part: 'adjustment' | 'lowerLimb' | 'upperBody';
  severity: 'error' | 'warning';
  message: string;
  excessMm?: number;
}

export interface SimulatedPose {
  kind: 'simulated';
  /** ok: tutto calcolato · partial: mancano marker per una parte · infeasible: configurazione impossibile · unavailable: nulla da simulare */
  status: SimulationStatus;
  points: Partial<Record<MarkerName, PointMm>>;
  values: Record<string, number>;
  violations: SimulationViolation[];
  /** Massima variazione (mm) rispetto alle lunghezze misurate dei segmenti conservati: deve essere ~0. */
  maxLengthErrorMm: number;
}

export const SIMULATION_ASSUMPTIONS: string[] = [
  'pedale, piede e malleolo restano fissi nella posa campionata',
  'anca e sella traslano insieme (rapporto bacino-sella invariato)',
  'femore, tibia, busto, braccio e avambraccio conservano la lunghezza misurata',
  'distanza spalla-polso e angolo del gomito restano quelli misurati; la mano segue il manubrio',
  'modello 2D fotografico: la nuova postura è simulata, non osservata',
];

const FIELD_LABELS: Record<AdjustmentField, string> = {
  saddleVertical: 'Sella verticale',
  saddleHorizontal: 'Sella orizzontale',
  handlebarVertical: 'Manubrio verticale',
  handlebarHorizontal: 'Manubrio orizzontale',
};
const INTERSECTION_EPSILON = 1e-9;

function dist(a: PointMm, b: PointMm): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Lato (+1/-1) su cui sta `reference` rispetto alla retta a→b: serve a conservare il verso di flessione di ginocchio e gomito. */
function sideOf(a: PointMm, b: PointMm, reference: PointMm): 1 | -1 {
  return (b.x - a.x) * (reference.y - a.y) - (b.y - a.y) * (reference.x - a.x) >= 0 ? 1 : -1;
}

type Intersection = { ok: true; point: PointMm } | { ok: false; reason: 'too-far' | 'too-close'; distanceMm: number; excessMm: number };

/** Intersezione di due circonferenze sul lato indicato. Se non esiste NON restituisce un punto approssimato: segnala l'impossibilità. */
function intersectCircles(a: PointMm, radiusA: number, b: PointMm, radiusB: number, side: 1 | -1): Intersection {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const centers = Math.hypot(dx, dy);
  if (centers > radiusA + radiusB + INTERSECTION_EPSILON) return { ok: false, reason: 'too-far', distanceMm: centers, excessMm: centers - (radiusA + radiusB) };
  if (centers < Math.abs(radiusA - radiusB) - INTERSECTION_EPSILON || centers < INTERSECTION_EPSILON) {
    return { ok: false, reason: 'too-close', distanceMm: centers, excessMm: Math.max(Math.abs(radiusA - radiusB) - centers, 1e-6) };
  }
  const along = (radiusA * radiusA - radiusB * radiusB + centers * centers) / (2 * centers);
  const height = Math.sqrt(Math.max(0, radiusA * radiusA - along * along));
  const ux = dx / centers;
  const uy = dy / centers;
  return { ok: true, point: { x: a.x + along * ux - side * height * uy, y: a.y + along * uy + side * height * ux } };
}

const PRESERVED_PAIRS: Array<[MarkerName, MarkerName]> = [
  ['hip', 'knee'], ['knee', 'ankle'], ['hip', 'shoulder'], ['shoulder', 'elbow'], ['elbow', 'wrist'], ['shoulder', 'wrist'],
  ['ankle', 'toe'], ['hip', 'saddle'], ['wrist', 'handlebar'],
];

const mm = (value: number): string => value.toFixed(1);
const signedMm = (value: number): string => `${value > 0 ? '+' : ''}${value.toFixed(1)}`;

export function simulatePose(base: PoseMetrics, adjustments: SimulationAdjustments): SimulatedPose {
  const fields = Object.keys(FIELD_LABELS) as AdjustmentField[];
  if (!fields.every((field) => Number.isFinite(adjustments[field]))) {
    return {
      kind: 'simulated', status: 'unavailable', points: {}, values: {}, maxLengthErrorMm: 0,
      violations: [{ code: 'invalid-adjustment', part: 'adjustment', severity: 'error', message: 'Le regolazioni devono essere numeri validi, in mm e con segno.' }],
    };
  }
  const violations: SimulationViolation[] = [];
  fields.forEach((field) => {
    const excess = Math.abs(adjustments[field]) - adjustments.limits[field];
    if (excess > 1e-9) {
      violations.push({ code: 'limit-exceeded', part: 'adjustment', severity: 'warning', excessMm: excess, message: `${FIELD_LABELS[field]} ${signedMm(adjustments[field])} mm supera il limite dichiarato di ±${mm(adjustments.limits[field])} mm.` });
    }
  });

  const source = base.points;
  const saddleShift = { x: adjustments.saddleHorizontal, y: adjustments.saddleVertical };
  const handlebarShift = { x: adjustments.handlebarHorizontal, y: adjustments.handlebarVertical };
  const shifted = (point: PointMm | undefined, shift: PointMm): PointMm | undefined => (point ? { x: point.x + shift.x, y: point.y + shift.y } : undefined);
  const points: Partial<Record<MarkerName, PointMm>> = {};

  // Elementi solidali al telaio nella posa campionata: MC, pedale, piede.
  (['mc', 'pedal', 'ankle', 'toe', 'heel'] as MarkerName[]).forEach((name) => { if (source[name]) points[name] = { ...source[name]! }; });
  // Traslazioni rigide: anca con la sella, polso con il manubrio.
  const saddle = shifted(source.saddle, saddleShift);
  const handlebar = shifted(source.handlebar, handlebarShift);
  const hip = shifted(source.hip, saddleShift);
  const wrist = shifted(source.wrist, handlebarShift);
  if (saddle) points.saddle = saddle;
  if (handlebar) points.handlebar = handlebar;
  if (hip) points.hip = hip;
  if (wrist) points.wrist = wrist;

  // Arto inferiore: il ginocchio è l'intersezione tra le circonferenze (anca, femore) e (caviglia, tibia).
  const lowerPossible = Boolean(source.hip && source.knee && source.ankle);
  if (lowerPossible && hip) {
    const femur = dist(source.hip!, source.knee!);
    const tibia = dist(source.knee!, source.ankle!);
    const result = intersectCircles(hip, femur, source.ankle!, tibia, sideOf(source.hip!, source.ankle!, source.knee!));
    if (result.ok) {
      points.knee = result.point;
    } else if (result.reason === 'too-far') {
      violations.push({ code: 'leg-out-of-reach', part: 'lowerLimb', severity: 'error', excessMm: result.excessMm, message: `Gamba non raggiungibile: anca-caviglia ${mm(result.distanceMm)} mm contro un massimo di ${mm(femur + tibia)} mm (femore ${mm(femur)} + tibia ${mm(tibia)}). Mancano ${mm(result.excessMm)} mm; i segmenti non vengono allungati.` });
    } else {
      violations.push({ code: 'leg-too-folded', part: 'lowerLimb', severity: 'error', excessMm: result.excessMm, message: `Gamba troppo flessa: anca-caviglia ${mm(result.distanceMm)} mm contro un minimo di ${mm(Math.abs(femur - tibia))} mm. Servono ${mm(result.excessMm)} mm in più; i segmenti non vengono accorciati.` });
    }
  }

  // Parte superiore: busto e distanza spalla-polso conservati → spalla; poi gomito con braccio e avambraccio conservati.
  const upperPossible = Boolean(source.hip && source.shoulder && source.elbow && source.wrist);
  if (upperPossible && hip && wrist) {
    const torso = dist(source.hip!, source.shoulder!);
    const shoulderWrist = dist(source.shoulder!, source.wrist!);
    const shoulderResult = intersectCircles(hip, torso, wrist, shoulderWrist, sideOf(source.hip!, source.wrist!, source.shoulder!));
    if (!shoulderResult.ok) {
      const far = shoulderResult.reason === 'too-far';
      violations.push({
        code: far ? 'trunk-arm-out-of-reach' : 'trunk-arm-too-close', part: 'upperBody', severity: 'error', excessMm: shoulderResult.excessMm,
        message: far
          ? `Busto e braccia non raggiungono il manubrio: anca-polso ${mm(shoulderResult.distanceMm)} mm contro un massimo di ${mm(torso + shoulderWrist)} mm. Mancano ${mm(shoulderResult.excessMm)} mm; busto e braccia non vengono allungati.`
          : `Manubrio troppo vicino all'anca: anca-polso ${mm(shoulderResult.distanceMm)} mm contro un minimo di ${mm(Math.abs(torso - shoulderWrist))} mm; busto e braccia non vengono accorciati.`,
      });
    } else {
      const elbowResult = intersectCircles(shoulderResult.point, dist(source.shoulder!, source.elbow!), wrist, dist(source.elbow!, source.wrist!), sideOf(source.shoulder!, source.wrist!, source.elbow!));
      if (elbowResult.ok) {
        points.shoulder = shoulderResult.point;
        points.elbow = elbowResult.point;
      } else {
        violations.push({ code: 'trunk-arm-out-of-reach', part: 'upperBody', severity: 'error', excessMm: elbowResult.excessMm, message: `Braccio non compatibile con la nuova posizione del manubrio (scarto ${mm(elbowResult.excessMm)} mm); i segmenti non vengono deformati.` });
      }
    }
  }

  const hasError = violations.some((violation) => violation.severity === 'error');
  const status: SimulationStatus = hasError ? 'infeasible' : !lowerPossible && !upperPossible ? 'unavailable' : !lowerPossible || !upperPossible ? 'partial' : 'ok';
  if (status === 'unavailable') {
    return { kind: 'simulated', status, points: {}, values: {}, violations, maxLengthErrorMm: 0 };
  }

  let maxLengthErrorMm = 0;
  PRESERVED_PAIRS.forEach(([first, second]) => {
    if (source[first] && source[second] && points[first] && points[second]) {
      maxLengthErrorMm = Math.max(maxLengthErrorMm, Math.abs(dist(points[first]!, points[second]!) - dist(source[first]!, source[second]!)));
    }
  });
  return { kind: 'simulated', status, points, values: valuesFromPoints(points), violations, maxLengthErrorMm };
}

const LOWER_LIMB_KEYS = ['kneeAngle', 'hipAngle', 'ankleAngle', 'hipX', 'hipY', 'kneeX', 'kneeY', 'ankleX', 'ankleY'];
const UPPER_BODY_KEYS = ['elbowAngle', 'shoulderX', 'shoulderY', 'handlebarX', 'handlebarY'];
const INFEASIBLE_PENALTY = 1e6;

/**
 * J = Σ w_i · ((simulato − riferimento) / tolleranza_i)² sulle due pose. Le configurazioni impossibili ricevono
 * una penalità molto alta, proporzionale all'entità dell'impossibilità, così l'ottimizzatore le evita.
 * Le misure non disponibili (marker mancanti) non vengono sostituite con valori inventati: restano fuori da J.
 */
export function objective(reference: PoseMetrics[], measured: PoseMetrics[], simulated: SimulatedPose[], tolerance: Tolerances): number {
  let total = 0;
  reference.forEach((target, index) => {
    const sample = measured[index];
    const sim = simulated[index];
    if (!sample.complete) total += 1000;
    if (!sim) return;
    if (sim.status === 'infeasible') {
      total += INFEASIBLE_PENALTY + sim.violations.reduce((sum, violation) => sum + (violation.severity === 'error' ? violation.excessMm ?? 0 : 0), 0);
      return;
    }
    const accumulate = (keys: string[], weight: number): void => {
      keys.forEach((key) => {
        if (target.values[key] === undefined || sim.values[key] === undefined) return;
        const unitTolerance = key.endsWith('Angle') ? tolerance.angleDeg : tolerance.coordinateMm;
        total += weight * ((sim.values[key] - target.values[key]) / unitTolerance) ** 2;
      });
    };
    accumulate(LOWER_LIMB_KEYS, tolerance.weights.lowerLimb);
    accumulate(UPPER_BODY_KEYS, tolerance.weights.upperLimb);
  });
  return total;
}

// ---------------------------------------------------------------------------
// Ottimizzazione deterministica
// Con il modello che conserva il busto, spalla e gomito dipendono sia dalla sella (anca) sia dal manubrio (polso):
// J non è più separabile in due problemi indipendenti. Si cerca quindi su tutte e quattro le regolazioni insieme
// (griglia grossolana → fine) e si rifinisce per blocchi, senza mai peggiorare J.
// ---------------------------------------------------------------------------

const SCORE_EPSILON = 1e-9;
const GLOBAL_HALF_POINTS = 5;
const BLOCK_HALF_POINTS = 41;
const ALL_FIELDS: AdjustmentField[] = ['saddleVertical', 'saddleHorizontal', 'handlebarVertical', 'handlebarHorizontal'];
const POLISH_BLOCKS: AdjustmentField[][] = [['saddleVertical', 'saddleHorizontal'], ['handlebarVertical', 'handlebarHorizontal']];

function clampToLimit(value: number, limit: number): number {
  return Math.max(-limit, Math.min(limit, value));
}

/**
 * Ricerca su griglia dei multipli della risoluzione entro i limiti dichiarati. Griglia piccola: esplorata per intero;
 * griglia grande: dal passo grossolano al passo 1 dimezzando attorno al migliore. A parità di J vince la regolazione più piccola.
 */
function searchGrid(
  fields: AdjustmentField[],
  start: SimulationAdjustments,
  evaluate: (candidate: SimulationAdjustments) => number,
  halfPoints: number,
): { candidate: SimulationAdjustments; score: number } {
  const resolution = start.resolution > 0 ? start.resolution : 1;
  const steps = fields.map((field) => Math.floor(start.limits[field] / resolution + 1e-9));
  let stride = 1;
  while (Math.max(...steps) / stride > halfPoints) stride *= 2;
  const toCandidate = (index: number[]): SimulationAdjustments => {
    const candidate = { ...start };
    fields.forEach((field, position) => { candidate[field] = Number((index[position] * resolution).toFixed(6)) + 0; });
    return candidate;
  };

  let center = fields.map(() => 0);
  let range = [...steps];
  let best = { score: Infinity, index: fields.map(() => 0) };
  for (;;) {
    const first = fields.map((_, position) => Math.ceil(Math.max(-steps[position], center[position] - range[position]) / stride) * stride);
    const last = fields.map((_, position) => Math.min(steps[position], center[position] + range[position]));
    if (first.every((value, position) => value <= last[position])) {
      const index = [...first];
      for (;;) {
        const score = evaluate(toCandidate(index));
        const magnitude = index.reduce((sum, value) => sum + Math.abs(value), 0);
        const bestMagnitude = best.index.reduce((sum, value) => sum + Math.abs(value), 0);
        if (score < best.score - SCORE_EPSILON || (Math.abs(score - best.score) <= SCORE_EPSILON && magnitude < bestMagnitude)) best = { score, index: [...index] };
        let position = fields.length - 1;
        while (position >= 0) {
          index[position] += stride;
          if (index[position] <= last[position]) break;
          index[position] = first[position];
          position -= 1;
        }
        if (position < 0) break;
      }
    }
    if (stride === 1) break;
    center = [...best.index];
    range = fields.map(() => stride);
    stride /= 2;
  }
  return { candidate: toCandidate(best.index), score: best.score };
}

export function optimizeAdjustments(reference: PoseMetrics[], measured: PoseMetrics[], base: SimulationAdjustments, tolerance: Tolerances): SimulationAdjustments {
  const evaluate = (candidate: SimulationAdjustments): number => objective(reference, measured, measured.map((pose) => simulatePose(pose, candidate)), tolerance);
  let best: SimulationAdjustments = { ...base };
  ALL_FIELDS.forEach((field) => { best[field] = clampToLimit(base[field], base.limits[field]); });
  let bestScore = evaluate(best);

  const global = searchGrid(ALL_FIELDS, best, evaluate, GLOBAL_HALF_POINTS);
  if (global.score < bestScore - SCORE_EPSILON) { best = global.candidate; bestScore = global.score; }

  for (let round = 0; round < 6; round += 1) {
    let improved = false;
    POLISH_BLOCKS.forEach((block) => {
      const result = searchGrid(block, best, evaluate, BLOCK_HALF_POINTS);
      if (result.score < bestScore - SCORE_EPSILON) { best = result.candidate; bestScore = result.score; improved = true; }
    });
    if (!improved) break;
  }
  return best;
}

/** Righe di confronto con la colonna simulata. Le misure simulate non disponibili restano vuote, mai sostituite dalle misurate. */
export function metricRowsWithSimulation(first: PoseMetrics, second: PoseMetrics, simulated: SimulatedPose, tolerance: Tolerances): MetricValue[] {
  return buildMetricRows(first, second, tolerance).map((row) => ({ ...row, simulated: simulated.values[row.key] }));
}
