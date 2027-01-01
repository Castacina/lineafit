/**
 * Verso di marcia (priorità 4): foto geometricamente specchiate devono dare le stesse coordinate (X avanti, Y alto, mm rispetto a MC),
 * gli stessi angoli e gli stessi risultati di simulazione, ottimizzazione e tabelle.
 *
 * ATTENZIONE: scene e fotografie sono costruite a mano con geometrie note, SOLO per verificare il codice; non sono dati dell'applicazione.
 */
import { describe, expect, it } from 'vitest';
import {
  buildMetricRows, computePoseMetrics, inferFacing, metricRowsWithSimulation, mmToNormalized, optimizeAdjustments, pointToMm, simulatePose,
  type PoseMetrics,
} from './geometry';
import { mirror, render, scene, type Mm } from './testFixtures';
import type { BikeConfig, MarkerName, Pose, SimulationAdjustments, Tolerances } from './types';

const POSES: Pose[] = [90, 180];
const bike: BikeConfig = { name: 'fixture', type: 'corsa', etrto: '28-622', crankLengthMm: 172.5, nominalDiameterMm: 678 };
const tolerances: Tolerances = { angleDeg: 3, coordinateMm: 5, qualityThreshold: 0.7, weights: { lowerLimb: 4, upperLimb: 1, coordinates: 3, handlebar: 1 } };
const adjustments = (patch: Partial<SimulationAdjustments> = {}): SimulationAdjustments => ({
  saddleVertical: 0, saddleHorizontal: 0, handlebarVertical: 0, handlebarHorizontal: 0, resolution: 1,
  limits: { saddleVertical: 20, saddleHorizontal: 20, handlebarVertical: 20, handlebarHorizontal: 20 }, ...patch,
});

// Scena, resa in foto e specchio esatto: vedi testFixtures.ts

const ROTATIONS = [0, 7.5, -12];
const closeObjects = (a: Record<string, { x: number; y: number } | number | undefined>, b: Record<string, { x: number; y: number } | number | undefined>): void => {
  expect(Object.keys(a).sort()).toEqual(Object.keys(b).sort());
  Object.keys(a).forEach((key) => {
    const first = a[key]; const second = b[key];
    if (typeof first === 'number' && typeof second === 'number') expect(first).toBeCloseTo(second, 8);
    else { const p = first as { x: number; y: number }; const q = second as { x: number; y: number }; expect(p.x).toBeCloseTo(q.x, 8); expect(p.y).toBeCloseTo(q.y, 8); }
  });
};

describe.each(POSES)('foto specchiate, pedivella a %i°', (pose) => {
  describe.each(ROTATIONS)('rotazione di calibrazione %f°', (rotation) => {
    const truth = scene(pose);
    const right = render(truth, pose, 'right', rotation);
    const left = mirror(right);
    const metricsRight = computePoseMetrics(right, bike);
    const metricsLeft = computePoseMetrics(left, bike);

    it('le coordinate in mm coincidono con la scena nel sistema della bici (X avanti, Y alto)', () => {
      (Object.entries(truth) as Array<[MarkerName, Mm]>).forEach(([name, [x, y]]) => {
        expect(metricsRight.points[name]!.x).toBeCloseTo(x, 6);
        expect(metricsRight.points[name]!.y).toBeCloseTo(y, 6);
      });
    });

    it('la foto specchiata dà le stesse coordinate normalizzate in mm, e tutti gli angoli e le misure coincidono', () => {
      closeObjects(metricsLeft.points as never, metricsRight.points as never);
      closeObjects(metricsLeft.values, metricsRight.values);
      ['kneeAngle', 'hipAngle', 'ankleAngle', 'elbowAngle', 'femurInclination', 'tibiaInclination', 'torsoInclination'].forEach((key) => {
        expect(metricsLeft.values[key]).toBeCloseTo(metricsRight.values[key], 8);
      });
    });

    it('la resa indipendente con verso sinistro coincide con lo specchio esatto della foto', () => {
      const rendered = render(truth, pose, 'left', rotation);
      // Lo specchio sposta anche MC (x → 1 − x): si confronta la posizione relativa a MC, che deve invertirsi in orizzontale.
      (Object.keys(right.markers) as MarkerName[]).forEach((name) => {
        expect(rendered.markers[name]!.x - rendered.markers.mc!.x).toBeCloseTo(-(right.markers[name]!.x - right.markers.mc!.x), 9);
        expect(rendered.markers[name]!.y - rendered.markers.mc!.y).toBeCloseTo(right.markers[name]!.y - right.markers.mc!.y, 9);
      });
    });

    it('pointToMm e mmToNormalized sono una l\'inversa dell\'altra per entrambi i versi', () => {
      [right, left].forEach((photo) => {
        (Object.keys(photo.markers) as MarkerName[]).forEach((name) => {
          const point = pointToMm(photo, name, 678)!;
          const back = mmToNormalized(photo, point, 678)!;
          expect(back.x).toBeCloseTo(photo.markers[name]!.x, 9);
          expect(back.y).toBeCloseTo(photo.markers[name]!.y, 9);
        });
      });
    });

    it('la simulazione è identica, e lo scheletro simulato torna specchiato sull\'immagine', () => {
      const patch = adjustments({ saddleVertical: 8, saddleHorizontal: 10, handlebarVertical: -6, handlebarHorizontal: 9 });
      const simRight = simulatePose(metricsRight, patch);
      const simLeft = simulatePose(metricsLeft, patch);
      expect(simRight.status).toBe('ok');
      expect(simLeft.status).toBe(simRight.status);
      closeObjects(simLeft.points as never, simRight.points as never);
      closeObjects(simLeft.values, simRight.values);
      // +10 mm di sella orizzontale = in avanti per entrambi i versi
      expect(simRight.points.saddle!.x - metricsRight.points.saddle!.x).toBeCloseTo(10, 8);
      expect(simLeft.points.saddle!.x - metricsLeft.points.saddle!.x).toBeCloseTo(10, 8);
      (Object.keys(simRight.points) as MarkerName[]).forEach((name) => {
        const onRight = mmToNormalized(right, simRight.points[name]!, 678)!;
        const onLeft = mmToNormalized(left, simLeft.points[name]!, 678)!;
        expect(onLeft.x).toBeCloseTo(1 - onRight.x, 9);
        expect(onLeft.y).toBeCloseTo(onRight.y, 9);
      });
    });
  });
});

describe('Bici 1 e Bici 2 fotografate con versi opposti', () => {
  const rotation = 7.5;
  const reference = POSES.map((pose) => computePoseMetrics(render(scene(pose), pose, 'right', rotation), bike));
  const bike2Right: PoseMetrics[] = POSES.map((pose) => computePoseMetrics(render(scene(pose, -12, 6), pose, 'right', rotation), bike));
  const bike2Left: PoseMetrics[] = POSES.map((pose) => computePoseMetrics(mirror(render(scene(pose, -12, 6), pose, 'right', rotation)), bike));

  it('le tabelle di confronto sono identiche con Bici 2 rivolta a destra o a sinistra (report)', () => {
    POSES.forEach((_, index) => {
      const rowsRight = metricRowsWithSimulation(reference[index], bike2Right[index], simulatePose(bike2Right[index], adjustments({ saddleVertical: 5 })), tolerances);
      const rowsLeft = metricRowsWithSimulation(reference[index], bike2Left[index], simulatePose(bike2Left[index], adjustments({ saddleVertical: 5 })), tolerances);
      expect(rowsLeft.map((row) => row.key)).toEqual(rowsRight.map((row) => row.key));
      rowsRight.forEach((row, rowIndex) => {
        (['bike1', 'bike2', 'simulated'] as const).forEach((field) => {
          const other = rowsLeft[rowIndex][field];
          if (row[field] === undefined) expect(other).toBeUndefined();
          else expect(other).toBeCloseTo(row[field]!, 8);
        });
      });
      expect(buildMetricRows(reference[index], bike2Left[index], tolerances)).toHaveLength(rowsRight.length);
    });
  });

  it('l\'ottimizzazione dà le stesse regolazioni, con segni nel sistema della bici', () => {
    const fromRight = optimizeAdjustments(reference, bike2Right, adjustments(), tolerances);
    const fromLeft = optimizeAdjustments(reference, bike2Left, adjustments(), tolerances);
    expect(fromLeft).toEqual(fromRight);
    expect(fromRight.saddleVertical).toBeGreaterThan(0);   // Bici 2 ha l'anca più bassa di 12 mm → sella su
    expect(fromRight.handlebarHorizontal).toBeLessThan(0); // Bici 2 ha il manubrio più avanti di 6 mm → indietro
  });
});

describe('verso di marcia errato o assente', () => {
  it('un verso sbagliato inverte X (segno) ma non gli angoli articolari: per questo va controllato', () => {
    const truth = scene(90);
    const photo = render(truth, 90, 'right', 0);
    const wrong = { ...photo, calibration: { ...photo.calibration, facing: 'left' as const } };
    const good = computePoseMetrics(photo, bike);
    const bad = computePoseMetrics(wrong, bike);
    expect(bad.values.hipX).toBeCloseTo(-good.values.hipX, 8);
    expect(bad.values.kneeAngle).toBeCloseTo(good.values.kneeAngle, 8);
  });

  it('con verso a destra il risultato coincide con la formula usata prima dell\'introduzione del verso (nessuna regressione)', () => {
    const photo = render(scene(180), 180, 'right', 9);
    const legacy = (name: MarkerName): Mm => {
      const point = photo.markers[name]!; const mc = photo.markers.mc!; const scale = 678 / photo.calibration.wheelDiameterPx;
      const rawX = (point.x - mc.x) * photo.width * scale; const rawY = (mc.y - point.y) * photo.height * scale; const r = (9 * Math.PI) / 180;
      return [rawX * Math.cos(r) - rawY * Math.sin(r), rawX * Math.sin(r) + rawY * Math.cos(r)];
    };
    (['hip', 'knee', 'wrist'] as MarkerName[]).forEach((name) => {
      const now = pointToMm(photo, name, 678)!;
      expect(now.x).toBeCloseTo(legacy(name)[0], 9);
      expect(now.y).toBeCloseTo(legacy(name)[1], 9);
    });
  });

  it('inferFacing deduce il verso dai marker (manubrio davanti alla sella, punta davanti al malleolo)', () => {
    const photo = render(scene(90), 90, 'right', 5);
    expect(inferFacing(photo)).toBe('right');
    expect(inferFacing(mirror(photo))).toBe('left');
    expect(inferFacing({ ...photo, markers: { mc: photo.markers.mc! } })).toBeNull(); // nessun marker utile
    const contradictory = { ...photo, markers: { ...photo.markers, toe: { ...photo.markers.ankle!, x: photo.markers.ankle!.x - 0.05 } } };
    expect(inferFacing(contradictory)).toBeNull(); // indizi in conflitto: nessun suggerimento
  });
});
