/**
 * Test della libreria geometrica (contratto V4.0 §12 T01-T06, T09 "geometrie note").
 *
 * ATTENZIONE: le fixture sono geometrie costruite a mano, usate SOLO per verificare il codice.
 * Non sono dati dell'applicazione e non vengono mai mostrate all'utente.
 * Convenzione: foto 1000x1000 px, ruota 678 px = 678 mm  =>  1 mm/px esatto.
 */
import { describe, expect, it } from 'vitest';
import {
  computePoseMetrics, metricRowsWithSimulation, mmToNormalized, objective, optimizeAdjustments, pointToMm, simulatePose, valuesFromPoints,
  type PoseMetrics, type SimulatedPose,
} from './geometry';
import type { BikeConfig, MarkerName, PhotoRecord, Pose, SimulationAdjustments, Tolerances } from './types';

const SIZE = 1000;
const POSES: Pose[] = [90, 180];
const bike: BikeConfig = { name: 'fixture', type: 'corsa', etrto: '28-622', crankLengthMm: 172.5, nominalDiameterMm: 678 };
const tolerances: Tolerances = { angleDeg: 3, coordinateMm: 5, qualityThreshold: 0.7, weights: { lowerLimb: 4, upperLimb: 1, coordinates: 3, handlebar: 1 } };
const noAdjustment: SimulationAdjustments = {
  saddleVertical: 0, saddleHorizontal: 0, handlebarVertical: 0, handlebarHorizontal: 0, resolution: 1,
  limits: { saddleVertical: 20, saddleHorizontal: 20, handlebarVertical: 20, handlebarHorizontal: 20 },
};
const adjust = (patch: Partial<SimulationAdjustments>, limit = 20): SimulationAdjustments => ({
  ...noAdjustment, ...patch, limits: { saddleVertical: limit, saddleHorizontal: limit, handlebarVertical: limit, handlebarHorizontal: limit },
});

type Mm = [number, number];

/** Foto sintetica a partire da coordinate in mm rispetto a MC (X avanti, Y alto). */
function photoFromMm(pose: Pose, points: Partial<Record<MarkerName, Mm>>, rotationDeg = 0): PhotoRecord {
  const markers: PhotoRecord['markers'] = { mc: { x: 0.5, y: 0.5, source: 'manual', updatedAt: '' } };
  (Object.entries(points) as Array<[MarkerName, Mm]>).forEach(([name, [x, y]]) => {
    markers[name] = { x: 0.5 + x / SIZE, y: 0.5 - y / SIZE, source: 'manual', updatedAt: '' };
  });
  return {
    id: 'fixture', bikeKey: 'bike1', pose, iteration: 0, fileName: 'fixture', mimeType: 'image/jpeg', byteSize: 1,
    width: SIZE, height: SIZE, calibration: { wheelDiameterPx: 678, rotationDeg, facing: 'right', source: 'nominal', note: '' },
    markers, createdAt: '',
  };
}

function circleIntersection(a: Mm, ra: number, b: Mm, rb: number): Mm {
  const dx = b[0] - a[0]; const dy = b[1] - a[1]; const d = Math.hypot(dx, dy);
  const along = (ra * ra - rb * rb + d * d) / (2 * d); const height = Math.sqrt(ra * ra - along * along);
  return [a[0] + (along * dx) / d - (height * dy) / d, a[1] + (along * dy) / d + (height * dx) / d];
}

/** Postura realistica: femore e tibia 420 mm, gomito piegato. `hipOffsetY` sposta anca e sella in verticale. */
function pose(poseDeg: Pose, hipOffsetY = 0): PoseMetrics {
  const ankle: Mm = poseDeg === 90 ? [175, 60] : [-10, -110];
  const hip: Mm = [-60, 700 + hipOffsetY];
  const knee = circleIntersection(hip, 420, ankle, 420);
  if (!knee.every(Number.isFinite)) throw new Error('Fixture non valida: la gamba non raggiunge la caviglia');
  return computePoseMetrics(photoFromMm(poseDeg, {
    hip, knee, ankle, toe: [ankle[0] + 80, ankle[1] - 20],
    shoulder: [180, 1100], elbow: [360, 940], wrist: [430, 780],
    pedal: poseDeg === 90 ? [172.5, 0] : [0, -172.5], saddle: [-60, 730 + hipOffsetY], handlebar: [440, 790],
  }), bike);
}

/** Tratta una posa simulata come se fosse una nuova foto misurata (stesso atleta, bici regolata). Solo per costruire i test. */
function asMeasured(sim: SimulatedPose, from: PoseMetrics): PoseMetrics {
  return { complete: true, missing: [], points: sim.points, values: { ...valuesFromPoints(sim.points), crankLength: from.values.crankLength } };
}

const length = (p: Partial<Record<MarkerName, { x: number; y: number }>>, a: MarkerName, b: MarkerName): number => Math.hypot(p[a]!.x - p[b]!.x, p[a]!.y - p[b]!.y);
function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') { Object.values(value).forEach(deepFreeze); Object.freeze(value); }
  return value;
}

describe('calibrazione e coordinate', () => {
  it('converte pixel in mm con la scala mm/px = D_mm / D_px', () => {
    const point = pointToMm(photoFromMm(90, { pedal: [100, 0] }), 'pedal', 678);
    expect(point?.x).toBeCloseTo(100, 6);
    expect(point?.y).toBeCloseTo(0, 6);
  });

  it('mmToNormalized è l\'inversa di pointToMm, anche con rotazione e scala diversa da 1', () => {
    const photo = photoFromMm(90, { pedal: [0, 0] }, 12);
    photo.calibration.wheelDiameterPx = 500; // scala 678/500
    photo.markers.knee = { x: 0.62, y: 0.31, source: 'manual', updatedAt: '' };
    const mm = pointToMm(photo, 'knee', 678)!;
    const back = mmToNormalized(photo, mm, 678)!;
    expect(back.x).toBeCloseTo(0.62, 9);
    expect(back.y).toBeCloseTo(0.31, 9);
  });
});

describe('simulazione: geometria nota calcolata a mano', () => {
  // Triangolo 3-4-5: caviglia A(0,0), ginocchio K(3,4), anca H(0,8) → femore = tibia = 5.
  const mini = computePoseMetrics(photoFromMm(90, { hip: [0, 8], knee: [3, 4], ankle: [0, 0] }), bike);

  it('anca 2 mm più in basso: il ginocchio va in (4, 3) e l\'angolo diventa acos(0,28) = 73,74°', () => {
    const sim = simulatePose(mini, adjust({ saddleVertical: -2 }));
    expect(sim.points.hip!.y).toBeCloseTo(6, 9);
    expect(sim.points.knee!.x).toBeCloseTo(4, 9);
    expect(sim.points.knee!.y).toBeCloseTo(3, 9);
    expect(sim.values.kneeAngle).toBeCloseTo((Math.acos(0.28) * 180) / Math.PI, 6);
    expect(sim.values.femurLength).toBeCloseTo(5, 9);
    expect(sim.values.tibiaLength).toBeCloseTo(5, 9);
    expect(mini.values.kneeAngle).toBeCloseTo((Math.acos(-0.28) * 180) / Math.PI, 6); // misurato: 106,26°, invariato
  });

  it('segnala gamba troppo flessa senza accorciare i segmenti', () => {
    // femore 3, tibia 5: anca (3,7) → caviglia dista 7,6; portando l'anca in (0,1) dista 1 < |3−5| = 2.
    const folded = computePoseMetrics(photoFromMm(90, { hip: [3, 7], knee: [3, 4], ankle: [0, 0] }), bike);
    const sim = simulatePose(folded, adjust({ saddleHorizontal: -3, saddleVertical: -6 }));
    expect(sim.status).toBe('infeasible');
    expect(sim.violations.find((v) => v.code === 'leg-too-folded')?.excessMm).toBeCloseTo(1, 9);
    expect(sim.points.knee).toBeUndefined();
    expect(sim.values.kneeAngle).toBeUndefined();
  });
});

describe.each(POSES)('simulazione con pedivella a %i°', (poseDeg) => {
  const measured = pose(poseDeg);
  const combined = adjust({ saddleVertical: 9, saddleHorizontal: -7, handlebarVertical: -8, handlebarHorizontal: 12 });

  it('senza regolazioni restituisce esattamente la postura misurata', () => {
    const sim = simulatePose(measured, noAdjustment);
    expect(sim.status).toBe('ok');
    (Object.keys(measured.points) as MarkerName[]).forEach((name) => {
      expect(sim.points[name]!.x).toBeCloseTo(measured.points[name]!.x, 9);
      expect(sim.points[name]!.y).toBeCloseTo(measured.points[name]!.y, 9);
    });
    expect(sim.maxLengthErrorMm).toBeLessThan(1e-9);
  });

  it('conserva femore, tibia, busto, braccio, avambraccio, distanza spalla-polso e piede', () => {
    const sim = simulatePose(measured, combined);
    expect(sim.status).toBe('ok');
    const pairs: Array<[MarkerName, MarkerName]> = [['hip', 'knee'], ['knee', 'ankle'], ['hip', 'shoulder'], ['shoulder', 'elbow'], ['elbow', 'wrist'], ['shoulder', 'wrist'], ['ankle', 'toe']];
    pairs.forEach(([a, b]) => expect(length(sim.points, a, b)).toBeCloseTo(length(measured.points, a, b), 8));
    expect(sim.maxLengthErrorMm).toBeLessThan(1e-9);
  });

  it('sposta sella e manubrio esattamente delle regolazioni; pedale e MC restano fissi', () => {
    const sim = simulatePose(measured, combined);
    expect(sim.points.saddle!.x - measured.points.saddle!.x).toBeCloseTo(-7, 9);
    expect(sim.points.saddle!.y - measured.points.saddle!.y).toBeCloseTo(9, 9);
    expect(sim.points.handlebar!.x - measured.points.handlebar!.x).toBeCloseTo(12, 9);
    expect(sim.points.handlebar!.y - measured.points.handlebar!.y).toBeCloseTo(-8, 9);
    expect(sim.points.pedal).toEqual(measured.points.pedal);
    expect(sim.points.mc).toEqual(measured.points.mc);
    expect(sim.points.ankle).toEqual(measured.points.ankle);
  });

  it('le misure simulate derivano solo dalle coordinate simulate e cambiano davvero', () => {
    const sim = simulatePose(measured, combined);
    expect(sim.values).toEqual(valuesFromPoints(sim.points));
    expect(sim.values.kneeAngle).not.toBeCloseTo(measured.values.kneeAngle, 3);
    expect(sim.values.crankLength).toBeUndefined(); // parametro inserito, non misura geometrica
  });

  it('non modifica mai i dati misurati', () => {
    const frozen = deepFreeze(pose(poseDeg));
    const before = JSON.stringify(frozen);
    expect(() => simulatePose(frozen, combined)).not.toThrow();
    expect(JSON.stringify(frozen)).toBe(before);
  });

  it('gamba non raggiungibile: segnala l\'impossibilità e NON deforma i segmenti', () => {
    const ankle = measured.points.ankle!; const hip = measured.points.hip!;
    const raise = 200;
    const needed = Math.hypot(hip.x - ankle.x, hip.y + raise - ankle.y) - 840; // eccesso atteso, calcolato indipendentemente
    expect(needed).toBeGreaterThan(0);
    const sim = simulatePose(measured, adjust({ saddleVertical: raise }, 300));
    expect(sim.status).toBe('infeasible');
    const violation = sim.violations.find((v) => v.code === 'leg-out-of-reach')!;
    expect(violation.severity).toBe('error');
    expect(violation.excessMm).toBeCloseTo(needed, 6);
    expect(sim.points.knee).toBeUndefined();
    expect(sim.values.kneeAngle).toBeUndefined();
    expect(sim.values.femurLength).toBeUndefined();
    expect(sim.points.hip!.y).toBeCloseTo(hip.y + raise, 9); // la traslazione dell'anca resta definita
  });

  it('manubrio troppo lontano: segnala l\'impossibilità del busto senza toccare le gambe', () => {
    const sim = simulatePose(measured, adjust({ handlebarHorizontal: 400 }, 600));
    expect(sim.status).toBe('infeasible');
    expect(sim.violations.map((v) => v.code)).toContain('trunk-arm-out-of-reach');
    expect(sim.points.shoulder).toBeUndefined();
    expect(sim.points.elbow).toBeUndefined();
    expect(sim.points.knee).toBeDefined();
    expect(sim.values.kneeAngle).toBeCloseTo(measured.values.kneeAngle, 9);
  });
});

describe('simulazione: dati mancanti e input non validi', () => {
  it('posa incompleta: nessuna misura simulata inventata (prima restituiva i valori misurati)', () => {
    const incomplete = computePoseMetrics(photoFromMm(90, { hip: [0, 700] }), bike);
    const sim = simulatePose(incomplete, adjust({ saddleVertical: 10 }));
    expect(sim.status).toBe('unavailable');
    expect(sim.values).toEqual({});
    expect(sim.points).toEqual({});
    const rows = metricRowsWithSimulation(incomplete, incomplete, sim, tolerances);
    expect(rows.every((row) => row.simulated === undefined)).toBe(true);
  });

  it('parte dei marker mancante: simula ciò che è possibile e lo dichiara "partial"', () => {
    const full = pose(90);
    const { shoulder: _shoulder, ...withoutShoulder } = full.points;
    const sim = simulatePose({ ...full, complete: false, points: withoutShoulder }, adjust({ saddleVertical: 5 }));
    expect(sim.status).toBe('partial');
    expect(sim.values.kneeAngle).toBeDefined();
    expect(sim.values.shoulderX).toBeUndefined();
    expect(sim.values.hipAngle).toBeUndefined();
  });

  it('regolazioni non numeriche: simulazione non disponibile', () => {
    const sim = simulatePose(pose(90), adjust({ saddleVertical: Number.NaN }));
    expect(sim.status).toBe('unavailable');
    expect(sim.violations[0].code).toBe('invalid-adjustment');
  });

  it('oltre i limiti dichiarati: avviso, ma il calcolo geometrico resta valido', () => {
    const sim = simulatePose(pose(90), adjust({ saddleVertical: 30 }, 20));
    expect(sim.status).toBe('ok');
    const warning = sim.violations.find((v) => v.code === 'limit-exceeded')!;
    expect(warning.severity).toBe('warning');
    expect(warning.excessMm).toBeCloseTo(10, 9);
  });
});

describe('ottimizzazione automatica (T06)', () => {
  const reference = POSES.map((p) => pose(p));
  const score = (measured: PoseMetrics[], a: SimulationAdjustments): number => objective(reference, measured, measured.map((m) => simulatePose(m, a)), tolerances);
  /** Bici 2 = stessa postura di Bici 1 dopo regolazioni note `applied` (stesso atleta: segmenti identici). */
  const bike2After = (applied: SimulationAdjustments): PoseMetrics[] => reference.map((r) => asMeasured(simulatePose(r, applied), r));

  it('recupera esattamente le quattro regolazioni inverse note, con sella e manubrio accoppiati', () => {
    const measured = bike2After(adjust({ saddleVertical: -15, saddleHorizontal: 8, handlebarVertical: 6, handlebarHorizontal: -5 }));
    const best = optimizeAdjustments(reference, measured, noAdjustment, tolerances);
    expect([best.saddleVertical, best.saddleHorizontal, best.handlebarVertical, best.handlebarHorizontal]).toEqual([15, -8, -6, 5]);
    expect(score(measured, best)).toBeLessThan(1e-9);
  });

  it('con limiti ampi (±200 mm) trova l\'ottimo noto in tempi interattivi', () => {
    const measured = bike2After(adjust({ saddleVertical: -137 }, 200));
    const wide = adjust({}, 200);
    const started = performance.now();
    const best = optimizeAdjustments(reference, measured, wide, tolerances);
    const elapsedMs = performance.now() - started;
    expect(best.saddleVertical).toBeCloseTo(137, 6);
    expect(score(measured, best)).toBeLessThan(1e-9);
    expect(elapsedMs).toBeLessThan(2000);
  });

  it('non supera i limiti meccanici: il miglior compromesso sta al limite e non peggiora J', () => {
    const measured = bike2After(adjust({ saddleVertical: -40 }, 100)); // servirebbe +40, il limite è ±20
    const best = optimizeAdjustments(reference, measured, noAdjustment, tolerances);
    expect(Math.abs(best.saddleVertical)).toBeLessThanOrEqual(20);
    expect(best.saddleVertical).toBe(20);
    expect(score(measured, best)).toBeLessThan(score(measured, noAdjustment));
  });

  it('raggiunge il minimo globale di una ricerca esaustiva a 4 dimensioni (verifica della separazione sella/manubrio)', () => {
    // Bici 2 con atleta diverso (segmenti diversi): nessun ottimo a zero, il minimo va cercato davvero.
    const other = (p: Pose): PoseMetrics => {
      const base = pose(p, -9);
      return computePoseMetrics(photoFromMm(p, {
        hip: [base.points.hip!.x + 7, base.points.hip!.y], knee: [base.points.knee!.x + 7, base.points.knee!.y - 12], ankle: [base.points.ankle!.x, base.points.ankle!.y],
        toe: [base.points.toe!.x, base.points.toe!.y], shoulder: [base.points.shoulder!.x + 19, base.points.shoulder!.y - 14], elbow: [base.points.elbow!.x + 22, base.points.elbow!.y - 10],
        wrist: [base.points.wrist!.x + 9, base.points.wrist!.y - 6], pedal: [base.points.pedal!.x, base.points.pedal!.y], saddle: [base.points.saddle!.x + 7, base.points.saddle!.y], handlebar: [base.points.handlebar!.x + 9, base.points.handlebar!.y - 6],
      }), bike);
    };
    const measured = POSES.map(other);
    const limit = 6;
    const base = adjust({}, limit);
    let bruteBest = Infinity;
    for (let a = -limit; a <= limit; a += 1) for (let b = -limit; b <= limit; b += 1) for (let c = -limit; c <= limit; c += 1) for (let d = -limit; d <= limit; d += 1) {
      bruteBest = Math.min(bruteBest, score(measured, { ...base, saddleVertical: a, saddleHorizontal: b, handlebarVertical: c, handlebarHorizontal: d }));
    }
    const best = optimizeAdjustments(reference, measured, base, tolerances);
    expect(score(measured, best)).toBeLessThanOrEqual(bruteBest + 1e-9);
  });

  it('evita le configurazioni geometricamente impossibili', () => {
    const measured = bike2After(adjust({ saddleVertical: -110 }, 200));
    const best = optimizeAdjustments(reference, measured, adjust({}, 200), tolerances);
    measured.forEach((m) => expect(simulatePose(m, best).status).toBe('ok'));
  });

  it('è deterministica e non cambia nulla se Bici 2 coincide già con il riferimento', () => {
    const measured = bike2After(adjust({ saddleVertical: -7, handlebarHorizontal: 4 }));
    expect(optimizeAdjustments(reference, measured, noAdjustment, tolerances)).toEqual(optimizeAdjustments(reference, measured, noAdjustment, tolerances));
    const same = optimizeAdjustments(reference, reference, noAdjustment, tolerances);
    expect([same.saddleVertical, same.saddleHorizontal, same.handlebarVertical, same.handlebarHorizontal]).toEqual([0, 0, 0, 0]);
  });
});
