/**
 * Sovrapposizione geometricamente corretta (priorità 5, contratto V4.0 §6, T01/T04).
 * Verifica con RASTER reali (@napi-rs/canvas): le foto sintetiche contengono dischi nelle posizioni dei marker e un anello grande
 * come la ruota; si legge il risultato pixel per pixel. Fotografie, scene e colori sono costruiti a mano SOLO per i test.
 */
import { createCanvas, type Canvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import {
  applyMatrix, buildCaptionLines, buildOverlayScene, DEFAULT_OVERLAY_OPTIONS, drawOverlayScene, exportOverlayCanvas, fitView, mmToDisplay,
  type CanvasFactory, type CanvasLike, type OverlayImages, type OverlayOptions, type OverlayScene,
} from './overlay';
import { mirror, render, scene, type ImageSpec } from './testFixtures';
import type { BikeConfig, MarkerName, PhotoRecord, Pose, SimulationAdjustments } from './types';

const bike: BikeConfig = { name: 'fixture', type: 'corsa', etrto: '28-622', crankLengthMm: 172.5, nominalDiameterMm: 678 };
const noAdjustment: SimulationAdjustments = {
  saddleVertical: 0, saddleHorizontal: 0, handlebarVertical: 0, handlebarHorizontal: 0, resolution: 1,
  limits: { saddleVertical: 20, saddleHorizontal: 20, handlebarVertical: 20, handlebarHorizontal: 20 },
};
const W = 900;
const H = 700;
const factory: CanvasFactory = (width, height) => createCanvas(width, height) as unknown as CanvasLike;

// Due fotografie dello stesso atleta scattate in modo molto diverso: dimensione, distanza (scala), MC, verso e rotazione.
const SPEC_A: ImageSpec = { width: 2000, height: 1500, wheelDiameterPx: 620, mc: { x: 0.42, y: 0.78 } };
const SPEC_B: ImageSpec = { width: 1200, height: 900, wheelDiameterPx: 400, mc: { x: 0.58, y: 0.8 } };

const options = (patch: Partial<OverlayOptions> = {}): OverlayOptions => ({ ...DEFAULT_OVERLAY_OPTIONS, opacity1: 1, opacity2: 1, showMarkers: false, showSkeletons: false, ...patch });

function inUnitSquare(photo: PhotoRecord): boolean {
  return Object.values(photo.markers).every((point) => point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1);
}

/** Immagine sintetica: anello = contorno ruota (centrato su MC), disco verde su MC, disco rosso sul ginocchio. */
function makeImage(photo: PhotoRecord): Canvas {
  const canvas = createCanvas(photo.width, photo.height);
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, photo.width, photo.height);
  const mc = photo.markers.mc!;
  context.strokeStyle = '#0000ff';
  context.lineWidth = 6;
  context.beginPath();
  context.arc(mc.x * photo.width, mc.y * photo.height, photo.calibration.wheelDiameterPx / 2, 0, Math.PI * 2);
  context.stroke();
  const discRadiusPx = (30 * photo.calibration.wheelDiameterPx) / 678; // dischi di 30 mm FISICI, qualunque sia la scala della foto
  const disc = (nx: number, ny: number, color: string): void => { context.fillStyle = color; context.beginPath(); context.arc(nx * photo.width, ny * photo.height, discRadiusPx, 0, Math.PI * 2); context.fill(); };
  disc(mc.x, mc.y, '#00ff00');
  disc(photo.markers.knee!.x, photo.markers.knee!.y, '#ff0000');
  return canvas;
}

function paint(overlay: OverlayScene, images: OverlayImages, pixelScale = 1): Canvas {
  const canvas = createCanvas(Math.round(overlay.width * pixelScale), Math.round(overlay.height * pixelScale));
  const context = canvas.getContext('2d');
  context.scale(pixelScale, pixelScale);
  drawOverlayScene(context as unknown as CanvasRenderingContext2D, overlay, images);
  return canvas;
}

type Predicate = (r: number, g: number, b: number) => boolean;
const isRed: Predicate = (r, g, b) => r > 180 && g < 70 && b < 70;
const isGreen: Predicate = (r, g, b) => g > 180 && r < 70 && b < 70;
const isRing: Predicate = (r, g, b) => b > 170 && r < 70 && g < 70;

function pixels(canvas: Canvas, predicate: Predicate): Array<{ x: number; y: number }> {
  const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  const found: Array<{ x: number; y: number }> = [];
  for (let index = 0; index < data.length; index += 4) {
    if (predicate(data[index], data[index + 1], data[index + 2])) found.push({ x: (index / 4) % canvas.width, y: Math.floor(index / 4 / canvas.width) });
  }
  return found;
}
function centroid(canvas: Canvas, predicate: Predicate): { x: number; y: number; count: number } {
  const found = pixels(canvas, predicate);
  expect(found.length).toBeGreaterThan(5); // l'elemento deve essere visibile
  return { x: found.reduce((s, p) => s + p.x + 0.5, 0) / found.length, y: found.reduce((s, p) => s + p.y + 0.5, 0) / found.length, count: found.length };
}

interface Setup { photoA: PhotoRecord; photoB: PhotoRecord; imageA: Canvas; imageB: Canvas; images: OverlayImages }
function setup(pose: Pose, rotationA: number, rotationB: number, truth = scene(pose)): Setup {
  const photoA = { ...render(truth, pose, 'right', rotationA, SPEC_A), id: 'A' };
  const photoB = { ...render(truth, pose, 'left', rotationB, SPEC_B), id: 'B' };
  expect(inUnitSquare(photoA) && inUnitSquare(photoB)).toBe(true); // fixture valida: tutti i marker dentro le immagini
  const imageA = makeImage(photoA);
  const imageB = makeImage(photoB);
  return { photoA, photoB, imageA, imageB, images: { A: imageA as unknown as CanvasImageSource, B: imageB as unknown as CanvasImageSource } };
}
const build = (photoA: PhotoRecord | undefined, photoB: PhotoRecord | undefined, opts: OverlayOptions, simulation = noAdjustment): OverlayScene =>
  buildOverlayScene({ photo1: photoA, photo2: photoB, bike1: bike, bike2: bike, simulation, options: opts, width: W, height: H });

describe.each([90, 180] as Pose[])('sovrapposizione, pedivella a %i°', (pose) => {
  describe.each([[0, 0], [0, 8], [5, -15], [-10, 12]])('rotazioni di calibrazione A=%f° B=%f°', (rotationA, rotationB) => {
    const truth = scene(pose);
    const { photoA, photoB, images } = setup(pose, rotationA, rotationB, truth);

    it('la matrice di ogni foto porta ogni marker nella sua posizione fisica (verità nel sistema della bici), per scale, versi e rotazioni diverse', () => {
      const overlay = build(photoA, photoB, options({ view: 'both' }));
      expect(overlay.photos).toHaveLength(2);
      [photoA, photoB].forEach((photo, index) => {
        const matrix = overlay.photos[index].matrix;
        (Object.entries(truth) as Array<[MarkerName, [number, number]]>).forEach(([name, [x, y]]) => {
          const onScreen = applyMatrix(matrix, photo.markers[name]!.x * photo.width, photo.markers[name]!.y * photo.height);
          const expected = mmToDisplay(overlay.view, { x, y });
          expect(onScreen.x).toBeCloseTo(expected.x, 6);
          expect(onScreen.y).toBeCloseTo(expected.y, 6);
        });
      });
    });

    it('il movimento centrale coincide per le due foto, e il verso opposto si traduce in una matrice speculare', () => {
      const overlay = build(photoA, photoB, options({ view: 'both' }));
      [photoA, photoB].forEach((photo, index) => {
        const mc = applyMatrix(overlay.photos[index].matrix, photo.markers.mc!.x * photo.width, photo.markers.mc!.y * photo.height);
        expect(mc.x).toBeCloseTo(overlay.origin.x, 6);
        expect(mc.y).toBeCloseTo(overlay.origin.y, 6);
      });
      const determinant = (m: number[]): number => m[0] * m[3] - m[1] * m[2];
      expect(determinant(overlay.photos[0].matrix)).toBeGreaterThan(0);  // verso destra: nessuno specchio
      expect(determinant(overlay.photos[1].matrix)).toBeLessThan(0);     // verso sinistra: specchio
    });

    it('la scala è uniforme: il diametro della ruota ha la stessa dimensione a schermo nelle due foto scattate a distanze diverse', () => {
      const overlay = build(photoA, photoB, options({ view: 'both' }));
      const expectedRadius = (678 / 2) * overlay.view.k;
      [photoA, photoB].forEach((photo, index) => {
        const [a, b] = overlay.photos[index].matrix;
        expect((Math.hypot(a, b) * photo.calibration.wheelDiameterPx) / 2).toBeCloseTo(expectedRadius, 6);
      });
    });

    it('RASTER: ogni foto, disegnata da sola, mette MC e il ginocchio nelle posizioni attese; anello della ruota di raggio uguale', () => {
      const radii: number[] = [];
      [['bike1', photoA], ['bike2', photoB]].forEach(([view, photo]) => {
        const overlay = build(photoA, photoB, options({ view: view as 'bike1' | 'bike2' }));
        const canvas = paint(overlay, images);
        const green = centroid(canvas, isGreen);
        expect(green.x).toBeCloseTo(overlay.origin.x, 0);
        expect(Math.abs(green.x - overlay.origin.x)).toBeLessThan(1.5);
        expect(Math.abs(green.y - overlay.origin.y)).toBeLessThan(1.5);
        const knee = mmToDisplay(overlay.view, { x: truth.knee![0], y: truth.knee![1] });
        const red = centroid(canvas, isRed);
        expect(Math.abs(red.x - knee.x)).toBeLessThan(1.5);
        expect(Math.abs(red.y - knee.y)).toBeLessThan(1.5);
        expect(photo).toBeDefined();
        // raggio dell'anello: estensione orizzontale sulla riga di MC (l'anello ha MC come centro)
        const row = Math.round(overlay.origin.y);
        const ring = pixels(canvas, isRing).filter((p) => Math.abs(p.y - row) <= 1);
        expect(ring.length).toBeGreaterThan(2);
        radii.push((Math.max(...ring.map((p) => p.x)) - Math.min(...ring.map((p) => p.x))) / 2);
      });
      expect(Math.abs(radii[0] - radii[1])).toBeLessThan(2.5);
      expect(Math.abs(radii[0] - (678 / 2) * build(photoA, photoB, options()).view.k)).toBeLessThan(3.5);
    });

    it('RASTER: sovrapposte, i punti corrispondenti delle due foto si fondono (stessa area di una foto sola)', () => {
      const single = centroid(paint(build(photoA, photoB, options({ view: 'bike1' })), images), isRed);
      const both = centroid(paint(build(photoA, photoB, options({ view: 'both' })), images), isRed);
      expect(Math.abs(both.x - single.x)).toBeLessThan(1.5);
      expect(Math.abs(both.y - single.y)).toBeLessThan(1.5);
      expect(both.count).toBeLessThan(single.count * 1.3); // se fossero disallineate l'area quasi raddoppierebbe
      const greenBoth = centroid(paint(build(photoA, photoB, options({ view: 'both' })), images), isGreen);
      expect(Math.abs(greenBoth.x - build(photoA, photoB, options()).origin.x)).toBeLessThan(1.5);
    });

    it('RASTER: i marker disegnati coincidono con la posizione dello stesso punto sulla fotografia', () => {
      const overlay = build(photoA, photoB, options({ view: 'bike2', showMarkers: true }));
      const onlyPhoto = paint(build(photoA, photoB, options({ view: 'bike2' })), images);
      const red = centroid(onlyPhoto, isRed); // posizione del ginocchio NELL'IMMAGINE dopo le trasformazioni
      const knee = overlay.shapes[0].markers.find((marker) => marker.name === 'knee')!;
      expect(Math.abs(knee.x - red.x)).toBeLessThan(1.5);
      expect(Math.abs(knee.y - red.y)).toBeLessThan(1.5);
    });
  });
});

describe('stati misurato e simulato', () => {
  const { photoA, photoB } = setup(90, 0, 8);
  const shift: SimulationAdjustments = { ...noAdjustment, saddleVertical: 10, saddleHorizontal: -6 };

  it('la vista simulata mostra Bici 1 misurata (riferimento) e Bici 2 simulata tratteggiata, mai Bici 2 misurata', () => {
    const overlay = build(photoA, photoB, options({ view: 'simulated', showMarkers: true, showSkeletons: true }), shift);
    expect(overlay.shapes.map((shape) => shape.state)).toEqual(['bike1-measured', 'bike2-simulated']);
    expect(overlay.shapes.find((shape) => shape.state === 'bike2-simulated')!.dashed).toBe(true);
    expect(overlay.shapes.find((shape) => shape.state === 'bike1-measured')!.dashed).toBe(false);
    expect(overlay.photos.map((photo) => photo.bike)).toEqual(['bike2']); // lo scheletro simulato sta sulla foto originale di Bici 2
    expect(overlay.label.text).toMatch(/simulata/i);
    const measuredViews = (['both', 'bike1', 'bike2'] as const).map((view) => build(photoA, photoB, options({ view, showMarkers: true, showSkeletons: true }), shift));
    measuredViews.forEach((view) => { expect(view.shapes.some((shape) => shape.state === 'bike2-simulated')).toBe(false); expect(view.label.text).toMatch(/misurat/i); });
  });

  it('le regolazioni muovono solo il simulato: gli scheletri misurati non cambiano', () => {
    const base = build(photoA, photoB, options({ view: 'both', showMarkers: true, showSkeletons: true }), noAdjustment);
    const changed = build(photoA, photoB, options({ view: 'both', showMarkers: true, showSkeletons: true }), shift);
    expect(changed.shapes).toEqual(base.shapes);
    const simBase = build(photoA, photoB, options({ view: 'simulated', showMarkers: true }), noAdjustment).shapes[1].markers.find((m) => m.name === 'saddle')!;
    const simMoved = build(photoA, photoB, options({ view: 'simulated', showMarkers: true }), shift).shapes[1].markers.find((m) => m.name === 'saddle')!;
    const k = base.view.k;
    // +10 mm in alto e −6 mm indietro nel sistema della bici → sulla foto di Bici 2 (verso sinistra): indietro = verso destra
    expect(Math.hypot(simMoved.x - simBase.x, simMoved.y - simBase.y)).toBeCloseTo(Math.hypot(10, 6) * k, 4);
  });

  it('simulazione non disponibile o impossibile: etichetta di avviso e nessuno scheletro inventato', () => {
    const incomplete = { ...photoB, markers: { mc: photoB.markers.mc!, hip: photoB.markers.hip! } };
    const unavailable = build(photoA, incomplete, options({ view: 'simulated', showSkeletons: true }), shift);
    expect(unavailable.label.tone).toBe('warn');
    expect(unavailable.shapes.some((shape) => shape.state === 'bike2-simulated')).toBe(false);
    const infeasible = build(photoA, photoB, options({ view: 'simulated', showSkeletons: true }), { ...noAdjustment, saddleVertical: 250, limits: { ...noAdjustment.limits, saddleVertical: 300 } });
    expect(infeasible.label.tone).toBe('warn');
    expect(infeasible.label.text).toMatch(/non realizzabile/);
  });
});

describe('controlli di visualizzazione', () => {
  const { photoA, photoB } = setup(90, 0, 8);
  const all = options({ view: 'both', showMarkers: true, showSkeletons: true });

  it('mostra/nascondi fotografie, marker e scheletri', () => {
    expect(build(photoA, photoB, all).photos).toHaveLength(2);
    expect(build(photoA, photoB, { ...all, showPhotos: false }).photos).toHaveLength(0);
    expect(build(photoA, photoB, { ...all, showMarkers: false }).shapes.every((shape) => shape.markers.length === 0 && shape.segments.length > 0)).toBe(true);
    expect(build(photoA, photoB, { ...all, showSkeletons: false }).shapes.every((shape) => shape.segments.length === 0 && shape.markers.length > 0)).toBe(true);
  });

  it('opacità indipendente per ciascuna foto; opacità 0 la nasconde', () => {
    const scene2 = build(photoA, photoB, { ...all, opacity1: 0.3, opacity2: 0.8 });
    expect(scene2.photos.map((photo) => photo.alpha)).toEqual([0.3, 0.8]);
    expect(build(photoA, photoB, { ...all, opacity1: 0 }).photos.map((photo) => photo.bike)).toEqual(['bike2']);
  });

  it('colori fissi: Bici 1 blu, Bici 2 arancione', () => {
    const overlay = build(photoA, photoB, all);
    expect(overlay.shapes.find((shape) => shape.state === 'bike1-measured')!.color).toBe('#256fa9');
    expect(overlay.shapes.find((shape) => shape.state === 'bike2-measured')!.color).toBe('#db6b26');
  });

  it('solo arti inferiori: nessun punto del busto o delle braccia, inquadratura più ravvicinata', () => {
    const lower = build(photoA, photoB, { ...all, lowerLimbOnly: true });
    const names = lower.shapes.flatMap((shape) => [...shape.markers.map((m) => m.name), ...shape.segments.flatMap((s) => [s.from, s.to])]);
    ['shoulder', 'elbow', 'wrist', 'handlebar'].forEach((name) => expect(names).not.toContain(name));
    ['hip', 'knee', 'ankle', 'toe'].forEach((name) => expect(names).toContain(name));
    expect(lower.view.k).toBeGreaterThan(build(photoA, photoB, all).view.k);
  });

  it('un punto mancante interrompe lo scheletro: nessun segmento attraverso il vuoto', () => {
    const { knee: _knee, ...withoutKnee } = photoB.markers;
    const overlay = build(photoA, { ...photoB, markers: withoutKnee }, { ...all, view: 'bike2' });
    const pairs = overlay.shapes[0].segments.map((segment) => `${segment.from}-${segment.to}`);
    expect(pairs).not.toContain('hip-knee');
    expect(pairs).not.toContain('knee-ankle');
    expect(pairs).not.toContain('hip-ankle');
  });

  it('foto non caricata o non calibrata: segnalato nella scena, senza errori', () => {
    expect(build(undefined, photoB, all).notes.join(' ')).toMatch(/Bici 1 non caricata/);
    const uncalibrated = { ...photoB, calibration: { ...photoB.calibration, wheelDiameterPx: 0 } };
    const overlay = build(photoA, uncalibrated, all);
    expect(overlay.notes.join(' ')).toMatch(/Bici 2: servono diametro ruota/);
    expect(overlay.photos.map((photo) => photo.bike)).toEqual(['bike1']);
  });

  it('diametro effettivo scelto ma non inserito: la foto non viene posizionata con il nominale, e la scena spiega perché', () => {
    const noValue = { ...photoB, calibration: { ...photoB.calibration, source: 'effective' as const } };
    const overlay = build(photoA, noValue, all);
    expect(overlay.photos.map((photo) => photo.bike)).toEqual(['bike1']);
    expect(overlay.notes.join(' ')).toMatch(/Bici 2: servono .*diametro in mm effettivo \(obbligatorio\)/);
    expect(overlay.shapes.every((shape) => shape.state !== 'bike2-measured' || shape.segments.length === 0)).toBe(true); // nessuna coordinata in mm senza calibrazione
  });

  it('foto non decodificabile (HEIC): resta posizionata ma viene segnalata', () => {
    const overlay = buildOverlayScene({ photo1: photoA, photo2: photoB, bike1: bike, bike2: bike, simulation: noAdjustment, options: all, width: W, height: H, undecodable: ['bike2'] });
    expect(overlay.notes.join(' ')).toMatch(/Bici 2: anteprima non disponibile/);
    expect(overlay.photos).toHaveLength(2);
  });

  it('fitView: scala unica che contiene tutti i limiti', () => {
    const view = fitView({ minX: -100, maxX: 400, minY: -150, maxY: 1100 }, 800, 600);
    [[-100, -150], [400, 1100], [-100, 1100], [400, -150]].forEach(([x, y]) => {
      const p = mmToDisplay(view, { x, y });
      expect(p.x).toBeGreaterThanOrEqual(0); expect(p.x).toBeLessThanOrEqual(800);
      expect(p.y).toBeGreaterThanOrEqual(0); expect(p.y).toBeLessThanOrEqual(600);
    });
  });
});

describe('esportazione PNG = anteprima', () => {
  const { photoA, photoB, images } = setup(180, 5, -15);
  const opts = options({ view: 'both', showMarkers: true, showSkeletons: true, opacity1: 0.6, opacity2: 0.6 });
  const overlay = build(photoA, photoB, opts);
  const lines = buildCaptionLines({ pose: 180, scene: overlay, photo1: photoA, photo2: photoB, bike1: bike, bike2: bike, date: new Date('2026-12-17T10:00:00Z') });

  it('la parte superiore del PNG è IDENTICA, byte per byte, a ciò che mostra l\'anteprima (stessa scena, stesso disegno)', () => {
    [1, 2].forEach((pixelScale) => {
      const display = paint(overlay, images, pixelScale);
      const exported = exportOverlayCanvas(factory, overlay, images, lines, pixelScale) as unknown as Canvas;
      const regionHeight = Math.round(overlay.height * pixelScale);
      expect(exported.width).toBe(display.width);
      expect(exported.height).toBeGreaterThan(regionHeight); // fascia di didascalia sotto
      const a = display.getContext('2d').getImageData(0, 0, display.width, regionHeight).data;
      const b = exported.getContext('2d').getImageData(0, 0, exported.width, regionHeight).data;
      expect(a.length).toBe(b.length);
      expect(a.every((value, index) => value === b[index])).toBe(true);
    });
  });

  it('la sovrapposizione è una sola immagine (non due foto affiancate): le due foto occupano lo stesso riquadro', () => {
    const exported = exportOverlayCanvas(factory, overlay, images, lines, 1);
    expect(exported.width).toBe(W);
    expect(exported.height).toBeLessThan(H + 120);
    const [first, second] = overlay.photos;
    const centerOf = (corners: Array<{ x: number; y: number }>): number => corners.reduce((s, c) => s + c.x, 0) / corners.length;
    expect(Math.abs(centerOf(first.corners) - centerOf(second.corners))).toBeLessThan(W / 2); // centrate attorno al MC, non separate in due metà
    expect(overlay.origin.x).toBeGreaterThan(0); expect(overlay.origin.x).toBeLessThan(W);
  });

  it('a risoluzione doppia la composizione resta la stessa: le posizioni si scalano esattamente', () => {
    const solid = options({ view: 'both' });
    const sceneSolid = build(photoA, photoB, solid);
    const one = centroid(paint(sceneSolid, images, 1), isRed);
    const two = centroid(paint(sceneSolid, images, 2), isRed);
    expect(Math.abs(two.x / 2 - one.x)).toBeLessThan(1);
    expect(Math.abs(two.y / 2 - one.y)).toBeLessThan(1);
  });

  it('la didascalia riporta data, posa, stato, verso, rotazione e scala di ciascuna foto', () => {
    expect(lines.join('\n')).toMatch(/posa 180°/);
    expect(lines.join('\n')).toMatch(/misurata/);
    expect(lines.join('\n')).toMatch(/verso destra, rotazione 5°/);
    expect(lines.join('\n')).toMatch(/verso sinistra, rotazione -15°/);
    expect(lines.join('\n')).toMatch(/mm\/px \(diametro nominale\)/);
    expect(lines.join('\n')).toMatch(/Origine nel movimento centrale/);
    const simulatedLines = buildCaptionLines({ pose: 180, scene: build(photoA, photoB, options({ view: 'simulated' })), photo1: photoA, photo2: photoB, bike1: bike, bike2: bike, date: new Date() });
    expect(simulatedLines.join('\n')).toMatch(/simulata/);
    expect(simulatedLines.join('\n')).toMatch(/non è un dato osservato/);
  });

  it('immagini non disponibili (es. HEIC non decodificabile): il disegno non fallisce e le foto restano segnalate', () => {
    expect(() => paint(overlay, {})).not.toThrow();
    expect(() => exportOverlayCanvas(factory, overlay, {}, lines, 1)).not.toThrow();
  });

  it('con verso opposto e specchio esatto della foto la sovrapposizione è la stessa (specchio ↔ verso)', () => {
    const photoMirrored = { ...mirror(photoA), id: 'M' };
    const imageMirrored = createCanvas(photoMirrored.width, photoMirrored.height);
    const context = imageMirrored.getContext('2d');
    context.setTransform(-1, 0, 0, 1, photoMirrored.width, 0); // specchio orizzontale dell'immagine
    context.drawImage(images.A as unknown as Canvas, 0, 0);
    const original = paint(build(photoA, photoB, options({ view: 'bike1' })), images);
    const mirrored = paint(build(photoMirrored, photoB, options({ view: 'bike1' })), { ...images, M: imageMirrored as unknown as CanvasImageSource });
    const a = centroid(original, isRed); const b = centroid(mirrored, isRed);
    expect(Math.abs(a.x - b.x)).toBeLessThan(1.5);
    expect(Math.abs(a.y - b.y)).toBeLessThan(1.5);
  });
});
