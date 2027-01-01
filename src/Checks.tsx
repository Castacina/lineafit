import { AlertTriangle, Check, CircleHelp } from 'lucide-react';
import { levelDescription, type CheckResult, type CheckStatus, type PhotoAssessment, type QualityLevel, type SessionAssessment } from './lib/checks';
import type { CheckTolerances } from './lib/types';

const STATUS_LABEL: Record<CheckStatus, string> = { error: 'Errore', warning: 'Avviso', 'not-run': 'Non eseguibile', pass: 'Superato' };
const STATUS_ORDER: CheckStatus[] = ['error', 'warning', 'not-run', 'pass'];

function StatusIcon({ status }: { status: CheckStatus }): JSX.Element {
  if (status === 'pass') return <Check size={15} />;
  if (status === 'not-run') return <CircleHelp size={15} />;
  return <AlertTriangle size={15} />;
}

/** Livello di qualità: calcolato dai controlli realmente eseguiti, mai inserito a mano. */
export function LevelPill({ level }: { level: QualityLevel }): JSX.Element {
  return <span className={`quality-pill ${level.replaceAll(' ', '-')}`} title={levelDescription(level)}>{level}</span>;
}

function CheckItem({ check }: { check: CheckResult }): JSX.Element {
  return <li className={`check-item is-${check.status}`}><StatusIcon status={check.status} /><div><strong>{check.label} · {STATUS_LABEL[check.status]}</strong><p>{check.message}</p>{check.limits && <p className="check-limits">{check.limits}</p>}</div></li>;
}

/** Elenco dei controlli di una foto: errori, avvisi e controlli non eseguibili sempre visibili con il motivo; i superati in coda. */
export function CheckList({ assessment }: { assessment?: PhotoAssessment }): JSX.Element | null {
  if (!assessment) return null;
  const sorted = [...assessment.checks].sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status));
  const open = sorted.filter((check) => check.status !== 'pass');
  const passed = sorted.filter((check) => check.status === 'pass');
  return <div className="check-block"><div className="check-summary"><LevelPill level={assessment.level} /> <span>{assessment.summary}</span></div>{open.length > 0 && <ul className="check-list">{open.map((check) => <CheckItem key={check.id} check={check} />)}</ul>}{passed.length > 0 && <details className="check-passed"><summary>Controlli superati ({passed.length})</summary><ul className="check-list">{passed.map((check) => <CheckItem key={check.id} check={check} />)}</ul></details>}</div>;
}

const BANNER_TITLE: Record<QualityLevel, string> = {
  coerente: 'Controlli geometrici superati',
  'con avvisi': 'Controlli geometrici: avvisi da verificare',
  'non coerente': 'Controlli geometrici: incoerenze rilevate',
  'non verificabile': 'Controlli geometrici incompleti',
};

/** Avviso di affidabilità sopra i risultati: una foto non è «affidabile» se i controlli non sono stati eseguiti e superati. */
export function QualityBanner({ assessment }: { assessment: SessionAssessment }): JSX.Element {
  const good = assessment.overall === 'coerente';
  return <div className={`callout ${good ? 'info' : 'warning'}`}>{good ? <Check size={18} /> : <AlertTriangle size={18} />}<div><strong>{BANNER_TITLE[assessment.overall]}</strong><p>{levelDescription(assessment.overall)} {assessment.summary}. Dettagli e motivi nei passi Parametri e Marker.</p></div></div>;
}

const ROWS: Array<{ label: string; warn: keyof CheckTolerances; error?: keyof CheckTolerances }> = [
  { label: 'Direzione pedivella · scarto (°)', warn: 'crankAngleWarnDeg', error: 'crankAngleErrorDeg' },
  { label: 'Lunghezza pedivella · scarto (%)', warn: 'crankLengthWarnPct', error: 'crankLengthErrorPct' },
  { label: 'Diametro effettivo vs nominale (%)', warn: 'effectiveVsNominalWarnPct' },
  { label: 'Scorcio pedivella 90°/180° (%)', warn: 'foreshorteningWarnPct' },
  { label: 'Segmenti anatomici tra foto (%)', warn: 'anatomyWarnPct', error: 'anatomyErrorPct' },
];

/** Soglie di segnalazione configurabili. Non indicano l'accuratezza delle misure. */
export function CheckSettingsPanel({ checks, onChange }: { checks: CheckTolerances; onChange: (patch: Partial<CheckTolerances>) => void }): JSX.Element {
  const field = (key: keyof CheckTolerances): JSX.Element => <input type="number" min="0.1" step="0.5" value={checks[key]} onChange={(event) => { const value = Number(event.target.value); if (Number.isFinite(value) && value > 0) onChange({ [key]: value }); }} aria-label={key} />;
  return <details className="threshold-panel"><summary>Soglie dei controlli geometrici</summary><div className="threshold-grid"><div className="threshold-row threshold-head"><span>Controllo</span><span>Avviso oltre</span><span>Errore oltre</span></div>{ROWS.map((row) => <div className="threshold-row" key={row.warn}><span>{row.label}</span>{field(row.warn)}{row.error ? field(row.error) : <span />}</div>)}</div><p className="threshold-note">Sono soglie di segnalazione, non indicano l’accuratezza delle misure. Se la soglia di errore è inferiore a quella di avviso vale quella di avviso.</p></details>;
}
