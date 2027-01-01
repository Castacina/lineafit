export const POSES = [90, 180] as const;
export type Pose = (typeof POSES)[number];
export type BikeKey = 'bike1' | 'bike2';
export type SourceKind = 'manual' | 'estimated' | 'missing';

export const MARKER_NAMES = [
  'toe',
  'heel',
  'ankle',
  'knee',
  'hip',
  'shoulder',
  'elbow',
  'wrist',
  'mc',
  'pedal',
  'saddle',
  'handlebar',
] as const;
export type MarkerName = (typeof MARKER_NAMES)[number];

export const MARKER_LABELS: Record<MarkerName, string> = {
  toe: 'Punta piede',
  heel: 'Tallone',
  ankle: 'Malleolo',
  knee: 'Ginocchio',
  hip: 'Anca',
  shoulder: 'Spalla',
  elbow: 'Gomito',
  wrist: 'Polso',
  mc: 'Centro MC',
  pedal: 'Asse pedale',
  saddle: 'Riferimento sella',
  handlebar: 'Riferimento manubrio',
};

export const MARKER_DEFINITIONS: Record<MarkerName, string> = {
  toe: 'Estremità anteriore della scarpa / asse metatarso in appoggio sul pedale.',
  heel: 'Punto posteriore più basso del tallone della scarpa (opzionale, per controllo).',
  ankle: 'Centro del malleolo laterale (esterno).',
  knee: 'Centro articolare laterale del ginocchio (condilo femorale esterno).',
  hip: 'Grande trocantere del femore (centro articolare laterale dell’anca).',
  shoulder: 'Centro articolare della spalla (acromion / testa omerale).',
  elbow: 'Epicondilo laterale del gomito.',
  wrist: 'Centro articolare del polso.',
  mc: 'Centro esatto dell’asse del movimento centrale (origine O = 0,0).',
  pedal: 'Centro dell’asse del pedale.',
  saddle: 'Punto geometrico fisso di riferimento sulla sella (es. centro scafo / bordo superiore).',
  handlebar: 'Punto di riferimento dell’impugnatura sui comandi freno.',
};

export interface MarkerPoint {
  x: number;
  y: number;
  source: SourceKind;
  confidence?: number;
  updatedAt: string;
}

export type MarkerMap = Partial<Record<MarkerName, MarkerPoint>>;

/** Direzione, nell'immagine, verso cui punta la parte anteriore della bici. */
export type Facing = 'right' | 'left';

export interface WheelCircle {
  /** Centro X in pixel dell'immagine originale. */
  cx: number;
  /** Centro Y in pixel dell'immagine originale. */
  cy: number;
  /** Raggio in pixel dell'immagine originale. */
  r: number;
  source: 'auto' | 'manual';
  confidence?: number;
  reliability?: 'high' | 'medium' | 'low';
  arcCoverage?: number;
}

export interface Calibration {
  wheelDiameterPx: number;
  wheelCircle?: WheelCircle;
  effectiveDiameterMm?: number;
  /** Rotazione di livellamento, applicata nel sistema della bici: positiva = parte anteriore più alta (uguale per entrambi i versi). */
  rotationDeg: number;
  /** Verso di marcia nella foto, scelto dall'utente. */
  facing: Facing;
  source: 'nominal' | 'effective';
  note: string;
  imageWidthPx?: number;
  imageHeightPx?: number;
}

export interface PhotoRecord {
  id: string;
  bikeKey: BikeKey;
  pose: Pose;
  iteration: number;
  fileName: string;
  mimeType: string;
  byteSize: number;
  width: number;
  height: number;
  previewUrl?: string;
  calibration: Calibration;
  markers: MarkerMap;
  createdAt: string;
}

export interface BikeConfig {
  name: string;
  type: 'corsa' | 'gravel' | 'MTB';
  etrto: string;
  crankLengthMm: number;
  nominalDiameterMm: number;
  effectiveDiameterMm?: number;
}

export interface SimulationAdjustments {
  saddleVertical: number;
  saddleHorizontal: number;
  handlebarVertical: number;
  handlebarHorizontal: number;
  resolution: number;
  limits: {
    saddleVertical: number;
    saddleHorizontal: number;
    handlebarVertical: number;
    handlebarHorizontal: number;
  };
}

export interface Tolerances {
  angleDeg: number;
  coordinateMm: number;
  qualityThreshold: number;
  weights: {
    lowerLimb: number;
    upperLimb: number;
    coordinates: number;
    handlebar: number;
  };
}

export interface VerificationIteration {
  number: number;
  label: string;
  createdAt: string;
  photoIds: string[];
  notes: string;
}

/**
 * Soglie di SEGNALAZIONE dei controlli geometrici (configurabili). Non sono tolleranze di accuratezza: servono solo a decidere
 * quando un controllo diventa avviso o errore. Per ogni coppia vale max(errore, avviso).
 */
export interface CheckTolerances {
  /** scarto angolare del vettore MC→pedale dalla direzione attesa (90°: avanti; 180°: in basso) */
  crankAngleWarnDeg: number;
  crankAngleErrorDeg: number;
  /** scarto % tra distanza MC→pedale misurata e lunghezza pedivella inserita */
  crankLengthWarnPct: number;
  crankLengthErrorPct: number;
  /** scarto % del diametro effettivo misurato rispetto al nominale */
  effectiveVsNominalWarnPct: number;
  /** scarto % del rapporto tra pedivella apparente a 90° e a 180° (stessa bici) rispetto a 1 */
  foreshorteningWarnPct: number;
  /** dispersione % della lunghezza apparente di uno stesso segmento tra le foto */
  anatomyWarnPct: number;
  anatomyErrorPct: number;
}

export const DEFAULT_CHECK_TOLERANCES: CheckTolerances = {
  crankAngleWarnDeg: 8,
  crankAngleErrorDeg: 20,
  crankLengthWarnPct: 5,
  crankLengthErrorPct: 12,
  effectiveVsNominalWarnPct: 8,
  foreshorteningWarnPct: 6,
  anatomyWarnPct: 6,
  anatomyErrorPct: 15,
};

export interface SessionState {
  title: string;
  activeStep: number;
  bikes: Record<BikeKey, BikeConfig>;
  photos: PhotoRecord[];
  simulation: SimulationAdjustments;
  tolerances: Tolerances;
  checks: CheckTolerances;
  iterations: VerificationIteration[];
  consentAcknowledged: boolean;
  savedAt?: string;
}

export interface MetricValue {
  key: string;
  label: string;
  unit: '°' | 'mm';
  category: 'angle' | 'coordinate' | 'distance' | 'bike';
  bike1?: number;
  bike2?: number;
  simulated?: number;
  tolerance: number;
}
