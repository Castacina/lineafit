import { nominalWheelDiameter } from './geometry';
import { DEFAULT_CHECK_TOLERANCES, MARKER_NAMES, POSES, type BikeConfig, type Calibration, type CheckTolerances, type MarkerMap, type MarkerPoint, type PhotoRecord, type SessionState, type VerificationIteration } from './types';

export const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/heic', 'image/heif'] as const;
export const MAX_PHOTO_BYTES = 20 * 1024 * 1024;

/** UUID v4. `crypto.randomUUID` esiste solo in contesti sicuri (https/localhost): serve un'alternativa. */
export function newId(): string {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
  const bytes = new Uint8Array(16);
  cryptoApi.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function createInitialState(): SessionState {
  return {
    title: 'Sessione senza titolo',
    activeStep: 0,
    bikes: {
      bike1: { name: 'Bici 1 · riferimento', type: 'corsa', etrto: '28-622', crankLengthMm: 172.5, nominalDiameterMm: 678 },
      bike2: { name: 'Bici 2 · trasferimento', type: 'gravel', etrto: '40-622', crankLengthMm: 170, nominalDiameterMm: 702 },
    },
    photos: [],
    simulation: {
      saddleVertical: 0,
      saddleHorizontal: 0,
      handlebarVertical: 0,
      handlebarHorizontal: 0,
      resolution: 1,
      limits: { saddleVertical: 20, saddleHorizontal: 20, handlebarVertical: 20, handlebarHorizontal: 20 },
    },
    tolerances: {
      angleDeg: 3,
      coordinateMm: 5,
      qualityThreshold: 0.7,
      weights: { lowerLimb: 4, upperLimb: 1, coordinates: 3, handlebar: 1 },
    },
    iterations: [],
    checks: { ...DEFAULT_CHECK_TOLERANCES },
    consentAcknowledged: false,
  };
}

// ---- Validazione di dati letti dall'archivio o da un file importato (input non fidato) ----

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function num(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : fallback;
}
function str(value: unknown, fallback: string, maxLength: number): string {
  return typeof value === 'string' && value.trim() ? value.slice(0, maxLength) : fallback;
}

export function normalizeCalibration(raw: unknown): Calibration {
  const r = isRecord(raw) ? raw : {};
  const calibration: Calibration = {
    wheelDiameterPx: num(r.wheelDiameterPx, 0, 0, 100000),
    rotationDeg: num(r.rotationDeg, 0, -360, 360),
    facing: r.facing === 'left' ? 'left' : 'right', // le sessioni precedenti assumevano la bici rivolta a destra
    source: r.source === 'effective' ? 'effective' : 'nominal',
    note: typeof r.note === 'string' ? r.note.slice(0, 500) : '',
  };
  const effective = num(r.effectiveDiameterMm, 0, 1, 5000);
  if (effective > 0) calibration.effectiveDiameterMm = effective;
  const width = num(r.imageWidthPx, 0, 0, 100000);
  const height = num(r.imageHeightPx, 0, 0, 100000);
  if (width > 0) calibration.imageWidthPx = width;
  if (height > 0) calibration.imageHeightPx = height;
  if (isRecord(r.wheelCircle)) {
    const wc = r.wheelCircle;
    const cx = num(wc.cx, -1, 0, 100000);
    const cy = num(wc.cy, -1, 0, 100000);
    const rad = num(wc.r, 0, 1, 50000);
    if (cx >= 0 && cy >= 0 && rad > 0) {
      calibration.wheelCircle = {
        cx,
        cy,
        r: rad,
        source: wc.source === 'auto' ? 'auto' : 'manual',
        ...(num(wc.confidence, -1, 0, 1) >= 0 ? { confidence: num(wc.confidence, 0, 0, 1) } : {}),
        ...(wc.reliability === 'high' || wc.reliability === 'medium' || wc.reliability === 'low'
          ? { reliability: wc.reliability }
          : {}),
        ...(num(wc.arcCoverage, -1, 0, 1) >= 0 ? { arcCoverage: num(wc.arcCoverage, 0, 0, 1) } : {}),
      };
    }
  }
  return calibration;
}

export function normalizeMarkers(raw: unknown): MarkerMap {
  const markers: MarkerMap = {};
  if (!isRecord(raw)) return markers;
  MARKER_NAMES.forEach((name) => {
    const point = raw[name];
    if (!isRecord(point)) return;
    const { x, y } = point;
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) return;
    if (point.source !== 'manual' && point.source !== 'estimated') return;
    const clean: MarkerPoint = { x, y, source: point.source, updatedAt: typeof point.updatedAt === 'string' ? point.updatedAt.slice(0, 40) : '' };
    const confidence = num(point.confidence, -1, 0, 1);
    if (confidence >= 0) clean.confidence = confidence;
    markers[name] = clean;
  });
  return markers;
}

/** Metadati di una foto (senza l'immagine). Restituisce null se non valida. */
export function normalizePhotoMeta(raw: unknown): PhotoRecord | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id, '', 80);
  if (!id) return null;
  if (raw.bikeKey !== 'bike1' && raw.bikeKey !== 'bike2') return null;
  const pose = POSES.find((value) => value === raw.pose);
  const mimeType = ALLOWED_IMAGE_TYPES.find((value) => value === raw.mimeType);
  const iteration = num(raw.iteration, -1, 0, 999);
  if (pose === undefined || mimeType === undefined || !Number.isInteger(iteration) || iteration < 0) return null;
  return {
    id,
    bikeKey: raw.bikeKey,
    pose,
    iteration,
    fileName: str(raw.fileName, 'foto', 200),
    mimeType,
    byteSize: num(raw.byteSize, 0, 0, MAX_PHOTO_BYTES),
    width: num(raw.width, 0, 0, 100000),
    height: num(raw.height, 0, 0, 100000),
    calibration: normalizeCalibration(raw.calibration),
    markers: normalizeMarkers(raw.markers),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt.slice(0, 40) : '',
  };
}

function normalizeBike(raw: unknown, fallback: BikeConfig): BikeConfig {
  const r = isRecord(raw) ? raw : {};
  const types: BikeConfig['type'][] = ['corsa', 'gravel', 'MTB'];
  const etrto = str(r.etrto, fallback.etrto, 20);
  const bike: BikeConfig = {
    name: str(r.name, fallback.name, 80),
    type: types.includes(r.type as BikeConfig['type']) ? (r.type as BikeConfig['type']) : fallback.type,
    etrto,
    crankLengthMm: num(r.crankLengthMm, fallback.crankLengthMm, 1, 400),
    nominalDiameterMm: nominalWheelDiameter(etrto),
  };
  const effective = num(r.effectiveDiameterMm, 0, 1, 5000);
  if (effective > 0) bike.effectiveDiameterMm = effective;
  return bike;
}

function normalizeIteration(raw: unknown): VerificationIteration | null {
  if (!isRecord(raw)) return null;
  const number = num(raw.number, -1, 1, 999);
  if (!Number.isInteger(number) || number < 1) return null;
  return {
    number,
    label: typeof raw.label === 'string' ? raw.label.slice(0, 200) : '',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt.slice(0, 40) : '',
    photoIds: Array.isArray(raw.photoIds) ? raw.photoIds.filter((id): id is string => typeof id === 'string').slice(0, 20) : [],
    notes: typeof raw.notes === 'string' ? raw.notes.slice(0, 500) : '',
  };
}

function normalizeChecks(raw: unknown): CheckTolerances {
  const r = isRecord(raw) ? raw : {};
  const d = DEFAULT_CHECK_TOLERANCES;
  return {
    crankAngleWarnDeg: num(r.crankAngleWarnDeg, d.crankAngleWarnDeg, 0.1, 90),
    crankAngleErrorDeg: num(r.crankAngleErrorDeg, d.crankAngleErrorDeg, 0.1, 180),
    crankLengthWarnPct: num(r.crankLengthWarnPct, d.crankLengthWarnPct, 0.1, 100),
    crankLengthErrorPct: num(r.crankLengthErrorPct, d.crankLengthErrorPct, 0.1, 100),
    effectiveVsNominalWarnPct: num(r.effectiveVsNominalWarnPct, d.effectiveVsNominalWarnPct, 0.1, 100),
    foreshorteningWarnPct: num(r.foreshorteningWarnPct, d.foreshorteningWarnPct, 0.1, 100),
    anatomyWarnPct: num(r.anatomyWarnPct, d.anatomyWarnPct, 0.1, 100),
    anatomyErrorPct: num(r.anatomyErrorPct, d.anatomyErrorPct, 0.1, 100),
  };
}

/** Ricostruisce uno stato valido, riempiendo con i valori iniziali ciò che manca o non è valido. `photos` resta vuoto. */
export function normalizeSessionState(raw: unknown): SessionState {
  const base = createInitialState();
  const r = isRecord(raw) ? raw : {};
  const bikes = isRecord(r.bikes) ? r.bikes : {};
  const sim = isRecord(r.simulation) ? r.simulation : {};
  const limitsRaw = isRecord(sim.limits) ? sim.limits : {};
  const tol = isRecord(r.tolerances) ? r.tolerances : {};
  const weightsRaw = isRecord(tol.weights) ? tol.weights : {};
  const limits = {
    saddleVertical: num(limitsRaw.saddleVertical, base.simulation.limits.saddleVertical, 1, 1000),
    saddleHorizontal: num(limitsRaw.saddleHorizontal, base.simulation.limits.saddleHorizontal, 1, 1000),
    handlebarVertical: num(limitsRaw.handlebarVertical, base.simulation.limits.handlebarVertical, 1, 1000),
    handlebarHorizontal: num(limitsRaw.handlebarHorizontal, base.simulation.limits.handlebarHorizontal, 1, 1000),
  };
  const within = (value: unknown, limit: number): number => Math.max(-limit, Math.min(limit, num(value, 0, -1000, 1000)));
  const iterations = (Array.isArray(r.iterations) ? r.iterations : []).slice(0, 100).map(normalizeIteration).filter((item): item is VerificationIteration => item !== null);
  return {
    title: str(r.title, base.title, 120),
    activeStep: Math.floor(num(r.activeStep, 0, 0, 7)),
    bikes: { bike1: normalizeBike(bikes.bike1, base.bikes.bike1), bike2: normalizeBike(bikes.bike2, base.bikes.bike2) },
    photos: [],
    simulation: {
      saddleVertical: within(sim.saddleVertical, limits.saddleVertical),
      saddleHorizontal: within(sim.saddleHorizontal, limits.saddleHorizontal),
      handlebarVertical: within(sim.handlebarVertical, limits.handlebarVertical),
      handlebarHorizontal: within(sim.handlebarHorizontal, limits.handlebarHorizontal),
      resolution: num(sim.resolution, 1, 0.1, 10),
      limits,
    },
    tolerances: {
      angleDeg: num(tol.angleDeg, base.tolerances.angleDeg, 0.1, 90),
      coordinateMm: num(tol.coordinateMm, base.tolerances.coordinateMm, 0.1, 500),
      qualityThreshold: num(tol.qualityThreshold, base.tolerances.qualityThreshold, 0, 1),
      weights: {
        lowerLimb: num(weightsRaw.lowerLimb, base.tolerances.weights.lowerLimb, 0, 1000),
        upperLimb: num(weightsRaw.upperLimb, base.tolerances.weights.upperLimb, 0, 1000),
        coordinates: num(weightsRaw.coordinates, base.tolerances.weights.coordinates, 0, 1000),
        handlebar: num(weightsRaw.handlebar, base.tolerances.weights.handlebar, 0, 1000),
      },
    },
    iterations,
    checks: normalizeChecks(r.checks),
    consentAcknowledged: r.consentAcknowledged === true,
    ...(typeof r.savedAt === 'string' ? { savedAt: r.savedAt.slice(0, 40) } : {}),
  };
}
