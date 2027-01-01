/**
 * Controlli geometrici e indicatori di qualità (contratto V4.0 §2, §3, §11).
 *
 * Principi:
 *  - i controlli LEGGONO soltanto: non modificano mai misure, marker o calibrazioni, e non propongono correzioni automatiche
 *    (quando indicano un valore "coerente", è un'informazione, mai applicata);
 *  - ogni controllo ha uno stato esplicito: pass · warning · error · not-run (dati insufficienti), sempre con il MOTIVO specifico;
 *  - una foto è "coerente" solo se TUTTI i controlli sono stati eseguiti e superati. Se mancano dati, è "non verificabile":
 *    non viene mai presentata come geometricamente affidabile;
 *  - le soglie sono di segnalazione e configurabili: non dichiarano l'accuratezza delle misure (§11).
 * Da una singola fotografia NON sono determinabili: differenza di piano tra ruota e articolazioni, distanza e inclinazione
 * della fotocamera, distorsione ottica dell'obiettivo. Il controllo di prospettiva confronta solo le due pose della stessa bici.
 */
import { facingVotes, photoDiameterMm, pointsToMm, type PointMm } from './geometry';
import type { BikeConfig, BikeKey, CheckTolerances, MarkerName, PhotoRecord, Pose, SessionState } from './types';

export type CheckId = 'diameter' | 'scale' | 'facing' | 'crank-position' | 'crank-length' | 'perspective' | 'anatomy';
export type CheckStatus = 'pass' | 'warning' | 'error' | 'not-run';
export type QualityLevel = 'coerente' | 'con avvisi' | 'non coerente' | 'non verificabile';

export interface CheckResult {
  id: CheckId;
  label: string;
  status: CheckStatus;
  /** Motivo specifico dell'esito. */
  message: string;
  /** Per not-run: i dati che mancano per eseguire il controllo. */
  missing?: string[];
  /** Ciò che questo controllo non può stabilire. */
  limits?: string;
  /** Valori numerici usati (per test e per il report). */
  values?: Record<string, number>;
}

export interface PhotoAssessment {
  photoId: string;
  bikeKey: BikeKey;
  pose: Pose;
  level: QualityLevel;
  /** Es. "1 errore · 2 avvisi · 1 controllo non eseguibile". */
  summary: string;
  checks: CheckResult[];
  counts: { error: number; warning: number; notRun: number; pass: number };
}

export interface SegmentComparison {
  id: string;
  label: string;
  entries: Array<{ photoId: string; bikeKey: BikeKey; pose: Pose; lengthMm: number }>;
  spreadPct: number;
  status: 'pass' | 'warning' | 'error';
  flaggedPhotoIds: string[];
  message: string;
}

export interface SessionAssessment {
  photos: Record<string, PhotoAssessment>;
  segments: SegmentComparison[];
  overall: QualityLevel;
  /** Spiegazione sintetica dello stato complessivo. */
  summary: string;
}

const LABELS: Record<CheckId, string> = {
  diameter: 'Diametro ruota',
  scale: 'Scala (mm/px)',
  facing: 'Verso di marcia',
  'crank-position': 'Posizione pedivella',
  'crank-length': 'Lunghezza pedivella',
  perspective: 'Prospettiva',
  anatomy: 'Coerenza dei segmenti',
};

const PERSPECTIVE_LIMITS = 'Non determinabili da una singola fotografia: differenza di piano tra ruota e articolazioni, distanza e inclinazione della fotocamera, distorsione ottica. Questo controllo confronta soltanto le due pose della stessa bici.';
const ANATOMY_LIMITS = 'Lunghezze apparenti 2D: dipendono da scala, scorcio e posizione dei marker. Servono come controllo di coerenza, non come misure antropometriche 3D.';
const SCALE_LIMITS = 'Nessun valore di mm/px garantisce l’accuratezza: la scala è plausibile solo se la pedivella e i segmenti anatomici la confermano.';

const BIKE_NAMES: Record<BikeKey, string> = { bike1: 'Bici 1', bike2: 'Bici 2' };
const photoName = (photo: { bikeKey: BikeKey; pose: Pose }): string => `${BIKE_NAMES[photo.bikeKey]} a ${photo.pose}°`;
const fixed = (value: number, digits = 1): string => value.toFixed(digits);
const signed = (value: number, digits = 1): string => `${value > 0 ? '+' : ''}${value.toFixed(digits)}`;
const distance = (a: PointMm, b: PointMm): number => Math.hypot(a.x - b.x, a.y - b.y);

function result(id: CheckId, status: CheckStatus, message: string, extra: Partial<CheckResult> = {}): CheckResult {
  return { id, label: LABELS[id], status, message, ...extra };
}
function notRun(id: CheckId, missing: string[], what: string, extra: Partial<CheckResult> = {}): CheckResult {
  return result(id, 'not-run', `Non eseguibile: ${what}. Mancano: ${missing.join(', ')}.`, { missing, ...extra });
}

/** Per ogni coppia di soglie vale max(errore, avviso). */
const errorLimit = (warn: number, error: number): number => Math.max(warn, error);

/** Elementi che mancano perché una foto produca coordinate in mm. */
export function calibrationGaps(photo: PhotoRecord, bike: BikeConfig): string[] {
  const gaps: string[] = [];
  if (!(photo.calibration.wheelDiameterPx > 0)) gaps.push('diametro della ruota nell’immagine (px)');
  if (photoDiameterMm(photo, bike) === null) gaps.push(photo.calibration.source === 'effective' ? 'diametro effettivo misurato (mm)' : 'formato ruota (ETRTO) valido');
  if (!photo.markers.mc) gaps.push('marker MC');
  if (!(photo.width > 0 && photo.height > 0)) gaps.push('dimensioni dell’immagine');
  return gaps;
}

// ---------------------------------------------------------------------------
// Controlli per singola fotografia
// ---------------------------------------------------------------------------

export function checkDiameter(photo: PhotoRecord, bike: BikeConfig, tol: CheckTolerances): CheckResult {
  const nominal = bike.nominalDiameterMm;
  if (photo.calibration.source === 'nominal') {
    if (!(Number.isFinite(nominal) && nominal > 0)) {
      return result('diameter', 'error', `Il formato ruota «${bike.etrto || '—'}» non è valido: non si può ricavare il diametro nominale (es. 28-622 → 678 mm). La foto non è calibrata.`);
    }
    return result('diameter', 'pass', `Diametro nominale ${fixed(nominal, 0)} mm ricavato dall’ETRTO ${bike.etrto}: è un valore approssimato, non una misura della ruota.`, { values: { diameterMm: nominal } });
  }
  const measured = photo.calibration.effectiveDiameterMm ?? bike.effectiveDiameterMm;
  if (!(measured !== undefined && Number.isFinite(measured) && measured > 0)) {
    return result('diameter', 'error', 'Hai scelto «diametro effettivo» ma il valore misurato non è stato inserito: la foto non è calibrata e le misure non vengono calcolate. Inserisci il diametro misurato (mm); il diametro nominale NON viene usato al suo posto.', { missing: ['diametro effettivo misurato (mm)'] });
  }
  const origin = photo.calibration.effectiveDiameterMm !== undefined && photo.calibration.effectiveDiameterMm > 0 ? 'inserito per questa foto' : 'inserito per la bici';
  if (Number.isFinite(nominal) && nominal > 0) {
    const diffPct = ((measured - nominal) / nominal) * 100;
    if (Math.abs(diffPct) > tol.effectiveVsNominalWarnPct) {
      return result('diameter', 'warning', `Diametro effettivo ${fixed(measured, 0)} mm (${origin}) diverso dal nominale ${fixed(nominal, 0)} mm di ${signed(diffPct)}%, oltre la soglia di ${tol.effectiveVsNominalWarnPct}%. Controlla l’unità (mm, non raggio né pollici) e la misura.`, { values: { diameterMm: measured, nominalMm: nominal, diffPct } });
    }
    return result('diameter', 'pass', `Diametro effettivo misurato ${fixed(measured, 0)} mm (${origin}); scarto dal nominale ${signed(diffPct)}%.`, { values: { diameterMm: measured, nominalMm: nominal, diffPct } });
  }
  return result('diameter', 'pass', `Diametro effettivo misurato ${fixed(measured, 0)} mm (${origin}).`, { values: { diameterMm: measured } });
}

export function checkScale(photo: PhotoRecord, bike: BikeConfig, crankLength: CheckResult): CheckResult {
  const px = photo.calibration.wheelDiameterPx;
  const diameter = photoDiameterMm(photo, bike);
  const missing: string[] = [];
  if (!(px > 0)) missing.push('diametro della ruota nell’immagine (px)');
  if (diameter === null) missing.push(photo.calibration.source === 'effective' ? 'diametro effettivo misurato (mm)' : 'formato ruota (ETRTO) valido');
  if (missing.length || diameter === null) return notRun('scale', missing, 'senza diametro in pixel e in mm non c’è una scala', { limits: SCALE_LIMITS });
  const scale = diameter / px;
  const diagonal = Math.hypot(photo.width, photo.height);
  if (!Number.isFinite(scale) || scale <= 0) return result('scale', 'error', 'La scala risultante non è un numero positivo.', { limits: SCALE_LIMITS });
  if (px > diagonal) {
    return result('scale', 'error', `La ruota misura ${fixed(px, 0)} px, più della diagonale dell’intera immagine (${fixed(diagonal, 0)} px): è geometricamente impossibile. Probabile errore nel numero di pixel inserito.`, { limits: SCALE_LIMITS, values: { scaleMmPerPx: scale } });
  }
  if (px > Math.max(photo.width, photo.height)) {
    return result('scale', 'warning', `La ruota misura ${fixed(px, 0)} px, più del lato maggiore dell’immagine (${fixed(Math.max(photo.width, photo.height), 0)} px): non potrebbe comparire per intero. Verifica la misura in pixel.`, { limits: SCALE_LIMITS, values: { scaleMmPerPx: scale } });
  }
  if (crankLength.status === 'warning' || crankLength.status === 'error') {
    return result('scale', 'warning', `Scala ${fixed(scale, 3)} mm/px numericamente possibile, ma NON confermata dalla pedivella: vedi «${LABELS['crank-length']}». La causa può stare nella scala, nei marker o nella prospettiva.`, { limits: SCALE_LIMITS, values: { scaleMmPerPx: scale } });
  }
  const confirmed = crankLength.status === 'pass' ? ' È coerente con la lunghezza della pedivella.' : ' La pedivella non è verificabile: la scala non è ancora confermata da un riscontro indipendente.';
  return result('scale', 'pass', `Scala ${fixed(scale, 3)} mm/px (ruota ${fixed(px, 0)} px = ${fixed(diameter, 0)} mm); valori numericamente possibili.${confirmed}`, { limits: SCALE_LIMITS, values: { scaleMmPerPx: scale } });
}

export function checkFacing(photo: PhotoRecord): CheckResult {
  const votes = facingVotes(photo);
  const selected = photo.calibration.facing === 'right' ? 'destra' : 'sinistra';
  if (votes.length === 0) {
    const missing: string[] = [];
    if (!(photo.markers.handlebar && photo.markers.saddle) && !(photo.markers.toe && photo.markers.ankle)) missing.push('marker manubrio e sella, oppure punta e malleolo');
    return missing.length
      ? notRun('facing', missing, `senza questi marker non si può verificare il verso scelto (${selected})`)
      : result('facing', 'warning', `Gli indizi sul verso (manubrio-sella, punta-malleolo) sono troppo vicini per decidere: il verso scelto (${selected}) non è confermato dai marker.`);
  }
  const against = votes.filter((vote) => vote !== photo.calibration.facing).length;
  if (against === 0) return result('facing', 'pass', `Il verso scelto (${selected}) è confermato da ${votes.length === 1 ? 'un indizio' : 'due indizi'} dei marker.`);
  const actual = photo.calibration.facing === 'right' ? 'sinistra' : 'destra';
  if (against === votes.length && votes.length >= 2) return result('facing', 'error', `Due indizi indipendenti (manubrio davanti alla sella, punta davanti al malleolo) indicano una bici rivolta a ${actual}, ma hai scelto ${selected}: le coordinate X avrebbero il segno sbagliato.`);
  if (against === votes.length) return result('facing', 'warning', `Un indizio dei marker indica una bici rivolta a ${actual}, ma hai scelto ${selected}: controlla il verso (le coordinate X cambiano segno).`);
  return result('facing', 'warning', `Gli indizi sul verso sono in conflitto tra loro (alcuni indicano destra, altri sinistra): controlla la posizione di manubrio, sella, punta e malleolo.`);
}

const EXPECTED_CRANK: Record<Pose, { x: number; y: number; angleDeg: number; label: string }> = {
  90: { x: 1, y: 0, angleDeg: 0, label: 'orizzontale in avanti' },
  180: { x: 0, y: -1, angleDeg: -90, label: 'verticale in basso' },
};

export function checkCrankPosition(photo: PhotoRecord, bike: BikeConfig, tol: CheckTolerances): CheckResult {
  const missing = calibrationGaps(photo, bike);
  if (!photo.markers.pedal) missing.push('marker asse pedale');
  if (missing.length) return notRun('crank-position', missing, 'servono MC, asse pedale e la calibrazione per orientare il vettore MC→pedale');
  const pedal = pointsToMm(photo, bike).pedal;
  if (!pedal) return notRun('crank-position', ['coordinate del pedale'], 'il pedale non ha coordinate in mm');
  const length = Math.hypot(pedal.x, pedal.y);
  const expected = EXPECTED_CRANK[photo.pose];
  if (length < 1e-6) return result('crank-position', 'error', 'MC e asse pedale coincidono: la direzione della pedivella non è determinabile. Controlla la posizione dei due marker.');
  const measuredAngle = (Math.atan2(pedal.y, pedal.x) * 180) / Math.PI;
  const dot = (pedal.x * expected.x + pedal.y * expected.y) / length;
  const deviation = (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
  const values = { measuredAngleDeg: measuredAngle, expectedAngleDeg: expected.angleDeg, deviationDeg: deviation };
  const described = `MC→pedale punta a ${signed(measuredAngle)}° (0° = orizzontale in avanti, positivo verso l’alto) invece di ${signed(expected.angleDeg, 0)}° (${expected.label})`;
  if (deviation <= tol.crankAngleWarnDeg) {
    return result('crank-position', 'pass', `Pedivella ${expected.label}: scarto ${fixed(deviation)}° (soglia di avviso ${tol.crankAngleWarnDeg}°).`, { values });
  }
  const behind = photo.pose === 90 && pedal.x < 0 && deviation > 90;
  const causes = behind
    ? 'Il pedale risulta DIETRO a MC: il verso di marcia selezionato è probabilmente invertito.'
    : 'Possibili cause: pedivella non nella posa richiesta, rotazione di calibrazione errata, verso di marcia invertito o marker di MC/pedale spostati.';
  const status = deviation > errorLimit(tol.crankAngleWarnDeg, tol.crankAngleErrorDeg) ? 'error' : 'warning';
  return result('crank-position', status, `${described}: scarto ${fixed(deviation)}°, oltre la soglia di ${status === 'error' ? errorLimit(tol.crankAngleWarnDeg, tol.crankAngleErrorDeg) : tol.crankAngleWarnDeg}°. ${causes}`, { values });
}

export function checkCrankLength(photo: PhotoRecord, bike: BikeConfig, tol: CheckTolerances): CheckResult {
  const missing = calibrationGaps(photo, bike);
  if (!photo.markers.pedal) missing.push('marker asse pedale');
  if (!(Number.isFinite(bike.crankLengthMm) && bike.crankLengthMm > 0)) missing.push('lunghezza pedivella inserita (mm)');
  if (missing.length) return notRun('crank-length', missing, 'serve confrontare la distanza MC→pedale con la pedivella inserita');
  const pedal = pointsToMm(photo, bike).pedal;
  if (!pedal) return notRun('crank-length', ['coordinate del pedale'], 'il pedale non ha coordinate in mm');
  const measured = Math.hypot(pedal.x, pedal.y);
  const entered = bike.crankLengthMm;
  const diff = measured - entered;
  const diffPct = (Math.abs(diff) / entered) * 100;
  const diameter = photoDiameterMm(photo, bike)!;
  const implied = measured > 0 ? diameter * (entered / measured) : NaN;
  const values: Record<string, number> = { measuredMm: measured, enteredMm: entered, diffMm: diff, diffPct, ...(Number.isFinite(implied) ? { impliedDiameterMm: implied } : {}) };
  const comparison = `MC→pedale misurato ${fixed(measured)} mm contro ${fixed(entered)} mm inseriti (${signed(diff)} mm, ${fixed(diffPct)}%)`;
  if (diffPct <= tol.crankLengthWarnPct) return result('crank-length', 'pass', `${comparison}: entro la soglia di ${tol.crankLengthWarnPct}%.`, { values });
  const limit = errorLimit(tol.crankLengthWarnPct, tol.crankLengthErrorPct);
  const status = diffPct > limit ? 'error' : 'warning';
  const hint = Number.isFinite(implied) ? ` Solo a titolo informativo: se la causa fosse unicamente la scala, il diametro ruota coerente con la pedivella inserita sarebbe ≈ ${fixed(implied, 0)} mm (in uso: ${fixed(diameter, 0)} mm); nulla viene modificato.` : '';
  return result('crank-length', status, `${comparison}, oltre la soglia di ${status === 'error' ? limit : tol.crankLengthWarnPct}%. Possibili cause: scala (diametro ruota in pixel o in mm), posizione dei marker MC/pedale, scatto obliquo, lunghezza pedivella inserita.${hint}`, { values });
}

// ---------------------------------------------------------------------------
// Controlli tra più fotografie
// ---------------------------------------------------------------------------

/** Lunghezza apparente MC→pedale (mm) se la foto è calibrata e ha i marker, altrimenti null. */
function apparentCrank(photo: PhotoRecord | undefined, bike: BikeConfig): number | null {
  if (!photo || calibrationGaps(photo, bike).length || !photo.markers.pedal) return null;
  const pedal = pointsToMm(photo, bike).pedal;
  return pedal ? Math.hypot(pedal.x, pedal.y) : null;
}

/** Confronto tra la pedivella apparente a 90° (orizzontale) e a 180° (verticale) della stessa bici: rileva lo scorcio orizzontale. */
export function checkPerspective(photo: PhotoRecord, bike: BikeConfig, photo90: PhotoRecord | undefined, photo180: PhotoRecord | undefined, tol: CheckTolerances): CheckResult {
  const d90 = apparentCrank(photo90, bike);
  const d180 = apparentCrank(photo180, bike);
  if (d90 === null || d180 === null || d180 === 0) {
    const missing: string[] = [];
    if (d90 === null) missing.push('pedivella misurabile (MC, pedale, calibrazione) nella foto a 90°');
    if (d180 === null || d180 === 0) missing.push('pedivella misurabile (MC, pedale, calibrazione) nella foto a 180°');
    return notRun('perspective', missing, 'lo scorcio si rileva solo confrontando la pedivella apparente nelle due pose della stessa bici', { limits: PERSPECTIVE_LIMITS });
  }
  const ratio = d90 / d180;
  const deviationPct = Math.abs(1 - ratio) * 100;
  const values = { apparentCrank90Mm: d90, apparentCrank180Mm: d180, ratio, deviationPct };
  const summary = `pedivella apparente ${fixed(d90)} mm a 90° (orizzontale) e ${fixed(d180)} mm a 180° (verticale): rapporto ${fixed(ratio, 3)}`;
  if (deviationPct <= tol.foreshorteningWarnPct) {
    return result('perspective', 'pass', `${summary}; nessuna incoerenza oltre la soglia di ${tol.foreshorteningWarnPct}%. Questo non esclude distorsioni che il confronto non può vedere.`, { values, limits: PERSPECTIVE_LIMITS });
  }
  const yaw = ratio < 1 ? ` Se fosse l’unica causa, equivarrebbe a una fotocamera ruotata di circa ${fixed((Math.acos(ratio) * 180) / Math.PI, 0)}° rispetto al piano della bici (ipotesi, non una misura).` : '';
  return result('perspective', 'warning', `${summary}, scarto ${fixed(deviationPct)}% oltre la soglia di ${tol.foreshorteningWarnPct}%: possibile scatto obliquo (scorcio orizzontale), oppure scale o marker incoerenti tra le due pose.${yaw}`, { values, limits: PERSPECTIVE_LIMITS });
}

const SEGMENTS: Array<{ id: string; label: string; a: MarkerName; b: MarkerName }> = [
  { id: 'femur', label: 'Femore (anca-ginocchio)', a: 'hip', b: 'knee' },
  { id: 'tibia', label: 'Tibia (ginocchio-malleolo)', a: 'knee', b: 'ankle' },
  { id: 'foot', label: 'Piede (malleolo-punta)', a: 'ankle', b: 'toe' },
  { id: 'torso', label: 'Busto (anca-spalla)', a: 'hip', b: 'shoulder' },
  { id: 'upperArm', label: 'Braccio (spalla-gomito)', a: 'shoulder', b: 'elbow' },
  { id: 'forearm', label: 'Avambraccio (gomito-polso)', a: 'elbow', b: 'wrist' },
];

const median = (values: number[]): number => {
  const sorted = [...values].sort((x, y) => x - y);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

/** Confronta la lunghezza apparente di ciascun segmento tra tutte le foto calibrate in cui è misurabile. */
export function compareSegments(photos: PhotoRecord[], bikes: Record<BikeKey, BikeConfig>, tol: CheckTolerances): SegmentComparison[] {
  const points = photos.map((photo) => ({ photo, points: pointsToMm(photo, bikes[photo.bikeKey]) }));
  const comparisons: SegmentComparison[] = [];
  SEGMENTS.forEach((segment) => {
    const entries = points.flatMap(({ photo, points: p }) => (p[segment.a] && p[segment.b]
      ? [{ photoId: photo.id, bikeKey: photo.bikeKey, pose: photo.pose, lengthMm: distance(p[segment.a]!, p[segment.b]!) }]
      : []));
    if (entries.length < 2) return;
    const lengths = entries.map((entry) => entry.lengthMm);
    const mean = lengths.reduce((sum, value) => sum + value, 0) / lengths.length;
    const spreadPct = mean > 0 ? ((Math.max(...lengths) - Math.min(...lengths)) / mean) * 100 : 0;
    const status: SegmentComparison['status'] = spreadPct <= tol.anatomyWarnPct ? 'pass' : spreadPct > errorLimit(tol.anatomyWarnPct, tol.anatomyErrorPct) ? 'error' : 'warning';
    const mid = median(lengths);
    const flagged = status === 'pass' ? [] : entries.filter((entry) => Math.abs(entry.lengthMm - mid) / mid * 100 > tol.anatomyWarnPct / 2).map((entry) => entry.photoId);
    const detail = entries.map((entry) => `${photoName(entry)} ${fixed(entry.lengthMm, 0)} mm`).join(', ');
    comparisons.push({
      id: segment.id, label: segment.label, entries, spreadPct, status, flaggedPhotoIds: flagged,
      message: status === 'pass'
        ? `${segment.label}: ${detail}; dispersione ${fixed(spreadPct)}%, entro la soglia di ${tol.anatomyWarnPct}%.`
        : `${segment.label}: ${detail}; dispersione ${fixed(spreadPct)}%, oltre la soglia di ${status === 'error' ? errorLimit(tol.anatomyWarnPct, tol.anatomyErrorPct) : tol.anatomyWarnPct}%. Lo stesso atleta dovrebbe avere lunghezze apparenti simili: controlla scala e marker delle foto indicate.`,
    });
  });
  return comparisons;
}

function anatomyCheckFor(photo: PhotoRecord, bike: BikeConfig, segments: SegmentComparison[], allPhotos: PhotoRecord[], bikes: Record<BikeKey, BikeConfig>): CheckResult {
  const involved = segments.filter((segment) => segment.entries.some((entry) => entry.photoId === photo.id));
  if (involved.length === 0) {
    const gaps = calibrationGaps(photo, bike);
    const missing = gaps.length ? gaps : ['almeno un altro segmento (anca, ginocchio, malleolo, spalla…) misurabile anche in un’altra foto'];
    const others = allPhotos.filter((other) => other.id !== photo.id && calibrationGaps(other, bikes[other.bikeKey]).length === 0).length;
    return notRun('anatomy', others === 0 && !gaps.length ? ['almeno un’altra foto calibrata con gli stessi marker'] : missing, 'serve confrontare la lunghezza degli stessi segmenti tra più fotografie', { limits: ANATOMY_LIMITS });
  }
  const flagged = involved.filter((segment) => segment.flaggedPhotoIds.includes(photo.id));
  if (flagged.length === 0) {
    const noted = involved.filter((segment) => segment.status !== 'pass').length;
    return result('anatomy', 'pass', `${involved.length} segmenti confrontati con le altre foto${noted ? ` (${noted} con dispersione oltre soglia ma dovuta ad altre foto)` : ', tutti entro la soglia'}: ${involved.map((segment) => `${segment.label.split(' (')[0]} ${fixed(segment.entries.find((entry) => entry.photoId === photo.id)!.lengthMm, 0)} mm`).join(', ')}.`, { limits: ANATOMY_LIMITS });
  }
  const status = flagged.some((segment) => segment.status === 'error') ? 'error' : 'warning';
  return result('anatomy', status, flagged.map((segment) => segment.message).join(' '), { limits: ANATOMY_LIMITS });
}

// ---------------------------------------------------------------------------
// Valutazione complessiva
// ---------------------------------------------------------------------------

export function levelOf(checks: CheckResult[]): QualityLevel {
  if (checks.some((check) => check.status === 'error')) return 'non coerente';
  if (checks.some((check) => check.status === 'warning')) return 'con avvisi';
  if (checks.some((check) => check.status === 'not-run')) return 'non verificabile';
  return 'coerente';
}

function countsOf(checks: CheckResult[]): PhotoAssessment['counts'] {
  return {
    error: checks.filter((check) => check.status === 'error').length,
    warning: checks.filter((check) => check.status === 'warning').length,
    notRun: checks.filter((check) => check.status === 'not-run').length,
    pass: checks.filter((check) => check.status === 'pass').length,
  };
}

function summaryOf(counts: PhotoAssessment['counts']): string {
  const parts: string[] = [];
  if (counts.error) parts.push(`${counts.error} ${counts.error === 1 ? 'errore' : 'errori'}`);
  if (counts.warning) parts.push(`${counts.warning} ${counts.warning === 1 ? 'avviso' : 'avvisi'}`);
  if (counts.notRun) parts.push(`${counts.notRun} ${counts.notRun === 1 ? 'controllo non eseguibile' : 'controlli non eseguibili'}`);
  if (!parts.length) parts.push(`${counts.pass} controlli superati`);
  return parts.join(' · ');
}

/** Valuta una foto (iterazione 0 per default) usando anche le altre foto della sessione per prospettiva e coerenza dei segmenti. */
export function assessSession(state: SessionState, iteration = 0): SessionAssessment {
  const photos = state.photos.filter((photo) => photo.iteration === iteration);
  const segments = compareSegments(photos, state.bikes, state.checks);
  const assessments: Record<string, PhotoAssessment> = {};
  photos.forEach((photo) => {
    const bike = state.bikes[photo.bikeKey];
    const sameBike = (pose: Pose): PhotoRecord | undefined => photos.find((other) => other.bikeKey === photo.bikeKey && other.pose === pose);
    const crankLength = checkCrankLength(photo, bike, state.checks);
    const checks: CheckResult[] = [
      checkDiameter(photo, bike, state.checks),
      checkScale(photo, bike, crankLength),
      checkFacing(photo),
      checkCrankPosition(photo, bike, state.checks),
      crankLength,
      checkPerspective(photo, bike, sameBike(90), sameBike(180), state.checks),
      anatomyCheckFor(photo, bike, segments, photos, state.bikes),
    ];
    const counts = countsOf(checks);
    assessments[photo.id] = { photoId: photo.id, bikeKey: photo.bikeKey, pose: photo.pose, level: levelOf(checks), summary: summaryOf(counts), checks, counts };
  });

  const expected = (['bike1', 'bike2'] as BikeKey[]).flatMap((bikeKey) => ([90, 180] as Pose[]).map((pose) => ({ bikeKey, pose })));
  const absent = expected.filter((slot) => !photos.some((photo) => photo.bikeKey === slot.bikeKey && photo.pose === slot.pose));
  const levels = Object.values(assessments).map((assessment) => assessment.level);
  let overall: QualityLevel;
  if (levels.includes('non coerente')) overall = 'non coerente';
  else if (levels.includes('con avvisi')) overall = 'con avvisi';
  else if (levels.includes('non verificabile') || absent.length > 0 || levels.length === 0) overall = 'non verificabile';
  else overall = 'coerente';

  const errors = Object.values(assessments).filter((a) => a.level === 'non coerente').map((a) => photoName(a));
  const warnings = Object.values(assessments).filter((a) => a.level === 'con avvisi').map((a) => photoName(a));
  const unverifiable = Object.values(assessments).filter((a) => a.level === 'non verificabile').map((a) => photoName(a));
  const summaryParts: string[] = [];
  if (errors.length) summaryParts.push(`errori in: ${errors.join(', ')}`);
  if (warnings.length) summaryParts.push(`avvisi in: ${warnings.join(', ')}`);
  if (unverifiable.length) summaryParts.push(`controlli non eseguibili per dati mancanti in: ${unverifiable.join(', ')}`);
  if (absent.length) summaryParts.push(`foto mancanti: ${absent.map(photoName).join(', ')}`);
  return {
    photos: assessments,
    segments,
    overall,
    summary: summaryParts.length ? summaryParts.join(' · ') : 'tutti i controlli eseguiti sono stati superati (non è una garanzia di accuratezza)',
  };
}

/** Testo da mostrare accanto al livello di qualità. */
export function levelDescription(level: QualityLevel): string {
  switch (level) {
    case 'coerente': return 'Tutti i controlli eseguiti sono superati. Non è una misura di accuratezza.';
    case 'con avvisi': return 'Almeno un controllo segnala un possibile problema.';
    case 'non coerente': return 'Almeno un controllo ha rilevato un’incoerenza geometrica.';
    default: return 'Mancano dati per eseguire alcuni controlli: la foto non è presentata come geometricamente affidabile.';
  }
}

