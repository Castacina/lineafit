import { describe, expect, it } from 'vitest';
import { ANATOMICAL_MARKERS, mapLandmarksToMarkers, mergeDetectedMarkers, type RawLandmark } from './poseDetect';
import type { MarkerMap } from './types';

function makeLandmarks(side: 'right' | 'left', visibility = 0.92): RawLandmark[] {
  const arr: RawLandmark[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0.1 }));
  const map: Record<string, number> =
    side === 'right'
      ? { shoulder: 12, elbow: 14, wrist: 16, hip: 24, knee: 26, ankle: 28, heel: 30, toe: 32 }
      : { shoulder: 11, elbow: 13, wrist: 15, hip: 23, knee: 25, ankle: 27, heel: 29, toe: 31 };

  arr[map.shoulder] = { x: 0.52, y: 0.25, visibility };
  arr[map.elbow] = { x: 0.62, y: 0.36, visibility };
  arr[map.wrist] = { x: 0.72, y: 0.38, visibility };
  arr[map.hip] = { x: 0.34, y: 0.36, visibility };
  arr[map.knee] = { x: 0.48, y: 0.56, visibility };
  arr[map.ankle] = { x: 0.42, y: 0.78, visibility };
  arr[map.heel] = { x: 0.38, y: 0.80, visibility };
  arr[map.toe] = { x: 0.50, y: 0.82, visibility };
  return arr;
}

describe('mapLandmarksToMarkers (MediaPipe Pose)', () => {
  it('estrae tutti gli 8 marker anatomici sul lato destro per bici rivolta a destra', () => {
    const lm = makeLandmarks('right', 0.9);
    const res = mapLandmarksToMarkers(lm, 'right', { now: '2026-12-23T08:00:00Z' });
    expect(res.detected).toBe(true);
    expect(res.sideUsed).toBe('right');
    expect(res.foundCount).toBe(ANATOMICAL_MARKERS.length);
    expect(res.missingMarkers).toEqual([]);
    expect(res.markers.knee).toEqual({
      x: 0.48,
      y: 0.56,
      source: 'estimated',
      confidence: 0.9,
      updatedAt: '2026-12-23T08:00:00Z',
    });
    // Non deve mai inventare marker della bici
    expect(res.markers.mc).toBeUndefined();
    expect(res.markers.pedal).toBeUndefined();
    expect(res.markers.saddle).toBeUndefined();
    expect(res.markers.handlebar).toBeUndefined();
  });

  it('usa il lato sinistro quando la bici è rivolta a sinistra', () => {
    const lm = makeLandmarks('left', 0.88);
    const res = mapLandmarksToMarkers(lm, 'left');
    expect(res.detected).toBe(true);
    expect(res.sideUsed).toBe('left');
    expect(res.foundCount).toBe(8);
  });

  it('esclude i marker occlusi con bassa visibilità e li segnala come mancanti', () => {
    const lm = makeLandmarks('right', 0.9);
    lm[26] = { x: 0.48, y: 0.56, visibility: 0.12 }; // ginocchio occluso
    lm[16] = { x: 0.72, y: 0.38, visibility: 0.2 }; // polso occluso
    const res = mapLandmarksToMarkers(lm, 'right', { minVisibility: 0.35 });
    expect(res.detected).toBe(true);
    expect(res.markers.knee).toBeUndefined();
    expect(res.markers.wrist).toBeUndefined();
    expect(res.missingMarkers).toContain('knee');
    expect(res.missingMarkers).toContain('wrist');
    expect(res.warnings.length).toBeGreaterThan(0);
  });

  it('passa automaticamente al lato opposto se molto più visibile e avvisa l’utente', () => {
    const lm = makeLandmarks('left', 0.95);
    const res = mapLandmarksToMarkers(lm, 'right');
    expect(res.detected).toBe(true);
    expect(res.sideUsed).toBe('left');
    expect(res.warnings.some((w) => w.includes('sinistro'))).toBe(true);
  });

  it('gestisce array vuoto o troppo corto senza inventare coordinate', () => {
    const res = mapLandmarksToMarkers([], 'right');
    expect(res.detected).toBe(false);
    expect(res.foundCount).toBe(0);
    expect(res.missingMarkers.length).toBe(ANATOMICAL_MARKERS.length);
  });

  it('scarta coordinate fuori dall’intervallo [0, 1]', () => {
    const lm = makeLandmarks('right', 0.95);
    lm[32] = { x: 1.15, y: 0.82, visibility: 0.95 }; // punta fuori foto
    const res = mapLandmarksToMarkers(lm, 'right');
    expect(res.markers.toe).toBeUndefined();
    expect(res.missingMarkers).toContain('toe');
  });
});

describe('mergeDetectedMarkers', () => {
  it('non sovrascrive i marker manuali quando overwriteManual è false', () => {
    const existing: MarkerMap = {
      knee: { x: 0.5, y: 0.5, source: 'manual', updatedAt: 't1' },
      hip: { x: 0.3, y: 0.3, source: 'estimated', updatedAt: 't1' },
    };
    const detected: MarkerMap = {
      knee: { x: 0.9, y: 0.9, source: 'estimated', confidence: 0.8, updatedAt: 't2' },
      hip: { x: 0.35, y: 0.35, source: 'estimated', confidence: 0.85, updatedAt: 't2' },
      ankle: { x: 0.4, y: 0.8, source: 'estimated', confidence: 0.9, updatedAt: 't2' },
    };

    const { merged, applied, skippedManual } = mergeDetectedMarkers(existing, detected, false);
    expect(skippedManual).toEqual(['knee']);
    expect(applied).toEqual(['hip', 'ankle']);
    expect(merged.knee?.x).toBe(0.5);
    expect(merged.knee?.source).toBe('manual');
    expect(merged.hip?.x).toBe(0.35);
    expect(merged.ankle?.x).toBe(0.4);
  });

  it('sovrascrive i marker manuali solo con conferma esplicita (overwriteManual = true)', () => {
    const existing: MarkerMap = {
      knee: { x: 0.5, y: 0.5, source: 'manual', updatedAt: 't1' },
    };
    const detected: MarkerMap = {
      knee: { x: 0.6, y: 0.6, source: 'estimated', confidence: 0.88, updatedAt: 't2' },
    };
    const { merged, applied, skippedManual } = mergeDetectedMarkers(existing, detected, true);
    expect(skippedManual).toEqual([]);
    expect(applied).toEqual(['knee']);
    expect(merged.knee?.x).toBe(0.6);
    expect(merged.knee?.source).toBe('estimated');
  });
});
