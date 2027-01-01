/**
 * Interfaccia dei controlli: rendering lato server dei componenti reali con valutazioni calcolate da `assessSession`.
 * Verifica che stati, motivi, campo obbligatorio e livelli siano davvero visibili. (Non sostituisce una prova nel browser.)
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CalibrationCard } from './App';
import { CheckList, CheckSettingsPanel, LevelPill, QualityBanner } from './Checks';
import { assessSession } from './lib/checks';
import { createInitialState } from './lib/session';
import { render, scene } from './lib/testFixtures';
import { DEFAULT_CHECK_TOLERANCES, type PhotoRecord, type Pose, type SessionState } from './lib/types';

const IMAGE = { width: 1800, height: 1500, wheelDiameterPx: 640, mc: { x: 0.45, y: 0.8 } };
const photo = (bikeKey: 'bike1' | 'bike2', pose: Pose, rotation = 0): PhotoRecord => ({ ...render(scene(pose), pose, 'right', rotation, IMAGE), id: `${bikeKey}-${pose}`, bikeKey });
function session(photos: PhotoRecord[]): SessionState {
  const state = createInitialState();
  state.bikes.bike1 = { ...state.bikes.bike1, etrto: '28-622', nominalDiameterMm: 678, crankLengthMm: 172.5 };
  state.bikes.bike2 = { ...state.bikes.bike2, etrto: '28-622', nominalDiameterMm: 678, crankLengthMm: 172.5 };
  state.photos = photos;
  return state;
}
const html = (element: JSX.Element): string => renderToStaticMarkup(element);
const noop = (): void => undefined;
const asyncNoop = async (): Promise<void> => undefined;

describe('elenco dei controlli', () => {
  const wrong = { ...photo('bike1', 90), calibration: { ...photo('bike1', 90).calibration, rotationDeg: 30 } };
  const withoutPedal = (() => { const p = photo('bike2', 90); const { pedal: _pedal, ...markers } = p.markers; return { ...p, markers }; })();
  const assessment = assessSession(session([wrong, photo('bike1', 180), withoutPedal, photo('bike2', 180)]));

  it('errore, avviso e non eseguibile sono distinti e mostrano il motivo specifico', () => {
    const errorHtml = html(<CheckList assessment={assessment.photos['bike1-90']} />);
    expect(errorHtml).toMatch(/check-item is-error/);
    expect(errorHtml).toMatch(/Posizione pedivella · Errore/);
    expect(errorHtml).toMatch(/scarto 30\.0°/);
    const missingHtml = html(<CheckList assessment={assessment.photos['bike2-90']} />);
    expect(missingHtml).toMatch(/check-item is-not-run/);
    expect(missingHtml).toMatch(/Non eseguibile/);
    expect(missingHtml).toMatch(/marker asse pedale/); // cosa manca
    expect(missingHtml).toMatch(/controlli non eseguibili/);
  });

  it('i controlli superati restano consultabili ma ripiegati; i limiti della prospettiva sono sempre mostrati', () => {
    const out = html(<CheckList assessment={assessment.photos['bike1-180']} />);
    expect(out).toMatch(/<details class="check-passed">/);
    expect(out).toMatch(/distorsione ottica/);
    expect(out).toMatch(/singola fotografia/);
  });

  it('il livello non è mai «coerente» per una foto con errori o con controlli non eseguibili', () => {
    expect(html(<LevelPill level={assessment.photos['bike1-90'].level} />)).toMatch(/non-coerente/);
    expect(html(<LevelPill level={assessment.photos['bike2-90'].level} />)).not.toMatch(/quality-pill coerente/);
    expect(html(<LevelPill level="coerente" />)).toMatch(/quality-pill coerente/);
  });

  it('nessuna traccia della vecchia etichetta «buona»', () => {
    const everything = [...Object.values(assessment.photos)].map((item) => html(<CheckList assessment={item} />)).join('');
    expect(everything).not.toMatch(/buona/i);
  });
});

describe('avviso di affidabilità sopra i risultati', () => {
  it('con dati mancanti non presenta le foto come affidabili e dice perché', () => {
    const banner = html(<QualityBanner assessment={assessSession(session([photo('bike1', 90)]))} />);
    expect(banner).toMatch(/callout warning/);
    expect(banner).toMatch(/Controlli geometrici incompleti/);
    expect(banner).toMatch(/non è presentata come geometricamente affidabile/);
    expect(banner).toMatch(/foto mancanti/);
  });

  it('tutti i controlli superati: messaggio positivo ma senza promettere accuratezza', () => {
    const banner = html(<QualityBanner assessment={assessSession(session([photo('bike1', 90), photo('bike1', 180, 4), photo('bike2', 90, -6), photo('bike2', 180)]))} />);
    expect(banner).toMatch(/callout info/);
    expect(banner).toMatch(/Controlli geometrici superati/);
    expect(banner).toMatch(/Non è una misura di accuratezza/);
  });
});

describe('scheda di calibrazione: diametro effettivo obbligatorio', () => {
  const bike = createInitialState().bikes.bike1;
  const card = (p: PhotoRecord, b = bike): string => html(<CalibrationCard photo={p} bike={b} assessment={assessSession(session([p])).photos[p.id]} onChange={noop} onRemove={asyncNoop} />);

  it('fonte «nominale»: nessun campo per il diametro effettivo; la fonte della scala è indicata', () => {
    const out = card(photo('bike1', 90));
    expect(out).not.toMatch(/obbligatorio/);
    expect(out).toMatch(/da ETRTO \(nominale\)/);
  });

  it('fonte «effettivo» senza valore: campo obbligatorio e non valido, scala «non calibrata», motivo e controllo in errore', () => {
    const p = { ...photo('bike1', 90), calibration: { ...photo('bike1', 90).calibration, source: 'effective' as const } };
    const out = card(p);
    expect(out).toMatch(/Diametro effettivo misurato \(mm\) · obbligatorio/);
    expect(out).toMatch(/required=""/);
    expect(out).toMatch(/is-invalid/);
    expect(out).toMatch(/aria-invalid="true"/);
    expect(out).toMatch(/non calibrata/);
    expect(out).toMatch(/Il diametro nominale non viene usato al suo posto/);
    expect(out).toMatch(/Diametro ruota · Errore/);
    expect(out).not.toMatch(/mm\/px<\/strong>/); // nessuna scala calcolata col nominale
  });

  it('fonte «effettivo» con il valore misurato: scala calcolata con quello e fonte indicata', () => {
    const p = { ...photo('bike1', 90), calibration: { ...photo('bike1', 90).calibration, source: 'effective' as const, effectiveDiameterMm: 690 } };
    const out = card(p);
    expect(out).toMatch(/diametro misurato per questa foto/);
    expect(out).toMatch(new RegExp(`${(690 / 640).toFixed(3)} mm/px`));
    expect(out).not.toMatch(/is-invalid/);
  });

  it('il valore effettivo della bici non viene più applicato a una foto impostata su «nominale»', () => {
    const out = card(photo('bike1', 90), { ...bike, effectiveDiameterMm: 800 });
    expect(out).toMatch(new RegExp(`${(678 / 640).toFixed(3)} mm/px`));
    expect(out).toMatch(/da ETRTO \(nominale\)/);
  });
});

describe('caso pedivella 170 mm con calibrazione errata (185 mm misurati)', () => {
  const real = { ...render({ ...scene(90), pedal: [170, 0] }, 90, 'right', 0, IMAGE), id: 'bike1-90', bikeKey: 'bike1' as const };
  const wrong: PhotoRecord = { ...real, calibration: { ...real.calibration, wheelDiameterPx: real.calibration.wheelDiameterPx / (185 / 170) } };
  const state = (p: PhotoRecord): SessionState => { const s = session([p]); s.bikes.bike1.crankLengthMm = 170; return s; };

  it('la scheda mostra la discrepanza di 15 mm con il motivo e NON mostra la foto come coerente', () => {
    const out = renderToStaticMarkup(<CalibrationCard photo={wrong} bike={state(wrong).bikes.bike1} assessment={assessSession(state(wrong)).photos['bike1-90']} onChange={noop} onRemove={asyncNoop} />);
    expect(out).toMatch(/quality-pill con-avvisi/);
    expect(out).not.toMatch(/quality-pill coerente/);
    expect(out).toMatch(/Lunghezza pedivella · Avviso/);
    expect(out).toMatch(/185\.0 mm contro 170\.0 mm inseriti \(\+15\.0 mm, 8\.8%\)/);
  });

  it('con la calibrazione corretta la stessa scheda non segnala la pedivella', () => {
    const out = renderToStaticMarkup(<CalibrationCard photo={real} bike={state(real).bikes.bike1} assessment={assessSession(state(real)).photos['bike1-90']} onChange={noop} onRemove={asyncNoop} />);
    expect(out).not.toMatch(/Lunghezza pedivella · Avviso/);
    expect(out).toMatch(/170\.0 mm contro 170\.0 mm inseriti/);
  });

  it('il banner sopra i risultati non dà la sessione per affidabile', () => {
    expect(renderToStaticMarkup(<QualityBanner assessment={assessSession(state(wrong))} />)).not.toMatch(/Controlli geometrici superati/);
  });
});

describe('soglie configurabili', () => {
  it('il pannello mostra tutte le soglie con i valori correnti e dichiara che non sono accuratezza', () => {
    const out = html(<CheckSettingsPanel checks={{ ...DEFAULT_CHECK_TOLERANCES, crankAngleWarnDeg: 11 }} onChange={noop} />);
    expect(out.match(/<input /g)).toHaveLength(8);
    expect(out).toMatch(/value="11"/);
    expect(out).toMatch(/non indicano l’accuratezza delle misure/);
  });
});
