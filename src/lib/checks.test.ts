/**
 * Controlli geometrici e indicatori di qualità (priorità 6, contratto V4.0 §2, §3, §11).
 * Scene e fotografie sono costruite a mano con geometrie note, SOLO per verificare il codice: non sono dati dell'applicazione.
 * Pedale della scena: 172,5 mm da MC (a 90° in avanti, a 180° in basso); ruota nominale 678 mm.
 */
import { describe, expect, it } from 'vitest';
import {
  assessSession, checkCrankLength, checkCrankPosition, checkDiameter, checkFacing, checkPerspective, checkScale, compareSegments, levelOf,
  type CheckResult, type PhotoAssessment,
} from './checks';
import { diameterSource, photoDiameterMm, pointsToMm } from './geometry';
import { createInitialState, normalizePhotoMeta, normalizeSessionState } from './session';
import { mirror, render, scene, type ImageSpec, type Scene } from './testFixtures';
import { DEFAULT_CHECK_TOLERANCES, type BikeConfig, type BikeKey, type CheckTolerances, type MarkerName, type PhotoRecord, type Pose, type SessionState } from './types';

const IMG_A: ImageSpec = { width: 2000, height: 1500, wheelDiameterPx: 620, mc: { x: 0.42, y: 0.78 } };
const IMG_B: ImageSpec = { width: 1200, height: 900, wheelDiameterPx: 400, mc: { x: 0.58, y: 0.8 } };
const TOL: CheckTolerances = { ...DEFAULT_CHECK_TOLERANCES };

const bikeOf = (crank = 172.5): BikeConfig => ({ name: 'fixture', type: 'corsa', etrto: '28-622', crankLengthMm: crank, nominalDiameterMm: 678 });

function photo(bikeKey: BikeKey, pose: Pose, facing: 'right' | 'left', rotation: number, image: ImageSpec, sceneOverride?: Scene): PhotoRecord {
  return { ...render(sceneOverride ?? scene(pose), pose, facing, rotation, image), id: `${bikeKey}-${pose}`, bikeKey };
}
function without(source: PhotoRecord, ...markers: MarkerName[]): PhotoRecord {
  const copy = { ...source, markers: { ...source.markers } };
  markers.forEach((marker) => delete copy.markers[marker]);
  return copy;
}
function withCalibration(source: PhotoRecord, patch: Partial<PhotoRecord['calibration']>): PhotoRecord {
  return { ...source, calibration: { ...source.calibration, ...patch } };
}
const squash = (points: Scene, factor: number): Scene => Object.fromEntries(Object.entries(points).map(([name, [x, y]]) => [name, [x * factor, y]])) as Scene;

/** Sessione con le quattro foto iniziali: scatti diversi per dimensione, scala, verso e rotazione. */
function cleanPhotos(): PhotoRecord[] {
  return [
    photo('bike1', 90, 'right', 0, IMG_A),
    photo('bike1', 180, 'left', 8, IMG_B),
    photo('bike2', 90, 'left', -12, IMG_A),
    photo('bike2', 180, 'right', 5, IMG_B),
  ];
}
function sessionOf(photos: PhotoRecord[], patch: { crank1?: number; crank2?: number; checks?: Partial<CheckTolerances> } = {}): SessionState {
  const state = createInitialState();
  state.bikes.bike1 = { ...bikeOf(patch.crank1 ?? 172.5), name: 'Bici 1' };
  state.bikes.bike2 = { ...bikeOf(patch.crank2 ?? 172.5), name: 'Bici 2' };
  state.photos = photos;
  state.checks = { ...DEFAULT_CHECK_TOLERANCES, ...patch.checks };
  return state;
}
const check = (assessment: PhotoAssessment, id: CheckResult['id']): CheckResult => assessment.checks.find((item) => item.id === id)!;
const deepFreeze = <T,>(value: T): T => { if (value && typeof value === 'object') { Object.values(value).forEach(deepFreeze); Object.freeze(value); } return value; };

describe('geometrie note: tutti i controlli superati', () => {
  const assessment = assessSession(sessionOf(cleanPhotos()));

  it('quattro foto coerenti, con verso, scala e rotazione diversi: nessun falso allarme', () => {
    Object.values(assessment.photos).forEach((item) => {
      expect(item.level).toBe('coerente');
      expect(item.counts).toEqual({ error: 0, warning: 0, notRun: 0, pass: 7 });
      item.checks.forEach((c) => expect(c.status).toBe('pass'));
    });
    expect(assessment.overall).toBe('coerente');
    expect(assessment.summary).toMatch(/non è una garanzia di accuratezza/);
  });

  it('i valori misurati coincidono con la geometria nota', () => {
    const first = assessment.photos['bike1-90'];
    expect(check(first, 'crank-length').values!.measuredMm).toBeCloseTo(172.5, 6);
    expect(check(first, 'crank-position').values!.deviationDeg).toBeCloseTo(0, 6);
    expect(check(first, 'scale').values!.scaleMmPerPx).toBeCloseTo(678 / 620, 9);
    expect(check(first, 'perspective').values!.ratio).toBeCloseTo(1, 9);
    expect(assessment.segments.find((segment) => segment.id === 'femur')!.entries.map((entry) => entry.lengthMm)).toEqual([420, 420, 420, 420].map((value) => expect.closeTo(value, 6)));
  });

  it('foto specchiate: stessi esiti e stessi valori numerici (i controlli non dipendono dall\'orientamento dell\'immagine)', () => {
    const mirrored = assessSession(sessionOf(cleanPhotos().map(mirror)));
    Object.keys(assessment.photos).forEach((id) => {
      expect(mirrored.photos[id].level).toBe(assessment.photos[id].level);
      assessment.photos[id].checks.forEach((original, index) => {
        const other = mirrored.photos[id].checks[index];
        expect(other.status).toBe(original.status);
        Object.entries(original.values ?? {}).forEach(([key, value]) => expect(other.values![key]).toBeCloseTo(value, 6));
      });
    });
  });

  it('rotazioni diverse: la rotazione di calibrazione corretta non produce avvisi a nessun angolo', () => {
    [-25, -10, 0, 7, 20].forEach((rotation) => {
      const result = assessSession(sessionOf([photo('bike1', 90, 'right', rotation, IMG_A), photo('bike1', 180, 'right', rotation, IMG_A)]));
      expect(check(result.photos['bike1-90'], 'crank-position').status).toBe('pass');
      expect(check(result.photos['bike1-180'], 'crank-position').status).toBe('pass');
    });
  });
});

describe('posizione della pedivella', () => {
  const rendered = (pose: Pose): PhotoRecord => photo('bike1', pose, 'right', 0, IMG_A);

  it.each([[3, 'pass'], [12, 'warning'], [25, 'error']] as const)('rotazione di calibrazione sbagliata di %f°: %s', (wrong, status) => {
    [90, 180].forEach((pose) => {
      const result = checkCrankPosition(withCalibration(rendered(pose as Pose), { rotationDeg: wrong }), bikeOf(), TOL);
      expect(result.status).toBe(status);
      expect(result.values!.deviationDeg).toBeCloseTo(wrong, 6);
      if (status !== 'pass') expect(result.message).toMatch(new RegExp(`scarto ${wrong}\\.0°`));
    });
  });

  it('le soglie sono configurabili', () => {
    const tilted = withCalibration(rendered(90), { rotationDeg: 12 });
    expect(checkCrankPosition(tilted, bikeOf(), { ...TOL, crankAngleWarnDeg: 15 }).status).toBe('pass');
    expect(checkCrankPosition(tilted, bikeOf(), { ...TOL, crankAngleWarnDeg: 5, crankAngleErrorDeg: 10 }).status).toBe('error');
    // con soglia di errore inferiore a quella di avviso vale la soglia di avviso
    expect(checkCrankPosition(withCalibration(rendered(90), { rotationDeg: 17 }), bikeOf(), { ...TOL, crankAngleWarnDeg: 15, crankAngleErrorDeg: 5 }).status).toBe('error');
  });

  it('verso di marcia sbagliato: il pedale a 90° risulta dietro MC e il motivo lo dice', () => {
    const wrongFacing = withCalibration(rendered(90), { facing: 'left' });
    const result = checkCrankPosition(wrongFacing, bikeOf(), TOL);
    expect(result.status).toBe('error');
    expect(result.message).toMatch(/DIETRO a MC/);
    expect(result.message).toMatch(/verso di marcia/);
    expect(checkFacing(wrongFacing).status).toBe('error'); // due indizi indipendenti dei marker lo contraddicono
  });

  it('pedivella non nella posa richiesta: la foto a 180° etichettata come 90°', () => {
    const mislabeled = { ...photo('bike1', 180, 'right', 0, IMG_A), pose: 90 as Pose };
    const result = checkCrankPosition(mislabeled, bikeOf(), TOL);
    expect(result.status).toBe('error');
    expect(result.values!.deviationDeg).toBeCloseTo(90, 6);
  });

  it('MC e pedale coincidenti: direzione non determinabile', () => {
    const broken = { ...rendered(90), markers: { ...rendered(90).markers, pedal: { ...rendered(90).markers.mc! } } };
    expect(checkCrankPosition(broken, bikeOf(), TOL).message).toMatch(/coincidono/);
  });

  it('marker mancanti: controllo non eseguibile, con l\'elenco di ciò che manca (mai un esito inventato)', () => {
    const noPedal = checkCrankPosition(without(rendered(90), 'pedal'), bikeOf(), TOL);
    expect(noPedal.status).toBe('not-run');
    expect(noPedal.missing).toContain('marker asse pedale');
    const noMc = checkCrankPosition(without(rendered(90), 'mc'), bikeOf(), TOL);
    expect(noMc.status).toBe('not-run');
    expect(noMc.missing).toContain('marker MC');
  });
});

describe('lunghezza della pedivella (pedivelle di lunghezza diversa)', () => {
  const p = photo('bike1', 90, 'left', 6, IMG_B);

  it.each([[172.5, 'pass'], [170, 'pass'], [175, 'pass'], [165, 'pass'], [160, 'warning'], [190, 'warning'], [150, 'error'], [200, 'error']] as const)('pedivella inserita %f mm: %s', (entered, status) => {
    expect(checkCrankLength(p, bikeOf(entered), TOL).status).toBe(status);
  });

  it('riporta misura, valore inserito, scarto e diametro coerente (solo informativo, senza applicarlo)', () => {
    const result = checkCrankLength(p, bikeOf(150), TOL);
    expect(result.values!.measuredMm).toBeCloseTo(172.5, 6);
    expect(result.values!.diffMm).toBeCloseTo(22.5, 6);
    expect(result.values!.impliedDiameterMm).toBeCloseTo(678 * (150 / 172.5), 6);
    expect(result.message).toMatch(/nulla viene modificato/);
    expect(photoDiameterMm(p, bikeOf(150))).toBe(678); // il diametro in uso non è cambiato
  });

  it('ogni bici ha la propria pedivella: Bici 1 a posto, Bici 2 con 160 mm inseriti → solo Bici 2 segnalata', () => {
    const result = assessSession(sessionOf(cleanPhotos(), { crank1: 172.5, crank2: 160 }));
    expect(check(result.photos['bike1-90'], 'crank-length').status).toBe('pass');
    expect(check(result.photos['bike1-180'], 'crank-length').status).toBe('pass');
    expect(check(result.photos['bike2-90'], 'crank-length').status).toBe('warning');
    expect(check(result.photos['bike2-180'], 'crank-length').status).toBe('warning');
    expect(result.overall).toBe('con avvisi');
  });

  it('pedivella non valida: non eseguibile', () => {
    const result = checkCrankLength(p, bikeOf(0), TOL);
    expect(result.status).toBe('not-run');
    expect(result.missing).toContain('lunghezza pedivella inserita (mm)');
  });
});

describe('scala e calibrazioni volutamente errate', () => {
  const base = photo('bike1', 90, 'right', 0, IMG_B);

  it.each([[1.0, 'pass'], [1.03, 'pass'], [1.08, 'warning'], [1.25, 'error'], [0.8, 'error']] as const)('diametro della ruota in pixel alterato di ×%f: pedivella %s', (factor, status) => {
    const wrong = withCalibration(base, { wheelDiameterPx: base.calibration.wheelDiameterPx * factor });
    expect(checkCrankLength(wrong, bikeOf(), TOL).status).toBe(status);
  });

  it('una scala sbagliata non resta presentata come buona: la scala risulta «non confermata dalla pedivella»', () => {
    const wrong = withCalibration(base, { wheelDiameterPx: base.calibration.wheelDiameterPx * 1.25 });
    const crank = checkCrankLength(wrong, bikeOf(), TOL);
    const scale = checkScale(wrong, bikeOf(), crank);
    expect(scale.status).toBe('warning');
    expect(scale.message).toMatch(/NON confermata dalla pedivella/);
    expect(scale.limits).toMatch(/Nessun valore di mm\/px garantisce/);
  });

  it('scala giusta ma pedivella non verificabile: possibile numericamente, non ancora confermata', () => {
    const crank = checkCrankLength(without(base, 'pedal'), bikeOf(), TOL);
    expect(crank.status).toBe('not-run');
    const scale = checkScale(without(base, 'pedal'), bikeOf(), crank);
    expect(scale.status).toBe('pass');
    expect(scale.message).toMatch(/non è ancora confermata/);
  });

  it('ruota più grande dell\'immagine: impossibile (errore); più del lato maggiore: avviso', () => {
    const diagonal = Math.hypot(base.width, base.height);
    const crank = checkCrankLength(base, bikeOf(), TOL);
    expect(checkScale(withCalibration(base, { wheelDiameterPx: diagonal + 50 }), bikeOf(), crank).status).toBe('error');
    expect(checkScale(withCalibration(base, { wheelDiameterPx: Math.max(base.width, base.height) + 50 }), bikeOf(), crank).status).toBe('warning');
    expect(checkScale(withCalibration(base, { wheelDiameterPx: 600 }), bikeOf(), crank).status).toBe('pass');
  });

  it('diametro in pixel assente: scala, posizione e lunghezza della pedivella non eseguibili', () => {
    const unset = withCalibration(base, { wheelDiameterPx: 0 });
    const crank = checkCrankLength(unset, bikeOf(), TOL);
    expect(crank.status).toBe('not-run');
    expect(checkScale(unset, bikeOf(), crank).status).toBe('not-run');
    expect(checkScale(unset, bikeOf(), crank).missing).toContain('diametro della ruota nell’immagine (px)');
    expect(checkCrankPosition(unset, bikeOf(), TOL).status).toBe('not-run');
    expect(pointsToMm(unset, bikeOf())).toEqual({}); // nessuna coordinata inventata
  });

  it('ETRTO non valido: il diametro nominale non esiste → errore e nessuna coordinata', () => {
    const broken: BikeConfig = { ...bikeOf(), etrto: 'boh', nominalDiameterMm: 0 };
    expect(checkDiameter(base, broken, TOL).status).toBe('error');
    expect(pointsToMm(base, broken)).toEqual({});
  });
});

describe('diametro effettivo: valore misurato obbligatorio, mai il nominale al suo posto', () => {
  const nominal = photo('bike1', 90, 'right', 0, IMG_B);
  const effective = (patch: Partial<PhotoRecord['calibration']> = {}): PhotoRecord => withCalibration(nominal, { source: 'effective', ...patch });

  it('selezionato senza valore: errore, foto non calibrata, nessun ripiego sul nominale', () => {
    const missing = effective();
    expect(photoDiameterMm(missing, bikeOf())).toBeNull();
    expect(diameterSource(missing, bikeOf())).toBeNull();
    expect(pointsToMm(missing, bikeOf())).toEqual({});
    const result = checkDiameter(missing, bikeOf(), TOL);
    expect(result.status).toBe('error');
    expect(result.message).toMatch(/NON viene usato al suo posto/);
    expect(result.missing).toContain('diametro effettivo misurato (mm)');
    const crank = checkCrankLength(missing, bikeOf(), TOL);
    expect(crank.status).toBe('not-run');
    expect(crank.missing).toContain('diametro effettivo misurato (mm)');
    expect(checkScale(missing, bikeOf(), crank).status).toBe('not-run');
  });

  it('con il valore misurato della foto: calibra con quello, non con il nominale', () => {
    const measured = effective({ effectiveDiameterMm: 690 });
    expect(photoDiameterMm(measured, bikeOf())).toBe(690);
    expect(diameterSource(measured, bikeOf())).toBe('effective-photo');
    expect(checkDiameter(measured, bikeOf(), TOL).status).toBe('pass');
    expect(checkCrankLength(measured, bikeOf(), TOL).values!.measuredMm).toBeCloseTo(172.5 * (690 / 678), 6);
  });

  it('il valore misurato della bici vale per le foto con fonte «effettivo» che non ne hanno uno proprio', () => {
    const bike = { ...bikeOf(), effectiveDiameterMm: 695 };
    expect(photoDiameterMm(effective(), bike)).toBe(695);
    expect(diameterSource(effective(), bike)).toBe('effective-bike');
    expect(photoDiameterMm(effective({ effectiveDiameterMm: 690 }), bike)).toBe(690); // quello della foto prevale
  });

  it('fonte «nominale»: il valore effettivo della bici NON viene più applicato in silenzio', () => {
    const bike = { ...bikeOf(), effectiveDiameterMm: 800 };
    expect(photoDiameterMm(nominal, bike)).toBe(678);
    expect(diameterSource(nominal, bike)).toBe('nominal');
  });

  it('valore molto diverso dal nominale: avviso con il motivo (unità, misura)', () => {
    const result = checkDiameter(effective({ effectiveDiameterMm: 900 }), bikeOf(), TOL);
    expect(result.status).toBe('warning');
    expect(result.message).toMatch(/unità/);
    expect(result.values!.diffPct).toBeCloseTo(((900 - 678) / 678) * 100, 6);
    expect(checkDiameter(effective({ effectiveDiameterMm: 900 }), bikeOf(), { ...TOL, effectiveVsNominalWarnPct: 40 }).status).toBe('pass');
  });

  it('valori non validi (zero, negativi, non numerici) sono trattati come assenti', () => {
    [0, -5, Number.NaN].forEach((value) => expect(photoDiameterMm(effective({ effectiveDiameterMm: value }), bikeOf())).toBeNull());
  });
});

describe('prospettiva: ciò che si verifica e ciò che non si può determinare', () => {
  const pair = (factor: number): { p90: PhotoRecord; p180: PhotoRecord } => ({
    p90: photo('bike1', 90, 'right', 0, IMG_A, squash(scene(90), factor)),
    p180: photo('bike1', 180, 'left', 5, IMG_B),
  });

  it('scorcio orizzontale del 20%: avviso con rapporto, scarto e angolo equivalente (dichiarato come ipotesi)', () => {
    const { p90, p180 } = pair(0.8);
    const result = checkPerspective(p90, bikeOf(), p90, p180, TOL);
    expect(result.status).toBe('warning');
    expect(result.values!.ratio).toBeCloseTo(0.8, 6);
    expect(result.message).toMatch(/circa 37°/);
    expect(result.message).toMatch(/ipotesi, non una misura/);
    expect(checkPerspective(p180, bikeOf(), p90, p180, TOL).status).toBe('warning'); // l'avviso riguarda entrambe le pose della bici
  });

  it('scorcio del 3%: nessuna incoerenza, ma il messaggio non esclude distorsioni non rilevabili; soglia configurabile', () => {
    const { p90, p180 } = pair(0.97);
    const ok = checkPerspective(p90, bikeOf(), p90, p180, TOL);
    expect(ok.status).toBe('pass');
    expect(ok.message).toMatch(/non esclude/);
    expect(checkPerspective(p90, bikeOf(), p90, p180, { ...TOL, foreshorteningWarnPct: 2 }).status).toBe('warning');
  });

  it('con una sola posa: non eseguibile; i limiti (piano, distanza, distorsione ottica) sono sempre dichiarati', () => {
    const { p90, p180 } = pair(1);
    const alone = checkPerspective(p90, bikeOf(), p90, undefined, TOL);
    expect(alone.status).toBe('not-run');
    expect(alone.missing!.join(' ')).toMatch(/foto a 180°/);
    [alone, checkPerspective(p90, bikeOf(), p90, p180, TOL)].forEach((r) => {
      expect(r.limits).toMatch(/differenza di piano/);
      expect(r.limits).toMatch(/distorsione ottica/);
      expect(r.limits).toMatch(/singola fotografia/);
    });
  });

  it('pedivella non misurabile in una delle pose: non eseguibile, non un esito positivo', () => {
    const { p90, p180 } = pair(1);
    expect(checkPerspective(p90, bikeOf(), p90, without(p180, 'pedal'), TOL).status).toBe('not-run');
  });
});

describe('coerenza anatomica tra le fotografie', () => {
  it('stessa scala corretta in tutte le foto: nessuna segnalazione', () => {
    const segments = compareSegments(cleanPhotos(), { bike1: bikeOf(), bike2: bikeOf() }, TOL);
    expect(segments.map((segment) => segment.id)).toEqual(['femur', 'tibia', 'foot', 'torso', 'upperArm', 'forearm']);
    segments.forEach((segment) => { expect(segment.status).toBe('pass'); expect(segment.spreadPct).toBeCloseTo(0, 6); });
  });

  it('Bici 2 con scala sbagliata del +10%: femore e altri segmenti segnalati, con le lunghezze di ogni foto', () => {
    const photos = cleanPhotos().map((p) => (p.bikeKey === 'bike2' ? withCalibration(p, { wheelDiameterPx: p.calibration.wheelDiameterPx / 1.1 }) : p));
    const result = assessSession(sessionOf(photos));
    const femur = result.segments.find((segment) => segment.id === 'femur')!;
    expect(femur.status).toBe('warning');
    expect(femur.spreadPct).toBeCloseTo((42 / 441) * 100, 3);
    expect(femur.message).toMatch(/Bici 1 a 90° 420 mm/);
    expect(femur.message).toMatch(/Bici 2 a 90° 462 mm/);
    expect(femur.flaggedPhotoIds.sort()).toEqual(['bike1-180', 'bike1-90', 'bike2-180', 'bike2-90']); // con due versioni discordi non si sa quale sia sbagliata
    expect(check(result.photos['bike2-90'], 'anatomy').status).toBe('warning');
  });

  it('una sola foto fuori scala tra quattro: viene segnalata solo quella', () => {
    const photos = cleanPhotos().map((p) => (p.id === 'bike2-180' ? withCalibration(p, { wheelDiameterPx: p.calibration.wheelDiameterPx / 1.12 }) : p));
    const result = assessSession(sessionOf(photos));
    expect(check(result.photos['bike2-180'], 'anatomy').status).toBe('warning');
    ['bike1-90', 'bike1-180', 'bike2-90'].forEach((id) => expect(check(result.photos[id], 'anatomy').status).toBe('pass'));
    const severe = assessSession(sessionOf(cleanPhotos().map((p) => (p.id === 'bike2-180' ? withCalibration(p, { wheelDiameterPx: p.calibration.wheelDiameterPx / 1.2 }) : p))));
    expect(check(severe.photos['bike2-180'], 'anatomy').status).toBe('error');
  });

  it('soglia configurabile', () => {
    const photos = cleanPhotos().map((p) => (p.bikeKey === 'bike2' ? withCalibration(p, { wheelDiameterPx: p.calibration.wheelDiameterPx / 1.1 }) : p));
    const relaxed = assessSession(sessionOf(photos, { checks: { anatomyWarnPct: 12, anatomyErrorPct: 20 } }));
    expect(relaxed.segments.find((segment) => segment.id === 'femur')!.status).toBe('pass');
  });

  it('una sola foto, o foto senza segmenti in comune: non eseguibile, mai «coerente»', () => {
    const alone = assessSession(sessionOf([photo('bike1', 90, 'right', 0, IMG_A)]));
    expect(check(alone.photos['bike1-90'], 'anatomy').status).toBe('not-run');
    const disjoint = assessSession(sessionOf([photo('bike1', 90, 'right', 0, IMG_A), without(photo('bike2', 90, 'right', 0, IMG_A), 'hip', 'knee', 'ankle', 'toe', 'shoulder', 'elbow', 'wrist')]));
    expect(check(disjoint.photos['bike1-90'], 'anatomy').status).toBe('not-run');
    expect(disjoint.photos['bike1-90'].level).not.toBe('coerente');
  });
});

describe('marker mancanti e livello di qualità', () => {
  it('senza il pedale in nessuna foto: nessuna foto è «coerente»; il livello è «non verificabile» e dice cosa manca', () => {
    const result = assessSession(sessionOf(cleanPhotos().map((p) => without(p, 'pedal'))));
    Object.values(result.photos).forEach((item) => {
      expect(item.level).toBe('non verificabile');
      expect(check(item, 'crank-position').status).toBe('not-run');
      expect(check(item, 'crank-length').status).toBe('not-run');
      expect(item.summary).toMatch(/controlli non eseguibili/);
    });
    expect(result.overall).toBe('non verificabile');
    expect(result.summary).toMatch(/dati mancanti/);
  });

  it('senza MC o senza pedale in una foto, quella foto non è mai «coerente»', () => {
    (['mc', 'pedal'] as MarkerName[]).forEach((marker) => {
      const photos = cleanPhotos();
      photos[0] = without(photos[0], marker);
      expect(assessSession(sessionOf(photos)).photos['bike1-90'].level).not.toBe('coerente');
    });
  });

  it('foto mancanti: lo stato complessivo non può essere «coerente» e le elenca', () => {
    const result = assessSession(sessionOf(cleanPhotos().slice(0, 3)));
    expect(result.overall).toBe('non verificabile');
    expect(result.summary).toMatch(/foto mancanti: Bici 2 a 180°/);
    expect(assessSession(sessionOf([])).overall).toBe('non verificabile');
  });

  it('priorità degli esiti: errore > avviso > non eseguibile > coerente', () => {
    const c = (status: CheckResult['status']): CheckResult => ({ id: 'scale', label: 'x', status, message: '' });
    expect(levelOf([c('pass'), c('not-run'), c('warning'), c('error')])).toBe('non coerente');
    expect(levelOf([c('pass'), c('not-run'), c('warning')])).toBe('con avvisi');
    expect(levelOf([c('pass'), c('not-run')])).toBe('non verificabile');
    expect(levelOf([c('pass'), c('pass')])).toBe('coerente');
  });

  it('ogni controllo non superato riporta un motivo specifico non vuoto', () => {
    const photos = cleanPhotos().map((p, index) => (index === 0 ? withCalibration(p, { rotationDeg: 30, wheelDiameterPx: p.calibration.wheelDiameterPx * 1.3 }) : without(p, index === 1 ? 'pedal' : 'knee')));
    Object.values(assessSession(sessionOf(photos)).photos).forEach((item) => item.checks.filter((c) => c.status !== 'pass').forEach((c) => {
      expect(c.message.length).toBeGreaterThan(30);
      if (c.status === 'not-run') expect(c.missing!.length).toBeGreaterThan(0);
    }));
  });
});

describe('le misure originali restano inalterate e nulla viene corretto da solo', () => {
  it('con stato e foto congelati i controlli non scrivono nulla né correggono marker o calibrazioni', () => {
    const wrong = cleanPhotos().map((p) => withCalibration(p, { rotationDeg: p.calibration.rotationDeg + 20, wheelDiameterPx: p.calibration.wheelDiameterPx * 1.2 }));
    const state = deepFreeze(sessionOf(wrong));
    const before = JSON.stringify(state);
    let result!: ReturnType<typeof assessSession>;
    expect(() => { result = assessSession(state); }).not.toThrow();
    expect(JSON.stringify(state)).toBe(before);
    expect(result.overall).toBe('non coerente'); // segnala, non corregge
  });
});

describe('soglie e compatibilità dei dati', () => {
  it('le soglie vengono validate: valori non validi tornano ai predefiniti, validi restano', () => {
    const state = normalizeSessionState({ checks: { crankAngleWarnDeg: 12, crankLengthWarnPct: 'molto', anatomyWarnPct: -3, anatomyErrorPct: 25 } });
    expect(state.checks.crankAngleWarnDeg).toBe(12);
    expect(state.checks.crankLengthWarnPct).toBe(DEFAULT_CHECK_TOLERANCES.crankLengthWarnPct);
    expect(state.checks.anatomyWarnPct).toBe(DEFAULT_CHECK_TOLERANCES.anatomyWarnPct);
    expect(state.checks.anatomyErrorPct).toBe(25);
    expect(normalizeSessionState({}).checks).toEqual(DEFAULT_CHECK_TOLERANCES); // sessioni salvate prima di questa versione
  });

  it('il vecchio campo «quality» (es. «buona») dei dati salvati viene ignorato: la qualità è sempre calcolata dai controlli', () => {
    const legacy = { ...render(scene(90), 90, 'right', 0, IMG_A), id: 'x', calibration: { ...render(scene(90), 90, 'right', 0, IMG_A).calibration, quality: 'buona' } };
    const normalized = normalizePhotoMeta(legacy)!;
    expect(normalized.calibration).not.toHaveProperty('quality');
  });
});

describe('CASO OBBLIGATORIO: pedivella reale da 170 mm', () => {
  const ENTERED = 170;
  /** Scena con la pedivella reale da 170 mm (a 90° in avanti, a 180° in basso); il resto della geometria è quello noto. */
  const real = (pose: Pose): Scene => ({ ...scene(pose), pedal: pose === 90 ? [170, 0] : [0, -170] });
  const shot = (bikeKey: BikeKey, pose: Pose, facing: 'right' | 'left', rotation: number, image: ImageSpec): PhotoRecord => ({ ...render(real(pose), pose, facing, rotation, image), id: `${bikeKey}-${pose}`, bikeKey });
  /** Calibrazione ERRATA: il diametro della ruota in pixel è sottostimato, quindi la scala (mm/px) risulta sovrastimata del 185/170. */
  const miscalibrated = (source: PhotoRecord): PhotoRecord => withCalibration(source, { wheelDiameterPx: source.calibration.wheelDiameterPx / (185 / 170) });
  const fourShots = (): PhotoRecord[] => [shot('bike1', 90, 'right', 0, IMG_A), shot('bike1', 180, 'left', 8, IMG_B), shot('bike2', 90, 'left', -12, IMG_A), shot('bike2', 180, 'right', 5, IMG_B)];

  describe('calibrazione errata: la pedivella da 170 mm risulta lunga 185 mm', () => {
    const wrong = miscalibrated(shot('bike1', 90, 'right', 0, IMG_B));
    const result = checkCrankLength(wrong, bikeOf(ENTERED), TOL);

    it('misura 185 mm, rileva e riporta la discrepanza di 15 mm', () => {
      expect(result.values!.measuredMm).toBeCloseTo(185, 6);
      expect(result.values!.enteredMm).toBe(170);
      expect(result.values!.diffMm).toBeCloseTo(15, 6);
      expect(result.values!.diffPct).toBeCloseTo((15 / 170) * 100, 6);
      expect(result.status).toBe('warning');
      expect(result.message).toMatch(/185\.0 mm contro 170\.0 mm inseriti \(\+15\.0 mm, 8\.8%\)/);
      expect(result.message).toMatch(/oltre la soglia di 5%/);
      expect(result.message).toMatch(/scala \(diametro ruota in pixel o in mm\)/); // causa possibile indicata
    });

    it('la scala non viene presentata come confermata e la foto non è classificata come affidabile', () => {
      const scale = checkScale(wrong, bikeOf(ENTERED), result);
      expect(scale.status).toBe('warning');
      expect(scale.message).toMatch(/NON confermata dalla pedivella/);
      const assessment = assessSession(sessionOf([wrong], { crank1: ENTERED }));
      const item = assessment.photos['bike1-90'];
      expect(item.level).toBe('con avvisi');
      expect(item.level).not.toBe('coerente');
      expect(assessment.overall).not.toBe('coerente');
      expect(item.counts.warning).toBeGreaterThanOrEqual(2); // pedivella + scala
    });

    it('con 4 foto di cui una calibrata male: la foto sbagliata è segnalata, la sessione non risulta coerente, le altre non sono accusate della pedivella', () => {
      const photos = fourShots().map((p) => (p.id === 'bike1-90' ? miscalibrated(p) : p));
      const assessment = assessSession(sessionOf(photos, { crank1: ENTERED, crank2: ENTERED }));
      expect(check(assessment.photos['bike1-90'], 'crank-length').status).toBe('warning');
      expect(assessment.photos['bike1-90'].level).toBe('con avvisi');
      ['bike1-180', 'bike2-90', 'bike2-180'].forEach((id) => expect(check(assessment.photos[id], 'crank-length').status).toBe('pass'));
      expect(assessment.overall).toBe('con avvisi');
      expect(assessment.summary).toMatch(/avvisi in: Bici 1 a 90°/);
    });

    it('la discrepanza compare anche come incoerenza tra le pose e tra i segmenti (controlli indipendenti che concordano)', () => {
      const photos = fourShots().map((p) => (p.id === 'bike1-90' ? miscalibrated(p) : p));
      const assessment = assessSession(sessionOf(photos, { crank1: ENTERED, crank2: ENTERED }));
      expect(check(assessment.photos['bike1-90'], 'perspective').values!.ratio).toBeCloseTo(185 / 170, 6);
      expect(check(assessment.photos['bike1-90'], 'perspective').status).toBe('warning');
      expect(check(assessment.photos['bike1-90'], 'anatomy').status).toBe('warning');
    });

    it('la soglia è configurabile: oltre il 12% sarebbe un errore, entro il 10% non avviserebbe', () => {
      expect(checkCrankLength(wrong, bikeOf(ENTERED), { ...TOL, crankLengthWarnPct: 5, crankLengthErrorPct: 8 }).status).toBe('error');
      expect(checkCrankLength(wrong, bikeOf(ENTERED), { ...TOL, crankLengthWarnPct: 10 }).status).toBe('pass');
    });

    it('nulla viene corretto da solo: marker e calibrazione restano quelli inseriti; il diametro coerente è solo un suggerimento', () => {
      expect(result.values!.impliedDiameterMm).toBeCloseTo(678 * (170 / 185), 6);
      expect(result.message).toMatch(/nulla viene modificato/);
      const frozen = deepFreeze(miscalibrated(shot('bike1', 90, 'right', 0, IMG_B)));
      const before = JSON.stringify(frozen);
      expect(() => assessSession(sessionOf([frozen], { crank1: ENTERED }))).not.toThrow();
      expect(JSON.stringify(frozen)).toBe(before);
      expect(photoDiameterMm(frozen, bikeOf(ENTERED))).toBe(678); // il diametro in uso non è stato cambiato dal controllo
    });

    it('stessa discrepanza se l\'errore sta nel diametro effettivo misurato (738 mm invece di 678 mm) e con foto specchiata e ruotata', () => {
      const wrongEffective = withCalibration(mirror(shot('bike1', 90, 'right', 9, IMG_A)), { source: 'effective', effectiveDiameterMm: 738 });
      const r = checkCrankLength(wrongEffective, bikeOf(ENTERED), TOL);
      expect(r.values!.measuredMm).toBeCloseTo(170 * (738 / 678), 6);
      expect(r.values!.diffMm).toBeCloseTo(170 * (738 / 678) - 170, 6);
      expect(r.status).toBe('warning');
      expect(checkDiameter(wrongEffective, bikeOf(ENTERED), TOL).status).toBe('warning'); // +8.8% rispetto al nominale: segnalato anche qui
    });
  });

  describe('misura corretta: pedivella di 170 mm', () => {
    it('misura 170 mm e il controllo è superato', () => {
      const good = shot('bike1', 90, 'left', 7, IMG_B);
      const r = checkCrankLength(good, bikeOf(ENTERED), TOL);
      expect(r.values!.measuredMm).toBeCloseTo(170, 6);
      expect(r.values!.diffMm).toBeCloseTo(0, 6);
      expect(r.status).toBe('pass');
      expect(checkScale(good, bikeOf(ENTERED), r).message).toMatch(/È coerente con la lunghezza della pedivella/);
    });

    it('con le quattro foto corrette (versi e rotazioni diversi) tutte le foto superano tutti i controlli', () => {
      const assessment = assessSession(sessionOf(fourShots(), { crank1: ENTERED, crank2: ENTERED }));
      Object.values(assessment.photos).forEach((item) => {
        expect(item.level).toBe('coerente');
        expect(check(item, 'crank-length').values!.measuredMm).toBeCloseTo(170, 6);
      });
      expect(assessment.overall).toBe('coerente');
    });

    it('inserire 170 mm quando la pedivella misurata è 172,5 mm (differenza 1,4%) non genera falsi allarmi', () => {
      const r = checkCrankLength(photo('bike1', 90, 'right', 0, IMG_A), bikeOf(ENTERED), TOL);
      expect(r.status).toBe('pass');
    });
  });
});
