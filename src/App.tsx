import { useEffect, useMemo, useRef, useState, type ChangeEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Activity, AlertTriangle, ArrowLeft, ArrowRight, BarChart3, Check, ChevronDown, CircleHelp, Download, FileImage, FileSpreadsheet, FileText, Gauge, Layers3, LockKeyhole, RefreshCw, RotateCcw, Save, Settings2, ShieldCheck, Trash2, Upload, WandSparkles, X } from 'lucide-react';
import { jsPDF } from 'jspdf';
import * as XLSX from 'xlsx';
import { buildMetricRows, getPhoto, inferFacing, metricRowsWithSimulation, metricsForPose, nominalWheelDiameter, objective, optimizeAdjustments, SIMULATION_ASSUMPTIONS, simulatePose, diameterSource, photoDiameterMm } from './lib/geometry';
import { deleteAllLocalData, deletePhotoBlob, exportSession, loadSession, parseSessionFile, putPhotoBlob, replaceSession, saveSession } from './lib/storage';
import { createAutosaver, type Autosaver, type SaveStatus } from './lib/autosave';
import { OverlayCanvas, exportOverlayPng, type OverlaySize } from './OverlayCanvas';
import { CheckList, CheckSettingsPanel, LevelPill, QualityBanner } from './Checks';
import { assessSession, type PhotoAssessment } from './lib/checks';
import { DEFAULT_OVERLAY_OPTIONS, type OverlayOptions } from './lib/overlay';
import { ALLOWED_IMAGE_TYPES, MAX_PHOTO_BYTES, createInitialState, newId } from './lib/session';
import { detectWheelFromUrl } from './lib/wheelDetect';
import { detectPoseFromUrl, mergeDetectedMarkers } from './lib/poseDetect';
import { MARKER_DEFINITIONS, MARKER_LABELS, MARKER_NAMES, POSES, type BikeConfig, type BikeKey, type Calibration, type Facing, type MarkerMap, type MarkerName, type MetricValue, type PhotoRecord, type Pose, type SessionState, type SimulationAdjustments } from './lib/types';

const steps = [
  { label: 'Acquisizione', description: 'Quattro foto statiche' },
  { label: 'Parametri', description: 'Bici e calibrazione' },
  { label: 'Marker', description: 'Conferma manuale' },
  { label: 'Confronto', description: 'Misure per posa' },
  { label: 'Overlay', description: 'Sovrapposizione' },
  { label: 'Ottimizzazione', description: 'Simulazione vincolata' },
  { label: 'Verifica', description: 'Nuova evidenza' },
  { label: 'Esporta', description: 'Report e dati' },
];

const SESSION_KEY = 'lineafit-session-id';

function getOrCreateSessionId(): string {
  try {
    const stored = localStorage.getItem(SESSION_KEY);
    if (stored) return stored;
    const fresh = newId();
    localStorage.setItem(SESSION_KEY, fresh);
    return fresh;
  } catch {
    return newId();
  }
}

function storageErrorText(error: unknown): string {
  if (error instanceof DOMException && error.name === 'QuotaExceededError') return 'Spazio del browser esaurito: esporta la sessione ed elimina i dati locali che non servono.';
  return 'Archivio locale non disponibile (navigazione privata o permessi del browser): i dati non vengono conservati. Esporta la sessione per non perdere il lavoro.';
}

function safeFileName(title: string): string {
  return title.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'sessione';
}

function App() {
  const [sessionId] = useState(getOrCreateSessionId);
  const [state, setState] = useState<SessionState>(createInitialState);
  const [activePose, setActivePose] = useState<Pose>(90);
  const [selectedMarker, setSelectedMarker] = useState<MarkerName>('mc');
  const [overlayOptions, setOverlayOptions] = useState<OverlayOptions>(DEFAULT_OVERLAY_OPTIONS);
  const overlaySizeRef = useRef<OverlaySize>({ width: 1000, height: 560 });
  const [selectedIteration, setSelectedIteration] = useState(0);
  const [booted, setBooted] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'warning' | 'error'; text: string } | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved');
  const [savedAt, setSavedAt] = useState<Date | undefined>(undefined);
  const [storageIssue, setStorageIssue] = useState(false);
  const [unpersistedPhotoIds, setUnpersistedPhotoIds] = useState<string[]>([]);
  const autosaverRef = useRef<Autosaver<SessionState> | null>(null);
  const errorShownRef = useRef(false);
  const unpersistedRef = useRef<string[]>([]);
  const [isBusy, setIsBusy] = useState(false);
  const [cloudInfoOpen, setCloudInfoOpen] = useState(false);
  const [optimizerRan, setOptimizerRan] = useState(false);
  const [optimizedSnapshot, setOptimizedSnapshot] = useState<SimulationAdjustments | null>(null);
  const [detectingPhotoId, setDetectingPhotoId] = useState<string | null>(null);
  const [verificationDraft, setVerificationDraft] = useState('');
  const importInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const autosaver = createAutosaver<SessionState>({
      save: (value) => saveSession(sessionId, value),
      onStatus: (status, info) => {
        setSaveStatus(status);
        if (info.savedAt) setSavedAt(info.savedAt);
        if (status === 'error') {
          if (!errorShownRef.current) { errorShownRef.current = true; setNotice({ type: 'warning', text: storageErrorText(info.error) }); }
        } else if (status === 'saved') {
          errorShownRef.current = false;
        }
      },
    });
    autosaverRef.current = autosaver;
    return () => { void autosaver.flush(); autosaver.dispose(); autosaverRef.current = null; };
  }, [sessionId]);

  useEffect(() => { unpersistedRef.current = unpersistedPhotoIds; }, [unpersistedPhotoIds]);

  // Le ultime modifiche non devono andare perse: salvataggio immediato quando la scheda passa in secondo piano o si chiude,
  // e avviso del browser se resta qualcosa non scritto.
  useEffect(() => {
    const flush = (): void => { void autosaverRef.current?.flush(); };
    const onVisibility = (): void => { if (document.visibilityState === 'hidden') flush(); };
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      flush();
      if (autosaverRef.current?.hasUnsaved() || unpersistedRef.current.length > 0) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function bootstrap(): Promise<void> {
      try {
        const loaded = await loadSession(sessionId);
        if (cancelled) return;
        if (loaded.state) { setState(loaded.state); autosaverRef.current?.setBaseline(loaded.state); }
        if (loaded.missingPhotos > 0) setNotice({ type: 'warning', text: `${loaded.missingPhotos} foto non risultano più nell'archivio locale e sono state tolte dalla sessione.` });
      } catch (error) {
        if (!cancelled) { setStorageIssue(true); setNotice({ type: 'warning', text: storageErrorText(error) }); }
      } finally {
        if (!cancelled) setBooted(true);
      }
    }
    void bootstrap();
    return () => { cancelled = true; };
  }, [sessionId]);

  useEffect(() => {
    if (booted) autosaverRef.current?.update(state);
  }, [booted, state]);

  const storageUnsafe = storageIssue || unpersistedPhotoIds.length > 0;
  const saveTone = storageUnsafe || saveStatus === 'error' ? 'is-error' : saveStatus === 'saving' ? 'is-saving' : saveStatus === 'pending' ? 'is-pending' : '';
  const savedTime = savedAt ? savedAt.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }) : '';
  const saveLabel = storageUnsafe ? { long: 'Non salvato · esporta la sessione', short: 'Non salvato' }
    : saveStatus === 'error' ? { long: 'Salvataggio non riuscito · nuovo tentativo…', short: 'Errore' }
    : saveStatus === 'saving' ? { long: 'Salvataggio…', short: 'Salvataggio…' }
    : saveStatus === 'pending' ? { long: 'Modifiche non ancora salvate…', short: 'Da salvare' }
    : { long: `Salvato su questo dispositivo${savedTime ? ` · ${savedTime}` : ''}`, short: 'Salvato' };
  const saveTitle = storageUnsafe ? 'L’archivio locale non conserva questi dati: usa Esporta sessione per non perderli.' : 'Le modifiche vengono salvate automaticamente nel browser di questo dispositivo.';
  const currentStep = state.activeStep;
  const currentIteration = selectedIteration;
  const initialPhotoCount = state.photos.filter((photo) => photo.iteration === 0).length;
  const hasFourInitialPhotos = initialPhotoCount === 4;
  const activeB2Photo = getPhoto(state.photos, 'bike2', activePose, currentIteration);
  const firstMetrics = metricsForPose(state.photos, state.bikes, activePose, 0);
  const readyForMeasurements = POSES.every((pose) => {
    const first = metricsForPose(state.photos, state.bikes, pose, 0);
    return first.bike1.complete && first.bike2.complete;
  });
  const missingForActivePose = firstMetrics.bike2.missing;

  function updateState(patch: Partial<SessionState>): void {
    setState((current) => ({ ...current, ...patch }));
  }

  function updateBike(bikeKey: BikeKey, patch: Partial<BikeConfig>): void {
    setState((current) => {
      const bike = { ...current.bikes[bikeKey], ...patch };
      if (patch.etrto !== undefined) bike.nominalDiameterMm = nominalWheelDiameter(patch.etrto);
      return { ...current, bikes: { ...current.bikes, [bikeKey]: bike } };
    });
  }

  function showNotice(text: string, type: 'success' | 'warning' | 'error' = 'success'): void {
    setNotice({ type, text });
    window.setTimeout(() => setNotice((current) => current?.text === text ? null : current), 4200);
  }

  async function handleUpload(file: File, bikeKey: BikeKey, pose: Pose, iteration: number): Promise<void> {
    if (!state.consentAcknowledged) {
      showNotice('Conferma il consenso al trattamento delle fotografie prima di caricarle.', 'warning');
      return;
    }
    if (!(ALLOWED_IMAGE_TYPES as readonly string[]).includes(file.type)) {
      showNotice('Formato non supportato. Usa JPG o PNG; HEIC è accettato solo se il dispositivo permette la conversione.', 'error');
      return;
    }
    if (file.size > MAX_PHOTO_BYTES) {
      showNotice('La foto supera il limite di 20 MB.', 'error');
      return;
    }
    setIsBusy(true);
    try {
      const existing = getPhoto(state.photos, bikeKey, pose, iteration);
      const nextPhoto = await createLocalPhoto(file, bikeKey, pose, iteration);
      let persisted = true;
      try {
        await putPhotoBlob(sessionId, nextPhoto.id, file);
      } catch (error) {
        persisted = false;
        setUnpersistedPhotoIds((ids) => [...ids, nextPhoto.id]);
        showNotice(storageErrorText(error), 'warning');
      }
      setState((current) => ({ ...current, photos: [...current.photos.filter((photo) => !(photo.bikeKey === bikeKey && photo.pose === pose && photo.iteration === iteration)), nextPhoto] }));
      if (existing) {
        setUnpersistedPhotoIds((ids) => ids.filter((id) => id !== existing.id));
        await deletePhotoBlob(existing.id).catch(() => undefined);
        if (existing.previewUrl) URL.revokeObjectURL(existing.previewUrl);
      }
      if (persisted) showNotice(file.type.includes('heic') || file.type.includes('heif') ? 'Foto caricata. Se l’anteprima non è disponibile, converti il file in JPG o PNG per continuare.' : 'Foto caricata. Ora calibra la ruota e conferma i marker.');
    } catch {
      showNotice('Non è stato possibile caricare la foto. Riprova con un file JPG o PNG.', 'error');
    } finally {
      setIsBusy(false);
    }
  }

  async function removePhoto(photo: PhotoRecord): Promise<void> {
    setIsBusy(true);
    try {
      await deletePhotoBlob(photo.id).catch(() => undefined);
      if (photo.previewUrl) URL.revokeObjectURL(photo.previewUrl);
      setUnpersistedPhotoIds((ids) => ids.filter((id) => id !== photo.id));
      setState((current) => ({ ...current, photos: current.photos.filter((item) => item.id !== photo.id) }));
      showNotice('Foto eliminata dalla sessione e dall’archivio locale.');
    } finally {
      setIsBusy(false);
    }
  }

  function updatePhoto(photoId: string, patch: Partial<PhotoRecord>): void {
    setState((current) => ({
      ...current,
      photos: current.photos.map((photo) => photo.id === photoId ? { ...photo, ...patch } : photo),
    }));
  }

  async function handleExport(): Promise<void> {
    setIsBusy(true);
    try {
      const blob = await exportSession(state);
      downloadBlob(blob, `lineafit-${safeFileName(state.title)}-${new Date().toISOString().slice(0, 10)}.lineafit.json`);
      showNotice('Sessione esportata con foto, marker, parametri e regolazioni.');
    } catch {
      showNotice('Esportazione non riuscita. Controlla che tutte le foto siano ancora disponibili.', 'error');
    } finally {
      setIsBusy(false);
    }
  }

  async function handleImport(file: File): Promise<void> {
    if (file.size > 600 * 1024 * 1024) { showNotice('Il file supera i 600 MB.', 'error'); return; }
    setIsBusy(true);
    try {
      const parsed = parseSessionFile(await file.text());
      if (!window.confirm('L’importazione sostituisce la sessione corrente, foto comprese. Vuoi continuare? (Esporta prima la sessione attuale se ti serve.)')) return;
      await replaceSession(sessionId, parsed);
      const loaded = await loadSession(sessionId);
      state.photos.forEach((photo) => { if (photo.previewUrl) URL.revokeObjectURL(photo.previewUrl); });
      if (loaded.state) { setState(loaded.state); autosaverRef.current?.setBaseline(loaded.state); }
      setUnpersistedPhotoIds([]);
      setSelectedIteration(0);
      setOptimizerRan(false);
      showNotice(`Sessione importata: ${parsed.photos.length} foto.`);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : 'Importazione non riuscita.', 'error');
    } finally {
      setIsBusy(false);
    }
  }

  async function handleDeleteAll(): Promise<void> {
    if (!window.confirm('Eliminare definitivamente dal browser tutte le foto e tutte le sessioni di LineaFit? L’operazione non è annullabile.')) return;
    try {
      await deleteAllLocalData();
      try { localStorage.removeItem(SESSION_KEY); } catch { /* ignora */ }
      window.location.reload();
    } catch (error) {
      showNotice(error instanceof Error ? error.message : 'Eliminazione non riuscita.', 'error');
    }
  }

  function updateMarker(photo: PhotoRecord, marker: MarkerName, x: number, y: number): void {
    const markers: MarkerMap = { ...photo.markers, [marker]: { x, y, source: 'manual', updatedAt: new Date().toISOString() } };
    updatePhoto(photo.id, { markers });
  }

  function removeMarker(photo: PhotoRecord, marker: MarkerName): void {
    const markers: MarkerMap = { ...photo.markers };
    delete markers[marker];
    updatePhoto(photo.id, { markers });
  }

  function updateCalibration(photo: PhotoRecord, patch: Partial<Calibration>): void {
    const next: Calibration = { ...photo.calibration, ...patch };
    if (patch.wheelDiameterPx !== undefined && next.wheelCircle && patch.wheelCircle === undefined) {
      next.wheelCircle = { ...next.wheelCircle, r: patch.wheelDiameterPx / 2, source: 'manual' };
    }
    updatePhoto(photo.id, { calibration: next });
  }

  async function handleDetectWheel(photo: PhotoRecord): Promise<void> {
    if (!photo.previewUrl || photo.mimeType.includes('heic') || photo.mimeType.includes('heif')) {
      showNotice('Impossibile analizzare questa foto: convertila prima in JPG o PNG.', 'warning');
      return;
    }
    setDetectingPhotoId(photo.id);
    try {
      const result = await detectWheelFromUrl(photo.previewUrl);
      if (!result.detected || !result.diameterPx || result.centerX === undefined || result.centerY === undefined || !result.radiusPx) {
        showNotice(result.reason, 'warning');
        return;
      }
      const roundedDiameter = Math.round(result.diameterPx);
      const hasExisting = photo.calibration.wheelDiameterPx > 0;
      if (hasExisting) {
        const ok = window.confirm(
          `Rilevato diametro ruota di ${roundedDiameter} px (copertura arco ${Math.round(result.arcCoverage * 100)}%, affidabilità ${result.reliability === 'high' ? 'alta' : result.reliability === 'medium' ? 'media' : 'bassa'}).\n\nVuoi sostituire il valore attuale (${photo.calibration.wheelDiameterPx} px)?`,
        );
        if (!ok) {
          showNotice('Valore manuale mantenuto invariato.', 'success');
          return;
        }
      }
      updatePhoto(photo.id, {
        calibration: {
          ...photo.calibration,
          wheelDiameterPx: roundedDiameter,
          wheelCircle: {
            cx: result.centerX,
            cy: result.centerY,
            r: result.radiusPx,
            source: 'auto',
            confidence: result.confidence,
            ...(result.reliability !== 'none' ? { reliability: result.reliability } : {}),
            arcCoverage: result.arcCoverage,
          },
        },
      });
      const warnSuffix = result.warnings.length ? ` · Attenzione: ${result.warnings[0]}` : '';
      showNotice(`Ruota rilevata: ${roundedDiameter} px (arco ${Math.round(result.arcCoverage * 100)}%). Controlla e correggi se necessario${warnSuffix}`, result.reliability === 'low' ? 'warning' : 'success');
    } catch (error) {
      showNotice(error instanceof Error ? error.message : 'Rilevamento ruota non riuscito.', 'error');
    } finally {
      setDetectingPhotoId(null);
    }
  }

  async function handleDetectPose(photo: PhotoRecord): Promise<void> {
    if (!photo.previewUrl || photo.mimeType.includes('heic') || photo.mimeType.includes('heif')) {
      showNotice('Impossibile analizzare questa foto: convertila prima in JPG o PNG.', 'warning');
      return;
    }
    const confirmedNotice = window.confirm(
      'Il riconoscimento automatico dei punti anatomici usa MediaPipe Pose Landmarker localmente nel browser.\n\n• La fotografia NON viene inviata a nessun server esterno.\n• Alla prima esecuzione viene scaricato su richiesta il modello open-source (~5,8 MB).\n• Tutti i marker restano modificabili manualmente.\n\nVuoi procedere?',
    );
    if (!confirmedNotice) return;

    setDetectingPhotoId(photo.id);
    try {
      const result = await detectPoseFromUrl(photo.previewUrl, photo.calibration.facing);
      if (!result.detected) {
        showNotice(result.reason, 'warning');
        return;
      }
      const existingManualCount = Object.values(photo.markers).filter((m) => m?.source === 'manual').length;
      let overwriteManual = false;
      if (existingManualCount > 0) {
        overwriteManual = window.confirm(
          `Sono presenti ${existingManualCount} marker già confermati manualmente.\n\nPremi OK per sostituirli con le nuove stime AI, oppure Annulla per riempire solo i marker mancanti/stimati.`,
        );
      }
      const { merged, applied, skippedManual } = mergeDetectedMarkers(photo.markers, result.markers, overwriteManual);
      updatePhoto(photo.id, { markers: merged });
      const parts = [`Applicati ${applied.length} marker stimati (lato ${result.sideUsed === 'right' ? 'destro' : 'sinistro'})`];
      if (skippedManual.length > 0) parts.push(`${skippedManual.length} manuali preservati`);
      if (result.missingMarkers.length > 0) parts.push(`${result.missingMarkers.length} non visibili da inserire a mano`);
      showNotice(`${parts.join(' · ')}.`, result.warnings.length > 0 ? 'warning' : 'success');
    } catch (error) {
      showNotice(
        error instanceof Error
          ? `Riconoscimento AI non disponibile (${error.message}). Puoi continuare inserendo i marker manualmente.`
          : 'Riconoscimento AI non riuscito. Puoi continuare inserendo i marker manualmente.',
        'warning',
      );
    } finally {
      setDetectingPhotoId(null);
    }
  }

  function runOptimization(): void {
    if (!readyForMeasurements) {
      showNotice('Completa e conferma i marker di entrambe le pose prima di ottimizzare.', 'warning');
      return;
    }
    const reference = POSES.map((pose) => metricsForPose(state.photos, state.bikes, pose, 0).bike1);
    const measured = POSES.map((pose) => metricsForPose(state.photos, state.bikes, pose, 0).bike2);
    const optimized = optimizeAdjustments(reference, measured, state.simulation, state.tolerances);
    updateState({ simulation: optimized });
    setOptimizedSnapshot(optimized);
    setOptimizerRan(true);
    showNotice('Suggerimento calcolato sui dati confermati e sui limiti impostati. È una simulazione da verificare fisicamente.');
  }

  function resetSimulation(): void {
    updateState({ simulation: { ...state.simulation, saddleVertical: 0, saddleHorizontal: 0, handlebarVertical: 0, handlebarHorizontal: 0 } });
    setOptimizerRan(false);
  }

  function restoreOptimized(): void {
    if (!optimizedSnapshot) return;
    updateState({ simulation: { ...state.simulation, saddleVertical: optimizedSnapshot.saddleVertical, saddleHorizontal: optimizedSnapshot.saddleHorizontal, handlebarVertical: optimizedSnapshot.handlebarVertical, handlebarHorizontal: optimizedSnapshot.handlebarHorizontal } });
    showNotice('Ripristinata l’ultima configurazione suggerita dall’ottimizzatore.');
  }

  function goToStep(step: number): void {
    updateState({ activeStep: Math.max(0, Math.min(steps.length - 1, step)) });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function downloadCsv(): void {
    const rows = allComparisonRows(state);
    const meta = [
      ['Sessione', state.title, 'Generato il', new Date().toISOString()],
      ['Sistema di riferimento', REFERENCE_FRAME_TEXT],
      ['Verso di marcia', facingSummary(state)],
      ['Bici 1', `${state.bikes.bike1.name} (${state.bikes.bike1.type})`, `ETRTO ${state.bikes.bike1.etrto} (${state.bikes.bike1.nominalDiameterMm} mm)`, `Pedivella ${state.bikes.bike1.crankLengthMm} mm`],
      ['Bici 2', `${state.bikes.bike2.name} (${state.bikes.bike2.type})`, `ETRTO ${state.bikes.bike2.etrto} (${state.bikes.bike2.nominalDiameterMm} mm)`, `Pedivella ${state.bikes.bike2.crankLengthMm} mm`],
      ['Regolazioni simulate (mm)', `Sella V ${state.simulation.saddleVertical}`, `Sella O ${state.simulation.saddleHorizontal}`, `Manubrio V ${state.simulation.handlebarVertical}`, `Manubrio O ${state.simulation.handlebarHorizontal}`],
      [],
    ];
    const header = ['Posa', 'Metrica', 'Unità', 'Bici 1 misurata', 'Bici 2 misurata', 'Bici 2 simulata', 'Differenza Bici 2-Bici 1', 'Differenza assoluta', 'Tolleranza', 'Stato'];
    const body = rows.map((row) => [row.pose, row.metric.label, row.metric.unit, formatNumber(row.metric.bike1), formatNumber(row.metric.bike2), formatNumber(row.metric.simulated), formatNumber(signedDifference(row.metric.bike2, row.metric.bike1)), formatNumber(absoluteDifference(row.metric.bike2, row.metric.bike1)), formatNumber(row.metric.tolerance), statusFor(row.metric.bike2, row.metric.bike1, row.metric.tolerance)]);
    const csv = [...meta, header, ...body].map((line) => line.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(';')).join('\n');
    downloadBlob(new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8' }), `lineafit-${safeFileName(state.title)}.csv`);
  }

  function downloadXlsx(): void {
    const rows = allComparisonRows(state).map((row) => ({ Posa: `${row.pose}°`, Metrica: row.metric.label, Unità: row.metric.unit, 'Bici 1 misurata': row.metric.bike1 ?? '', 'Bici 2 misurata': row.metric.bike2 ?? '', 'Bici 2 simulata': row.metric.simulated ?? '', 'Differenza firmata': signedDifference(row.metric.bike2, row.metric.bike1) ?? '', 'Differenza assoluta': absoluteDifference(row.metric.bike2, row.metric.bike1) ?? '', Tolleranza: row.metric.tolerance, Stato: statusFor(row.metric.bike2, row.metric.bike1, row.metric.tolerance) }));
    const book = XLSX.utils.book_new();
    const sheet = XLSX.utils.json_to_sheet(rows);
    XLSX.utils.book_append_sheet(book, sheet, 'Misure');
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(referenceSheetRows(state)), 'Riferimento');
    XLSX.writeFile(book, `lineafit-${safeFileName(state.title)}.xlsx`);
  }

  function downloadPdf(): void {
    const pdf = new jsPDF({ unit: 'mm', format: 'a4' });
    const drawFooter = (): void => {
      pdf.setFontSize(7.5);
      pdf.setTextColor(124, 86, 39);
      pdf.text('Nota: le misure sono 2D fotografiche. Le regolazioni simulate non sono dati osservati e devono essere verificate con nuove foto.', 16, 287);
    };
    pdf.setFillColor(16, 40, 63);
    pdf.rect(0, 0, 210, 28, 'F');
    pdf.setTextColor(255, 255, 255);
    pdf.setFontSize(18);
    pdf.text('LineaFit', 16, 13);
    pdf.setFontSize(9);
    pdf.text('Report di trasferimento del bike fitting · Specifica V4.0', 16, 20);
    pdf.setTextColor(16, 40, 63);
    pdf.setFontSize(11);
    pdf.text(state.title, 16, 38);
    pdf.setFontSize(8);
    pdf.setTextColor(75, 91, 105);
    pdf.text(`Generato il ${new Date().toLocaleDateString('it-IT')} · Sessione ${sessionId.slice(0, 8)}`, 16, 44);
    pdf.text(`Bici 1: ${state.bikes.bike1.name} · ${state.bikes.bike1.type} · ETRTO ${state.bikes.bike1.etrto} · pedivella ${state.bikes.bike1.crankLengthMm} mm`, 16, 49);
    pdf.text(`Bici 2: ${state.bikes.bike2.name} · ${state.bikes.bike2.type} · ETRTO ${state.bikes.bike2.etrto} · pedivella ${state.bikes.bike2.crankLengthMm} mm`, 16, 54);
    pdf.text(REFERENCE_FRAME_TEXT, 16, 59);
    pdf.text(facingSummary(state), 16, 64);
    const quality = assessSession(state);
    const qualityLines = pdf.splitTextToSize(`Controlli geometrici: ${quality.overall}. ${quality.summary}.`, 178) as string[];
    pdf.text(qualityLines, 16, 69);
    let y = 74 + qualityLines.length * 3.5;

    // Funzione obiettivo J e regolazioni simulate
    const refList = POSES.map((pose) => metricsForPose(state.photos, state.bikes, pose, 0).bike1);
    const measList = POSES.map((pose) => metricsForPose(state.photos, state.bikes, pose, 0).bike2);
    const zeroSim = measList.map((m) => simulatePose(m, { ...state.simulation, saddleVertical: 0, saddleHorizontal: 0, handlebarVertical: 0, handlebarHorizontal: 0 }));
    const currSim = measList.map((m) => simulatePose(m, state.simulation));
    const jInit = objective(refList, measList, zeroSim, state.tolerances);
    const jCurr = objective(refList, measList, currSim, state.tolerances);
    pdf.setTextColor(16, 40, 63);
    pdf.setFontSize(8.5);
    pdf.text(`Regolazioni simulate (mm): Sella V ${state.simulation.saddleVertical >= 0 ? '+' : ''}${state.simulation.saddleVertical} · Sella O ${state.simulation.saddleHorizontal >= 0 ? '+' : ''}${state.simulation.saddleHorizontal} · Manubrio V ${state.simulation.handlebarVertical >= 0 ? '+' : ''}${state.simulation.handlebarVertical} · Manubrio O ${state.simulation.handlebarHorizontal >= 0 ? '+' : ''}${state.simulation.handlebarHorizontal}`, 16, y);
    y += 4.5;
    pdf.text(`Funzione obiettivo J (più bassa = migliore corrispondenza): iniziale ${Number.isFinite(jInit) ? jInit.toFixed(2) : '—'} · attuale ${Number.isFinite(jCurr) ? jCurr.toFixed(2) : '—'} · tolleranze: ±${state.tolerances.angleDeg}° / ±${state.tolerances.coordinateMm} mm`, 16, y);
    y += 7;

    POSES.forEach((pose) => {
      if (y > 255) { drawFooter(); pdf.addPage(); y = 18; }
      pdf.setTextColor(16, 40, 63);
      pdf.setFontSize(11);
      pdf.text(`Posa ${pose}° · Misurato vs Simulato`, 16, y);
      y += 5;
      pdf.setFontSize(7.5);
      pdf.setTextColor(16, 40, 63);
      pdf.text('Metrica', 16, y);
      pdf.text('Bici 1', 78, y);
      pdf.text('Bici 2', 98, y);
      pdf.text('Sim.', 118, y);
      pdf.text('Δ / |Δ|', 138, y);
      pdf.text('Toll.', 164, y);
      pdf.text('Stato', 178, y);
      y += 4;
      allComparisonRows(state).filter((row) => row.pose === pose).forEach((row) => {
        if (y > 276) { drawFooter(); pdf.addPage(); y = 18; }
        const diff = signedDifference(row.metric.bike2, row.metric.bike1);
        const absD = absoluteDifference(row.metric.bike2, row.metric.bike1);
        pdf.setTextColor(55, 68, 81);
        pdf.text(row.metric.label.slice(0, 34), 16, y);
        pdf.text(`${formatNumber(row.metric.bike1)}`, 78, y);
        pdf.text(`${formatNumber(row.metric.bike2)}`, 98, y);
        pdf.text(`${formatNumber(row.metric.simulated)}`, 118, y);
        pdf.text(`${formatNumber(diff)} / ${formatNumber(absD)}`, 138, y);
        pdf.text(`±${formatNumber(row.metric.tolerance)}`, 164, y);
        pdf.text(statusFor(row.metric.bike2, row.metric.bike1, row.metric.tolerance).replace(' tolleranza', ''), 178, y);
        y += 4.3;
      });
      y += 5;
    });
    drawFooter();
    pdf.save(`lineafit-${safeFileName(state.title)}.pdf`);
  }

  async function downloadPng(): Promise<void> {
    const photo1 = getPhoto(state.photos, 'bike1', activePose, 0);
    const photo2 = getPhoto(state.photos, 'bike2', activePose, 0);
    if (!photo1?.previewUrl && !photo2?.previewUrl) {
      showNotice('Carica almeno una foto per generare la sovrapposizione.', 'warning');
      return;
    }
    setIsBusy(true);
    try {
      // Stessa scena e stesso disegno dell'anteprima, alle stesse dimensioni logiche dell'ultima visualizzazione.
      const blob = await exportOverlayPng({ state, pose: activePose, options: overlayOptions, size: overlaySizeRef.current });
      if (!blob) throw new Error('PNG non generato');
      downloadBlob(blob, `lineafit-sovrapposizione-${activePose}.png`);
      showNotice('PNG esportato: è la sovrapposizione mostrata a schermo, con didascalia di parametri e stato.');
    } catch {
      showNotice('Esportazione PNG non riuscita.', 'error');
    } finally {
      setIsBusy(false);
    }
  }

  function renderStep(): JSX.Element {
    switch (currentStep) {
      case 0: return <AcquisitionStep state={state} hasFourInitialPhotos={hasFourInitialPhotos} onUpload={handleUpload} onRemove={removePhoto} onConsent={(value) => updateState({ consentAcknowledged: value })} isBusy={isBusy} />;
      case 1: return <ParametersStep state={state} activePose={activePose} detectingPhotoId={detectingPhotoId} onBikeChange={updateBike} onCalibration={updateCalibration} onDetectWheel={handleDetectWheel} onChecksChange={(patch) => updateState({ checks: { ...state.checks, ...patch } })} onPoseChange={setActivePose} onRemove={removePhoto} />;
      case 2: return <MarkersStep state={state} activePose={activePose} selectedMarker={selectedMarker} detectingPhotoId={detectingPhotoId} onPoseChange={setActivePose} onMarkerSelect={setSelectedMarker} onMarkerChange={updateMarker} onMarkerRemove={removeMarker} onDetectPose={handleDetectPose} onImageSize={(photo, width, height) => updatePhoto(photo.id, { width, height, calibration: { ...photo.calibration, imageWidthPx: width, imageHeightPx: height } })} />;
      case 3: return <ComparisonStep state={state} activePose={activePose} onPoseChange={setActivePose} />;
      case 4: return <OverlayStep state={state} activePose={activePose} options={overlayOptions} onPoseChange={setActivePose} onOptionsChange={setOverlayOptions} onSize={(size) => { overlaySizeRef.current = size; }} onDownload={downloadPng} />;
      case 5: return <OptimizationStep state={state} activePose={activePose} optimizerRan={optimizerRan} hasOptimizedSnapshot={optimizedSnapshot !== null} onPoseChange={setActivePose} onChange={(patch) => updateState({ simulation: { ...state.simulation, ...patch } })} onToleranceChange={(patch) => updateState({ tolerances: { ...state.tolerances, ...patch } })} onWeightChange={(key, value) => updateState({ tolerances: { ...state.tolerances, weights: { ...state.tolerances.weights, [key]: value } } })} onLimitChange={(key, value) => updateState({ simulation: { ...state.simulation, limits: { ...state.simulation.limits, [key]: value } } })} onRun={runOptimization} onReset={resetSimulation} onRestoreOptimized={restoreOptimized} />;
      case 6: return <VerificationStep state={state} verificationDraft={verificationDraft} selectedIteration={selectedIteration} selectedMarker={selectedMarker} detectingPhotoId={detectingPhotoId} onDraftChange={setVerificationDraft} onSelectIteration={setSelectedIteration} onUpload={handleUpload} onRemove={removePhoto} onCreateIteration={() => createIteration(state, verificationDraft, updateState)} onCalibration={updateCalibration} onDetectWheel={handleDetectWheel} onMarkerSelect={setSelectedMarker} onMarkerChange={updateMarker} onMarkerRemove={removeMarker} onDetectPose={handleDetectPose} onImageSize={(photo, width, height) => updatePhoto(photo.id, { width, height, calibration: { ...photo.calibration, imageWidthPx: width, imageHeightPx: height } })} isBusy={isBusy} />;
      default: return <ExportStep state={state} onCsv={downloadCsv} onXlsx={downloadXlsx} onPdf={downloadPdf} onPng={downloadPng} />;
    }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-lockup">
          <div className="brand-mark"><Activity size={21} strokeWidth={2.4} /></div>
          <div><strong>LineaFit</strong><span>bike fitting transfer</span></div>
        </div>
        <div className="topbar-actions">
          <div className={`save-state ${saveTone}`} role="status" aria-live="polite" title={saveTitle}><span className="save-dot" /><span className="save-label-long">{saveLabel.long}</span><span className="save-label-short">{saveLabel.short}</span></div>
          <button className="icon-button" aria-label="Esporta sessione" title="Esporta sessione (foto, marker, parametri)" onClick={() => void handleExport()} disabled={isBusy}><Download size={18} /></button>
          <button className="icon-button" aria-label="Importa sessione" title="Importa sessione" onClick={() => importInputRef.current?.click()} disabled={isBusy}><Upload size={18} /></button>
          <input ref={importInputRef} type="file" accept=".json,application/json" hidden onChange={(event) => { const file = event.target.files?.[0]; if (file) void handleImport(file); event.target.value = ''; }} />
          <button className="icon-button" aria-label="Informazioni privacy" onClick={() => setCloudInfoOpen(true)}><LockKeyhole size={18} /></button>
        </div>
      </header>

      <main className="workspace">
        <section className="intro-strip">
          <div>
            <p className="eyebrow">WORKFLOW V4.0 · DATI TRACCIABILI</p>
            <h1>Trasferisci il tuo bike fitting<br /><em>con evidenze, non supposizioni.</em></h1>
            <p className="intro-copy">Una sessione guidata per confrontare due biciclette con due pose statiche. Ogni risultato distingue dati misurati, marker stimati e simulazioni.</p>
          </div>
          <div className="session-card">
            <span className="session-label">SESSIONE CORRENTE</span>
            <input value={state.title} onChange={(event) => updateState({ title: event.target.value })} aria-label="Nome sessione" />
            <span className="session-id">ID {sessionId.slice(0, 8)}…</span>
          </div>
        </section>

        <nav className="stepper" aria-label="Avanzamento della sessione">
          {steps.map((step, index) => (
            <button key={step.label} className={`step-item ${index === currentStep ? 'active' : ''} ${index < currentStep ? 'complete' : ''}`} onClick={() => goToStep(index)}>
              <span className="step-number">{index < currentStep ? <Check size={14} /> : index + 1}</span>
              <span><strong>{step.label}</strong><small>{step.description}</small></span>
            </button>
          ))}
        </nav>

        {notice && <div className={`notice ${notice.type}`} role="status"><span>{notice.type === 'success' ? <Check size={17} /> : <AlertTriangle size={17} />}</span>{notice.text}<button onClick={() => setNotice(null)} aria-label="Chiudi messaggio"><X size={15} /></button></div>}

        <section className="content-card">
          <div className="content-heading">
            <div><span className="section-kicker">PASSO {String(currentStep + 1).padStart(2, '0')}</span><h2>{steps[currentStep].label}</h2><p>{steps[currentStep].description}</p></div>
            <div className="legend-inline"><span className="legend-dot blue" />Bici 1 <span className="legend-dot orange" />Bici 2</div>
          </div>
          {renderStep()}
        </section>

        <footer className="flow-footer">
          <button className="button ghost" onClick={() => goToStep(currentStep - 1)} disabled={currentStep === 0}><ArrowLeft size={17} />Indietro</button>
          <span className="footer-note">{readyForMeasurements ? 'Marker completi: misure calcolabili' : `${missingForActivePose.length} marker da confermare nella posa ${activePose}°`}</span>
          <button className="button primary" onClick={() => goToStep(currentStep + 1)} disabled={currentStep === steps.length - 1}>{currentStep === 6 ? 'Vai alle esportazioni' : 'Continua'}<ArrowRight size={17} /></button>
        </footer>
      </main>

      {cloudInfoOpen && <div className="modal-backdrop" role="presentation" onClick={() => setCloudInfoOpen(false)}><div className="modal" role="dialog" aria-modal="true" onClick={(event) => event.stopPropagation()}><div className="modal-icon"><ShieldCheck size={23} /></div><h3>Privacy e provenienza dei dati</h3><p>Foto e dati restano solo in questo browser, su questo dispositivo: non vengono inviati a nessun server né a servizi esterni e non serve registrarsi. Cancellare i dati del sito o usare la navigazione privata elimina la sessione: con «Esporta» ottieni una copia completa (foto, marker, parametri, regolazioni) da reimportare.</p><p>Le coordinate manuali sono marcate come <strong>misurate/confermate</strong>; le posture calcolate dopo una regolazione sono sempre <strong>simulate</strong> e non sostituiscono la verifica con nuove foto.</p><button className="button secondary full danger-text" onClick={() => void handleDeleteAll()}><Trash2 size={16} />Elimina tutti i dati locali</button><button className="button primary full" onClick={() => setCloudInfoOpen(false)}>Ho capito</button></div></div>}
    </div>
  );
}

function AcquisitionStep({ state, hasFourInitialPhotos, onUpload, onRemove, onConsent, isBusy }: { state: SessionState; hasFourInitialPhotos: boolean; onUpload: (file: File, bike: BikeKey, pose: Pose, iteration: number) => Promise<void>; onRemove: (photo: PhotoRecord) => Promise<void>; onConsent: (value: boolean) => void; isBusy: boolean }): JSX.Element {
  const uploadLocked = !state.consentAcknowledged;
  return <div className="step-body"><div className="callout info"><CircleHelp size={18} /><div><strong>Protocollo di acquisizione</strong><p>Per ogni bici carica due foto laterali dal lato trasmissione: pedivella a 90° in avanti e a 180° verso il basso. L’atleta deve restare seduto e usare la stessa impugnatura.</p></div></div><label className="privacy-check first"><input type="checkbox" checked={state.consentAcknowledged} onChange={(event) => onConsent(event.target.checked)} /><span>Confermo di avere il consenso a trattare queste fotografie personali. Restano su questo dispositivo e non vengono inviate a servizi esterni. Comprendo che il risultato è una valutazione fotografica 2D, non una diagnosi.</span></label><div className="upload-grid">{(['bike1', 'bike2'] as BikeKey[]).map((bike) => <div className={`bike-upload-card ${bike}`} key={bike}><div className="card-top"><div><span className="bike-chip">{bike === 'bike1' ? '01' : '02'}</span><h3>{state.bikes[bike].name}</h3></div><span className="upload-count">{state.photos.filter((photo) => photo.bikeKey === bike && photo.iteration === 0).length}/2 foto</span></div><div className="pose-upload-row">{POSES.map((pose) => <UploadSlot key={pose} bikeKey={bike} pose={pose} photo={getPhoto(state.photos, bike, pose, 0)} onUpload={onUpload} onRemove={onRemove} isBusy={isBusy} uploadLocked={uploadLocked} />)}</div></div>)}</div>{uploadLocked ? <div className="muted-hint">Spunta il consenso qui sopra per abilitare il caricamento delle foto.</div> : hasFourInitialPhotos ? <div className="ready-banner"><Check size={18} /><strong>Le quattro foto iniziali sono presenti.</strong><span>Continua con i parametri e la calibrazione indipendente di ogni scatto.</span></div> : <div className="muted-hint">Servono esattamente quattro foto iniziali: due per ogni bicicletta.</div>}</div>;
}

function UploadSlot({ bikeKey, pose, photo, onUpload, onRemove, isBusy, uploadLocked }: { bikeKey: BikeKey; pose: Pose; photo?: PhotoRecord; onUpload: (file: File, bike: BikeKey, pose: Pose, iteration: number) => Promise<void>; onRemove: (photo: PhotoRecord) => Promise<void>; isBusy: boolean; uploadLocked: boolean }): JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null);
  function choose(event: ChangeEvent<HTMLInputElement>): void { const file = event.target.files?.[0]; if (file) void onUpload(file, bikeKey, pose, 0); event.target.value = ''; }
  const isHeic = Boolean(photo && (photo.mimeType.includes('heic') || photo.mimeType.includes('heif')));
  return <div className={`upload-slot ${photo ? 'has-photo' : ''}`}><input ref={inputRef} type="file" accept="image/jpeg,image/png,image/heic,image/heif" onChange={choose} hidden /><div className="upload-preview">{photo?.previewUrl && !isHeic ? <img src={photo.previewUrl} alt={`Foto ${bikeKey} posa ${pose} gradi`} /> : <div className="photo-placeholder"><FileImage size={24} /><span>{isHeic ? 'HEIC: converti in JPG/PNG (su iPhone: Impostazioni → Fotocamera → Formati → Più compatibile)' : 'JPG o PNG'}</span></div>}</div><div className="upload-meta"><div><strong>Posa {pose}°</strong><small>{pose === 90 ? 'Pedivella orizzontale avanti' : 'Pedivella verticale in basso'}</small></div>{photo ? <button className="small-icon danger" onClick={() => void onRemove(photo)} disabled={isBusy} aria-label="Elimina foto"><Trash2 size={16} /></button> : <button className="button small" onClick={() => inputRef.current?.click()} disabled={isBusy || uploadLocked}><Upload size={15} />Carica</button>}</div></div>;
}

function ParametersStep({ state, activePose, detectingPhotoId, onBikeChange, onCalibration, onDetectWheel, onChecksChange, onPoseChange, onRemove }: { state: SessionState; activePose: Pose; detectingPhotoId: string | null; onBikeChange: (bike: BikeKey, patch: Partial<BikeConfig>) => void; onCalibration: (photo: PhotoRecord, patch: Partial<Calibration>) => void; onDetectWheel: (photo: PhotoRecord) => Promise<void>; onChecksChange: (patch: Partial<SessionState['checks']>) => void; onPoseChange: (pose: Pose) => void; onRemove: (photo: PhotoRecord) => Promise<void> }): JSX.Element {
  const assessment = assessSession(state);
  return <div className="step-body"><div className="two-columns">{(['bike1', 'bike2'] as BikeKey[]).map((bike) => <BikeParameters key={bike} bikeKey={bike} bike={state.bikes[bike]} onChange={onBikeChange} />)}</div><div className="subsection-heading"><div><span className="section-kicker">CALIBRAZIONE PER FOTO</span><h3>Una scala indipendente per ogni scatto</h3></div><PoseTabs activePose={activePose} onChange={onPoseChange} /></div><div className="calibration-list">{(['bike1', 'bike2'] as BikeKey[]).map((bike) => { const photo = getPhoto(state.photos, bike, activePose, 0); return <CalibrationCard key={bike} photo={photo} bike={state.bikes[bike]} assessment={photo ? assessment.photos[photo.id] : undefined} isDetecting={Boolean(photo && detectingPhotoId === photo.id)} onChange={onCalibration} onDetectWheel={onDetectWheel} onRemove={onRemove} />; })}</div><CheckSettingsPanel checks={state.checks} onChange={onChecksChange} /><div className="callout warning"><AlertTriangle size={18} /><div><strong>Limiti della scala fotografica</strong><p>La ruota fornisce una scala nominale approssimata. Prospettiva, piani diversi tra ruota e articolazioni e distorsioni ottiche non sono eliminabili con la sola calibrazione. I controlli segnalano le incoerenze verificabili e dicono quando mancano i dati per eseguirli; non misurano l’accuratezza.</p></div></div></div>;
}

function BikeParameters({ bikeKey, bike, onChange }: { bikeKey: BikeKey; bike: BikeConfig; onChange: (bike: BikeKey, patch: Partial<BikeConfig>) => void }): JSX.Element {
  return <div className={`parameter-card ${bikeKey}`}><div className="card-top"><div><span className="bike-chip">{bikeKey === 'bike1' ? '01' : '02'}</span><h3>{bike.name}</h3></div><Gauge size={20} /></div><label>Nome visualizzato<input value={bike.name} onChange={(event) => onChange(bikeKey, { name: event.target.value })} /></label><div className="field-row"><label>Tipologia<select value={bike.type} onChange={(event) => onChange(bikeKey, { type: event.target.value as BikeConfig['type'] })}><option value="corsa">Corsa</option><option value="gravel">Gravel</option><option value="MTB">MTB</option></select></label><label>Pedivella (mm)<input type="number" min="1" step="0.5" value={bike.crankLengthMm} onChange={(event) => onChange(bikeKey, { crankLengthMm: Number(event.target.value) })} /></label></div><label>Formato ETRTO<input value={bike.etrto} placeholder="es. 28-622" onChange={(event) => onChange(bikeKey, { etrto: event.target.value })} /></label><div className="computed-value"><span>Diametro nominale approssimato</span><strong>{bike.nominalDiameterMm > 0 ? `${bike.nominalDiameterMm.toFixed(0)} mm` : 'Formato da verificare'}</strong></div><label>Diametro effettivo misurato (opzionale · usato solo dalle foto con fonte «effettivo»)<input type="number" min="1" step="1" value={bike.effectiveDiameterMm ?? ''} placeholder="Override in mm" onChange={(event) => onChange(bikeKey, { effectiveDiameterMm: event.target.value ? Number(event.target.value) : undefined })} /></label></div>;
}

export function CalibrationCard({ photo, bike, assessment, isDetecting, onChange, onDetectWheel, onRemove }: { photo?: PhotoRecord; bike: BikeConfig; assessment?: PhotoAssessment; isDetecting?: boolean; onChange: (photo: PhotoRecord, patch: Partial<Calibration>) => void; onDetectWheel?: (photo: PhotoRecord) => Promise<void>; onRemove: (photo: PhotoRecord) => Promise<void> }): JSX.Element {
  if (!photo) return <div className="empty-calibration"><AlertTriangle size={17} /><span>Foto mancante per {bike.name}. Caricala nel primo passo per calibrare.</span></div>;
  const diameter = photoDiameterMm(photo, bike);
  const origin = diameterSource(photo, bike);
  const suggestedFacing = inferFacing(photo);
  const facingMismatch = suggestedFacing !== null && suggestedFacing !== photo.calibration.facing;
  const needsEffective = photo.calibration.source === 'effective' && diameter === null;
  const scaleText = photo.calibration.wheelDiameterPx > 0 && diameter !== null ? `${(diameter / photo.calibration.wheelDiameterPx).toFixed(3)} mm/px` : needsEffective ? 'non calibrata' : '—';
  const originText = origin === 'nominal' ? 'da ETRTO (nominale)' : origin === 'effective-photo' ? 'diametro misurato per questa foto' : origin === 'effective-bike' ? 'diametro misurato della bici' : '';
  const wc = photo.calibration.wheelCircle;
  const canShowCircle = Boolean(wc && photo.width > 0 && photo.height > 0);
  const isHeic = photo.mimeType.includes('heic') || photo.mimeType.includes('heif');
  return <div className="calibration-card"><div className="calibration-thumb" style={{ position: 'relative' }}>{photo.previewUrl && !isHeic ? <><img src={photo.previewUrl} alt="Anteprima per calibrazione" />{canShowCircle && wc && <svg className="wheel-overlay-svg" viewBox={`0 0 ${photo.width} ${photo.height}`} preserveAspectRatio="xMidYMid slice"><circle cx={wc.cx} cy={wc.cy} r={wc.r} fill="none" stroke={wc.source === 'auto' ? '#0ea5e9' : '#f59e0b'} strokeWidth={Math.max(3, photo.width * 0.008)} strokeDasharray={wc.source === 'auto' ? undefined : '12 8'} /><circle cx={wc.cx} cy={wc.cy} r={Math.max(4, photo.width * 0.01)} fill={wc.source === 'auto' ? '#0ea5e9' : '#f59e0b'} /></svg>}</> : <FileImage size={22} />}</div><div className="calibration-main"><div className="calibration-title"><div><strong>{bike.name} · posa {photo.pose}°</strong><small>{photo.fileName}</small></div><div className="title-actions">{onDetectWheel && !isHeic && <button className="button small secondary" onClick={() => void onDetectWheel(photo)} disabled={isDetecting} title="Riconoscimento automatico cerchio ruota con trasformata di Hough locale"><WandSparkles size={14} />{isDetecting ? 'Analisi…' : 'Rileva ruota'}</button>}<button className="small-icon danger" onClick={() => void onRemove(photo)} aria-label="Elimina foto"><Trash2 size={16} /></button></div></div><div className="field-row three"><label>Diametro ruota visibile (px)<input type="number" min="0" step="1" value={photo.calibration.wheelDiameterPx || ''} placeholder="es. 820" onChange={(event) => onChange(photo, { wheelDiameterPx: Number(event.target.value) })} /></label><label>Rotazione foto (°)<input type="number" step="0.1" value={photo.calibration.rotationDeg} onChange={(event) => onChange(photo, { rotationDeg: Number(event.target.value) })} /></label><label>Fonte scala<select value={photo.calibration.source} onChange={(event) => onChange(photo, { source: event.target.value as Calibration['source'] })}><option value="nominal">Diametro nominale</option><option value="effective">Diametro effettivo</option></select></label></div>{wc && <small className="wheel-detect-note">{wc.source === 'auto' ? `Rilevato automaticamente (Hough)${wc.arcCoverage !== undefined ? ` · arco ${Math.round(wc.arcCoverage * 100)}%` : ''}${wc.reliability ? ` · affidabilità ${wc.reliability === 'high' ? 'alta' : wc.reliability === 'medium' ? 'media' : 'bassa'}` : ''}. Puoi sempre correggere il diametro manualmente.` : 'Diametro corretto manualmente.'}</small>}{photo.calibration.source === 'effective' && <div className="field-row"><label>Diametro effettivo misurato (mm) · obbligatorio<input type="number" min="0" step="0.1" required className={needsEffective ? 'is-invalid' : ''} aria-invalid={needsEffective} value={photo.calibration.effectiveDiameterMm ?? ''} placeholder={bike.effectiveDiameterMm ? `${bike.effectiveDiameterMm} (valore della bici)` : 'es. 684'} onChange={(event) => onChange(photo, { effectiveDiameterMm: event.target.value === '' ? undefined : Number(event.target.value) })} /></label><small className={`facing-note ${needsEffective ? 'is-warning' : ''}`}>{needsEffective ? 'Obbligatorio: senza il valore misurato la foto non è calibrata e le misure non vengono calcolate. Il diametro nominale non viene usato al suo posto.' : 'Valore misurato sulla ruota montata, in mm.'}</small></div>}<div className="field-row"><label>Verso di marcia (davanti della bici)<select value={photo.calibration.facing} onChange={(event) => onChange(photo, { facing: event.target.value as Facing })}><option value="right">Verso destra →</option><option value="left">← Verso sinistra</option></select></label><small className={`facing-note ${facingMismatch ? 'is-warning' : ''}`}>{facingMismatch ? `I marker (manubrio, punta del piede) indicano una bici rivolta verso ${suggestedFacing === 'right' ? 'destra' : 'sinistra'}: controlla il verso selezionato.` : 'X positivo = verso l’anteriore della bici. Rotazione positiva = parte anteriore più alta, per entrambi i versi.'}</small></div><div className="calibration-result"><span>Scala risultante</span><strong>{scaleText}</strong>{originText && <span>{originText}</span>}{assessment && <LevelPill level={assessment.level} />}</div><CheckList assessment={assessment} /></div></div>;
}

function MarkersStep({ state, activePose, selectedMarker, detectingPhotoId, onPoseChange, onMarkerSelect, onMarkerChange, onMarkerRemove, onDetectPose, onImageSize }: { state: SessionState; activePose: Pose; selectedMarker: MarkerName; detectingPhotoId: string | null; onPoseChange: (pose: Pose) => void; onMarkerSelect: (marker: MarkerName) => void; onMarkerChange: (photo: PhotoRecord, marker: MarkerName, x: number, y: number) => void; onMarkerRemove: (photo: PhotoRecord, marker: MarkerName) => void; onDetectPose: (photo: PhotoRecord) => Promise<void>; onImageSize: (photo: PhotoRecord, width: number, height: number) => void }): JSX.Element {
  const assessment = assessSession(state);
  return <div className="step-body"><div className="marker-toolbar"><div><strong>Conferma o inserisci i punti</strong><p>Seleziona un punto nell’elenco, poi clicca sulla foto. Il punto manuale prevale su ogni eventuale stima. Usa lo zoom per posizionamenti precisi.</p></div><PoseTabs activePose={activePose} onChange={onPoseChange} /></div><div className="marker-grid">{(['bike1', 'bike2'] as BikeKey[]).map((bike) => { const photo = getPhoto(state.photos, bike, activePose, 0); return <MarkerEditor key={bike} photo={photo} bike={state.bikes[bike]} assessment={photo ? assessment.photos[photo.id] : undefined} isDetecting={Boolean(photo && detectingPhotoId === photo.id)} selectedMarker={selectedMarker} onMarkerSelect={onMarkerSelect} onMarkerChange={onMarkerChange} onMarkerRemove={onMarkerRemove} onDetectPose={onDetectPose} onImageSize={onImageSize} />; })}</div><div className="callout info"><CircleHelp size={18} /><div><strong>Definizione · {MARKER_LABELS[selectedMarker]}</strong><p>{MARKER_DEFINITIONS[selectedMarker]}</p></div></div><div className="check-panel"><strong>Controlli geometrici · posa {activePose}°</strong><p className="threshold-note">Errori, avvisi e controlli non eseguibili con il motivo specifico. Nessuna correzione viene applicata da sola: decidi tu se modificare marker o calibrazione.</p>{(['bike1', 'bike2'] as BikeKey[]).map((bike) => { const photo = getPhoto(state.photos, bike, activePose, 0); return photo ? <div key={bike}><span className="check-owner">{state.bikes[bike].name}</span><CheckList assessment={assessment.photos[photo.id]} /></div> : null; })}</div><div className="marker-key"><span><span className="marker-dot manual" />Manuale/confermato</span><span><span className="marker-dot estimated" />Stimato</span><span><span className="marker-dot missing" />Mancante / non visibile</span><span className="marker-key-note">Le coordinate vengono espresse in mm rispetto al centro MC dopo calibrazione.</span></div></div>;
}

function MarkerEditor({ photo, bike, assessment, isDetecting, selectedMarker, onMarkerSelect, onMarkerChange, onMarkerRemove, onDetectPose, onImageSize }: { photo?: PhotoRecord; bike: BikeConfig; assessment?: PhotoAssessment; isDetecting?: boolean; selectedMarker: MarkerName; onMarkerSelect: (marker: MarkerName) => void; onMarkerChange: (photo: PhotoRecord, marker: MarkerName, x: number, y: number) => void; onMarkerRemove: (photo: PhotoRecord, marker: MarkerName) => void; onDetectPose?: (photo: PhotoRecord) => Promise<void>; onImageSize: (photo: PhotoRecord, width: number, height: number) => void }): JSX.Element {
  if (!photo) return <div className="empty-editor"><AlertTriangle size={19} /><h3>Foto mancante</h3><p>Carica questo scatto per inserire i marker.</p></div>;
  const isHeic = photo.mimeType.includes('heic') || photo.mimeType.includes('heif');
  return <div className="marker-editor"><div className="editor-header"><div><span className={`bike-label ${photo.bikeKey}`}>{photo.bikeKey === 'bike1' ? 'Bici 1' : 'Bici 2'}</span><h3>{bike.name}</h3><small>Posa {photo.pose}° · {photo.fileName}</small></div><div className="title-actions">{onDetectPose && !isHeic && <button className="button small secondary" onClick={() => void onDetectPose(photo)} disabled={isDetecting} title="Rileva punti anatomici con MediaPipe Pose Landmarker (in locale nel browser)"><WandSparkles size={14} />{isDetecting ? 'AI…' : 'Rileva marker'}</button>}{assessment && <LevelPill level={assessment.level} />}</div></div><PhotoCanvas photo={photo} selectedMarker={selectedMarker} onMarkerSelect={onMarkerSelect} onMarkerChange={onMarkerChange} onImageSize={onImageSize} /><div className="marker-list">{MARKER_NAMES.map((marker) => { const pt = photo.markers[marker]; const confText = pt?.confidence !== undefined ? ` (${Math.round(pt.confidence * 100)}%)` : ''; return <div key={marker} className={`marker-row-wrap ${selectedMarker === marker ? 'selected' : ''}`}><button className={`marker-row ${selectedMarker === marker ? 'selected' : ''} ${pt?.source ?? 'missing'}`} onClick={() => onMarkerSelect(marker)}><span className="marker-dot" /><span>{MARKER_LABELS[marker]}</span><span className="marker-status">{pt ? (pt.source === 'manual' ? 'confermato' : `stimato${confText}`) : 'non visibile'}</span></button>{pt && <button className="small-icon danger marker-remove-btn" onClick={() => onMarkerRemove(photo, marker)} title={`Rimuovi ${MARKER_LABELS[marker]} / segna come non visibile`} aria-label={`Rimuovi ${MARKER_LABELS[marker]}`}><X size={13} /></button>}</div>; })}</div></div>;
}

function PhotoCanvas({ photo, selectedMarker, onMarkerSelect, onMarkerChange, onImageSize }: { photo: PhotoRecord; selectedMarker: MarkerName; onMarkerSelect: (marker: MarkerName) => void; onMarkerChange: (photo: PhotoRecord, marker: MarkerName, x: number, y: number) => void; onImageSize: (photo: PhotoRecord, width: number, height: number) => void }): JSX.Element {
  const [dragging, setDragging] = useState<MarkerName | null>(null);
  const [zoom, setZoom] = useState(1);
  function positionFromEvent(event: ReactPointerEvent<SVGSVGElement>): { x: number; y: number } {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)), y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) };
  }
  function onMove(event: ReactPointerEvent<SVGSVGElement>): void {
    if (!dragging) return;
    const point = positionFromEvent(event);
    onMarkerChange(photo, dragging, point.x, point.y);
  }
  function placeSelectedMarker(event: ReactPointerEvent<SVGSVGElement>): void {
    if (event.target !== event.currentTarget) return;
    const point = positionFromEvent(event);
    onMarkerChange(photo, selectedMarker, point.x, point.y);
    onMarkerSelect(selectedMarker);
  }
  const aspectRatio = photo.width > 0 && photo.height > 0 ? `${photo.width} / ${photo.height}` : '16 / 10';
  const isHeic = photo.mimeType.includes('heic') || photo.mimeType.includes('heif');
  return <div className="photo-canvas-shell"><div className="zoom-toolbar"><span>Zoom: {Math.round(zoom * 100)}%</span><div><button className="small-icon" onClick={() => setZoom((z) => Math.max(1, Number((z - 0.25).toFixed(2))))} aria-label="Riduci zoom">−</button><button className="small-icon" onClick={() => setZoom(1)} aria-label="Ripristina zoom"><RotateCcw size={13} /></button><button className="small-icon" onClick={() => setZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))))} aria-label="Aumenta zoom">+</button></div></div><div className="photo-canvas-scroll"><div className="photo-canvas" style={{ aspectRatio, width: `${zoom * 100}%` }}><div className="canvas-empty-overlay">{(!photo.previewUrl || isHeic) && <><FileImage size={24} /><span>{isHeic ? 'HEIC non visualizzabile: converti in JPG/PNG' : 'Anteprima non disponibile'}</span></>}</div>{photo.previewUrl && !isHeic && <img src={photo.previewUrl} alt="Foto per inserimento marker" onLoad={(event) => onImageSize(photo, event.currentTarget.naturalWidth, event.currentTarget.naturalHeight)} />}{photo.previewUrl && !isHeic && <svg viewBox="0 0 100 100" preserveAspectRatio="none" onPointerDown={placeSelectedMarker} onPointerMove={onMove} onPointerUp={() => setDragging(null)}>{MARKER_NAMES.map((marker) => { const point = photo.markers[marker]; if (!point) return null; return <g key={marker} className={`marker-group ${marker === selectedMarker ? 'active' : ''}`} onClick={() => onMarkerSelect(marker)} onPointerDown={(event) => { event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId); setDragging(marker); onMarkerSelect(marker); }}><circle cx={point.x * 100} cy={point.y * 100} r={marker === selectedMarker ? 2.2 / zoom : 1.7 / zoom} /><text x={point.x * 100 + 2.5 / zoom} y={point.y * 100 - 2 / zoom} fontSize={3.2 / zoom}>{MARKER_LABELS[marker].split(' ')[0]}</text></g>; })}</svg>}</div></div></div>;
}

function ComparisonStep({ state, activePose, onPoseChange }: { state: SessionState; activePose: Pose; onPoseChange: (pose: Pose) => void }): JSX.Element {
  return <div className="step-body"><QualityBanner assessment={assessSession(state)} /><div className="comparison-header"><div><strong>Confronto misurato</strong><p>La differenza è sempre Bici 2 meno Bici 1. Una riga senza dati resta non valutabile.</p></div><PoseTabs activePose={activePose} onChange={onPoseChange} /></div><div className="comparison-tabs"><ComparisonTable state={state} pose={90} /><ComparisonTable state={state} pose={180} /></div><div className="callout info"><BarChart3 size={18} /><div><strong>Lettura corretta</strong><p>Le lunghezze anatomiche apparenti servono come controllo di coerenza tra fotografie; non sono misure antropometriche 3D certificate.</p></div></div></div>;
}

function ComparisonTable({ state, pose }: { state: SessionState; pose: Pose }): JSX.Element {
  const metrics = metricsForPose(state.photos, state.bikes, pose, 0);
  const rows = buildMetricRows(metrics.bike1, metrics.bike2, state.tolerances);
  return <div className="comparison-table-wrap"><div className="table-title"><span className="pose-badge">{pose}°</span><div><strong>Posa {pose}°</strong><small>{metrics.bike1.complete && metrics.bike2.complete ? 'Completa' : 'In attesa di marker'}</small></div></div><table><thead><tr><th>Metrica</th><th>Bici 1</th><th>Bici 2</th><th>Δ</th><th>|Δ|</th><th>Stato</th></tr></thead><tbody>{rows.filter((row) => row.category !== 'bike' || row.key === 'crankLength').map((row) => <MetricTableRow key={row.key} row={row} />)}</tbody></table></div>;
}

function MetricTableRow({ row }: { row: MetricValue }): JSX.Element {
  const difference = signedDifference(row.bike2, row.bike1);
  const absDiff = absoluteDifference(row.bike2, row.bike1);
  return <tr><td><span>{row.label}</span><small>{row.unit}</small></td><td>{formatNumber(row.bike1)}</td><td>{formatNumber(row.bike2)}</td><td className={difference !== undefined && difference < 0 ? 'negative' : ''}>{formatNumber(difference)}</td><td>{formatNumber(absDiff)}</td><td><span className={`status-dot ${statusFor(row.bike2, row.bike1, row.tolerance).toLowerCase().replaceAll(' ', '-')}`}>{statusFor(row.bike2, row.bike1, row.tolerance)}</span></td></tr>;
}

const OVERLAY_TOGGLES: Array<['showPhotos' | 'showMarkers' | 'showSkeletons' | 'lowerLimbOnly', string]> = [['showPhotos', 'Foto'], ['showMarkers', 'Marker'], ['showSkeletons', 'Scheletri'], ['lowerLimbOnly', 'Solo arti inferiori']];

function OverlayStep({ state, activePose, options, onPoseChange, onOptionsChange, onSize, onDownload }: { state: SessionState; activePose: Pose; options: OverlayOptions; onPoseChange: (pose: Pose) => void; onOptionsChange: (options: OverlayOptions) => void; onSize: (size: OverlaySize) => void; onDownload: () => Promise<void> }): JSX.Element {
  return <div className="step-body"><div className="overlay-controls"><PoseTabs activePose={activePose} onChange={onPoseChange} /><div className="view-toggle">{(['both', 'bike1', 'bike2', 'simulated'] as const).map((value) => <button key={value} className={options.view === value ? 'active' : ''} onClick={() => onOptionsChange({ ...options, view: value })}>{value === 'both' ? 'Sovrapposte' : value === 'bike1' ? 'Bici 1 misurata' : value === 'bike2' ? 'Bici 2 misurata' : 'Bici 2 simulata'}</button>)}</div><div className="view-toggle" role="group" aria-label="Elementi visibili">{OVERLAY_TOGGLES.map(([key, label]) => <button key={key} className={options[key] ? 'active' : ''} aria-pressed={options[key]} onClick={() => onOptionsChange({ ...options, [key]: !options[key] })}>{label}</button>)}</div><div className="slider-control"><span>Opacità Bici 1</span><input type="range" min="0" max="100" value={Math.round(options.opacity1 * 100)} onChange={(event) => onOptionsChange({ ...options, opacity1: Number(event.target.value) / 100 })} /></div><div className="slider-control"><span>Opacità Bici 2</span><input type="range" min="0" max="100" value={Math.round(options.opacity2 * 100)} onChange={(event) => onOptionsChange({ ...options, opacity2: Number(event.target.value) / 100 })} /></div></div><OverlayCanvas state={state} pose={activePose} options={options} onSize={onSize} /><div className="overlay-caption"><span><span className="legend-dot blue" />Riferimento misurato Bici 1</span><span><span className="legend-dot orange" />Misurato Bici 2</span><span><span className="legend-dot dashed" />Simulato Bici 2 · non osservato</span><button className="button secondary" onClick={() => void onDownload()}><Download size={16} />Scarica PNG</button></div></div>;
}

function OptimizationStep({ state, activePose, optimizerRan, hasOptimizedSnapshot, onPoseChange, onChange, onToleranceChange, onWeightChange, onLimitChange, onRun, onReset, onRestoreOptimized }: { state: SessionState; activePose: Pose; optimizerRan: boolean; hasOptimizedSnapshot: boolean; onPoseChange: (pose: Pose) => void; onChange: (patch: Partial<SimulationAdjustments>) => void; onToleranceChange: (patch: Partial<SessionState['tolerances']>) => void; onWeightChange: (key: keyof SessionState['tolerances']['weights'], value: number) => void; onLimitChange: (key: keyof SimulationAdjustments['limits'], value: number) => void; onRun: () => void; onReset: () => void; onRestoreOptimized: () => void }): JSX.Element {
  const refList = POSES.map((pose) => metricsForPose(state.photos, state.bikes, pose, 0).bike1);
  const measList = POSES.map((pose) => metricsForPose(state.photos, state.bikes, pose, 0).bike2);
  const simulations = POSES.map((pose, idx) => ({ pose, reference: refList[idx], measured: measList[idx], simulated: simulatePose(measList[idx], state.simulation) }));
  const zeroSimulations = measList.map((m) => simulatePose(m, { ...state.simulation, saddleVertical: 0, saddleHorizontal: 0, handlebarVertical: 0, handlebarHorizontal: 0 }));
  const bothComplete = refList.every((m) => m.complete) && measList.every((m) => m.complete);
  const jInitial = bothComplete ? objective(refList, measList, zeroSimulations, state.tolerances) : NaN;
  const jCurrent = bothComplete ? objective(refList, measList, simulations.map((s) => s.simulated), state.tolerances) : NaN;
  const activeEntry = simulations.find((item) => item.pose === activePose)!;
  const issues = simulations.flatMap(({ pose, simulated }) => simulated.violations.map((violation) => ({ pose, violation })));
  const rowsFor = (entry: typeof activeEntry): MetricValue[] => entry.simulated.status === 'unavailable' ? [] : metricRowsWithSimulation(entry.reference, entry.measured, entry.simulated, state.tolerances).filter((row) => ['kneeAngle', 'hipAngle', 'ankleAngle', 'torsoTilt', 'hipX', 'hipY', 'kneeX', 'kneeY', 'ankleX', 'ankleY'].includes(row.key));
  const rows = rowsFor(activeEntry);
  return <div className="step-body"><QualityBanner assessment={assessSession(state)} /><div className="callout info"><WandSparkles size={18} /><div><strong>Modello geometrico vincolato</strong><p>Il piede/pedale resta fisso; femore, tibia, busto e braccia conservano le lunghezze misurate tramite intersezione di circonferenze. Se la configurazione è impossibile viene segnalata, senza deformare i segmenti. La nuova posizione è simulata, non osservata.</p></div></div><div className="optimization-layout"><div className="control-panel"><div className="subsection-heading"><div><span className="section-kicker">REGOLAZIONE MANUALE</span><h3>Variazioni in millimetri</h3></div><div className="title-actions">{hasOptimizedSnapshot && <button className="button small secondary" onClick={onRestoreOptimized} title="Ripristina l’ultima configurazione ottimizzata">Ottimizzato</button>}<button className="small-icon" onClick={onReset} aria-label="Ripristina stato iniziale" title="Ripristina stato iniziale (0 mm)"><RotateCcw size={16} /></button></div></div><AdjustmentInput label="Sella verticale" value={state.simulation.saddleVertical} limit={state.simulation.limits.saddleVertical} onChange={(value) => onChange({ saddleVertical: value })} /><AdjustmentInput label="Sella orizzontale" value={state.simulation.saddleHorizontal} limit={state.simulation.limits.saddleHorizontal} onChange={(value) => onChange({ saddleHorizontal: value })} /><AdjustmentInput label="Manubrio verticale" value={state.simulation.handlebarVertical} limit={state.simulation.limits.handlebarVertical} onChange={(value) => onChange({ handlebarVertical: value })} /><AdjustmentInput label="Manubrio orizzontale" value={state.simulation.handlebarHorizontal} limit={state.simulation.limits.handlebarHorizontal} onChange={(value) => onChange({ handlebarHorizontal: value })} /><div className="field-row sim-tolerances"><label>Risoluzione (mm)<input type="number" min="1" step="1" value={state.simulation.resolution} onChange={(event) => onChange({ resolution: Math.max(1, Number(event.target.value)) })} /></label><label>Toll. angoli (°)<input type="number" min="0.1" step="0.5" value={state.tolerances.angleDeg} onChange={(event) => onToleranceChange({ angleDeg: Math.max(0.1, Number(event.target.value)) })} /></label><label>Toll. coord. (mm)<input type="number" min="0.5" step="0.5" value={state.tolerances.coordinateMm} onChange={(event) => onToleranceChange({ coordinateMm: Math.max(0.5, Number(event.target.value)) })} /></label></div><button className="button primary full" onClick={onRun}><WandSparkles size={17} />Calcola suggerimento automatico</button>{optimizerRan && <div className="optimization-note"><Check size={17} /><span>Suggerimento aggiornato sui limiti dichiarati. Non è ancora verificato fisicamente.</span></div>}<div className="objective-readout"><span>Obiettivo J (iniziale → attuale)</span><strong>{Number.isFinite(jInitial) ? jInitial.toFixed(2) : '—'} → {Number.isFinite(jCurrent) ? jCurrent.toFixed(2) : '—'}</strong><small>Valori più bassi indicano una migliore corrispondenza pesata su 90° e 180°.</small></div></div><div className="simulation-results"><div className="results-toolbar"><div><span className="section-kicker">RISULTATO SIMULATO</span><h3>Posa {activePose}°</h3></div><PoseTabs activePose={activePose} onChange={onPoseChange} /></div>{issues.length > 0 && <div className="callout warning"><CircleHelp size={18} /><div><strong>{issues.some((item) => item.violation.severity === 'error') ? 'Configurazione non realizzabile con le regolazioni attuali' : 'Avviso sulle regolazioni'}</strong>{issues.map((item, index) => <p key={index}>Posa {item.pose}°: {item.violation.message}</p>)}</div></div>}{rows.length ? <table><thead><tr><th>Metrica</th><th>Riferimento</th><th>Misurato</th><th>Simulato</th><th>Residuo</th><th>|Δ|</th></tr></thead><tbody>{rows.map((row) => <tr key={row.key}><td>{row.label}</td><td>{formatNumber(row.bike1)} {row.unit}</td><td>{formatNumber(row.bike2)} {row.unit}</td><td className="simulated-value">{formatNumber(row.simulated)} {row.unit}</td><td>{formatNumber(signedDifference(row.simulated, row.bike1))} {row.unit}</td><td>{formatNumber(absoluteDifference(row.simulated, row.bike1))} {row.unit}</td></tr>)}</tbody></table> : <div className="empty-result"><Gauge size={25} /><strong>Completa i marker per vedere la simulazione</strong><span>Il sistema non inventa coordinate mancanti: senza marker non c’è nessun valore simulato.</span></div>}<div className="assumptions"><strong>Assunzioni dichiarate</strong><span>{SIMULATION_ASSUMPTIONS.join(' · ')} · nessuna garanzia di comfort.</span></div></div></div><div className="limits-panel"><div className="limits-panel-head"><Settings2 size={18} /><div><strong>Limiti meccanici e pesi di ottimizzazione</strong><p>Predefiniti: ±20 mm per regolazione. Aumenta il peso degli arti inferiori per dare priorità alla pedalata rispetto al busto.</p></div></div><div className="limits-grid">{(['saddleVertical', 'saddleHorizontal', 'handlebarVertical', 'handlebarHorizontal'] as const).map((key) => <label key={key}>{key.replace('saddle', 'Sella ').replace('handlebar', 'Manubrio ').replace('Vertical', 'verticale').replace('Horizontal', 'orizzontale')}<input type="number" min="1" value={state.simulation.limits[key]} onChange={(event) => onLimitChange(key, Math.max(1, Number(event.target.value)))} /></label>)}{([['lowerLimb', 'Peso arti inf.'], ['coordinates', 'Peso coord. X/Y'], ['upperLimb', 'Peso busto/sup.'], ['handlebar', 'Peso manubrio']] as const).map(([key, label]) => <label key={key}>{label}<input type="number" min="0" step="0.5" value={state.tolerances.weights[key]} onChange={(event) => onWeightChange(key, Math.max(0, Number(event.target.value)))} /></label>)}</div></div></div>;
}

function AdjustmentInput({ label, value, limit, onChange }: { label: string; value: number; limit: number; onChange: (value: number) => void }): JSX.Element { return <label className="adjustment-input"><span>{label}</span><div><button onClick={() => onChange(Math.max(-limit, value - 1))} aria-label={`Riduci ${label}`}>−</button><input type="number" min={-limit} max={limit} step="1" value={value} onChange={(event) => onChange(Math.max(-limit, Math.min(limit, Number(event.target.value))))} /><button onClick={() => onChange(Math.min(limit, value + 1))} aria-label={`Aumenta ${label}`}>+</button></div><small>limite ±{limit} mm</small></label>; }

function VerificationStep({ state, verificationDraft, selectedIteration, selectedMarker, detectingPhotoId, onDraftChange, onSelectIteration, onUpload, onRemove, onCreateIteration, onCalibration, onDetectWheel, onMarkerSelect, onMarkerChange, onMarkerRemove, onDetectPose, onImageSize, isBusy }: { state: SessionState; verificationDraft: string; selectedIteration: number; selectedMarker: MarkerName; detectingPhotoId: string | null; onDraftChange: (value: string) => void; onSelectIteration: (value: number) => void; onUpload: (file: File, bike: BikeKey, pose: Pose, iteration: number) => Promise<void>; onRemove: (photo: PhotoRecord) => Promise<void>; onCreateIteration: () => void; onCalibration: (photo: PhotoRecord, patch: Partial<Calibration>) => void; onDetectWheel: (photo: PhotoRecord) => Promise<void>; onMarkerSelect: (marker: MarkerName) => void; onMarkerChange: (photo: PhotoRecord, marker: MarkerName, x: number, y: number) => void; onMarkerRemove: (photo: PhotoRecord, marker: MarkerName) => void; onDetectPose: (photo: PhotoRecord) => Promise<void>; onImageSize: (photo: PhotoRecord, width: number, height: number) => void; isBusy: boolean }): JSX.Element {
  const iteration = selectedIteration || (state.iterations.length ? state.iterations[state.iterations.length - 1].number : 1);
  const [editPose, setEditPose] = useState<Pose | null>(null);
  const editingPhoto = editPose ? getPhoto(state.photos, 'bike2', editPose, iteration) : undefined;
  return <div className="step-body"><div className="callout warning"><RefreshCw size={18} /><div><strong>La conferma avviene con nuove foto</strong><p>Dopo le regolazioni fisiche, carica altre due fotografie della Bici 2 nelle stesse pose. Calibra e conferma i marker delle foto di verifica per confrontare i tre stati (T07).</p></div></div><div className="iteration-create"><div><span className="section-kicker">NUOVA ITERAZIONE</span><h3>Regolazione fisica verificata (iterazione {iteration})</h3></div><div className="iteration-form"><input value={verificationDraft} onChange={(event) => onDraftChange(event.target.value)} placeholder="Nota, es. sella +5 mm" /><button className="button secondary" onClick={onCreateIteration}><RefreshCw size={16} />Prepara iterazione {state.iterations.length + 1}</button></div></div><div className="verification-uploads">{POSES.map((pose) => { const photo = getPhoto(state.photos, 'bike2', pose, iteration); return <div key={pose} className="verification-slot-wrap"><VerificationUpload pose={pose} iteration={iteration} photo={photo} onUpload={onUpload} onRemove={onRemove} isBusy={isBusy} uploadLocked={!state.consentAcknowledged} />{photo && <button className="button small secondary" onClick={() => setEditPose((cur) => cur === pose ? null : pose)}>{editPose === pose ? 'Chiudi editor marker' : `Calibra / modifica marker (${pose}°)`}</button>}</div>; })}</div>{editingPhoto && <div className="verification-editor"><CalibrationCard photo={editingPhoto} bike={state.bikes.bike2} isDetecting={detectingPhotoId === editingPhoto.id} onChange={onCalibration} onDetectWheel={onDetectWheel} onRemove={onRemove} /><MarkerEditor photo={editingPhoto} bike={state.bikes.bike2} isDetecting={detectingPhotoId === editingPhoto.id} selectedMarker={selectedMarker} onMarkerSelect={onMarkerSelect} onMarkerChange={onMarkerChange} onMarkerRemove={onMarkerRemove} onDetectPose={onDetectPose} onImageSize={onImageSize} /></div>}<div className="history-list"><div className="subsection-heading"><div><span className="section-kicker">STORICO E CONFRONTO A TRE STATI</span><h3>Bici 1 vs Bici 2 iniziale vs Bici 2 corretta</h3></div></div><div className="history-grid"><div className="history-card reference"><span>Riferimento</span><strong>Bici 1</strong><small>Misurato · sempre conservato</small></div><div className="history-card initial"><span>Stato iniziale</span><strong>Bici 2</strong><small>Misurato · iterazione 0</small></div>{state.iterations.map((item) => <button key={item.number} className={`history-card corrected ${iteration === item.number ? 'selected' : ''}`} onClick={() => onSelectIteration(item.number)}><span>Iterazione {item.number}</span><strong>Bici 2 corretta</strong><small>{item.label || 'Senza nota'}</small></button>)}</div>{POSES.map((pose) => <ThreeStateTable key={pose} state={state} pose={pose} iteration={iteration} />)}</div></div>;
}

function ThreeStateTable({ state, pose, iteration }: { state: SessionState; pose: Pose; iteration: number }): JSX.Element {
  const base = metricsForPose(state.photos, state.bikes, pose, 0);
  const corrected = metricsForPose(state.photos, state.bikes, pose, iteration).bike2;
  const rows = buildMetricRows(base.bike1, base.bike2, state.tolerances).filter((row) => ['kneeAngle', 'hipAngle', 'ankleAngle', 'torsoTilt', 'hipX', 'hipY', 'kneeX', 'kneeY', 'ankleX', 'ankleY'].includes(row.key));
  const hasCorrected = Boolean(getPhoto(state.photos, 'bike2', pose, iteration));
  if (!hasCorrected) return <div className="muted-hint">Posa {pose}°: carica e conferma la foto di verifica (iterazione {iteration}) per il confronto a tre stati.</div>;
  return <div className="comparison-table-wrap"><div className="table-title"><span className="pose-badge">{pose}°</span><div><strong>Confronto 3 stati · iterazione {iteration}</strong><small>Riferimento Bici 1 vs iniziale vs corretta</small></div></div><table><thead><tr><th>Metrica</th><th>Bici 1</th><th>Bici 2 in.</th><th>Bici 2 corr.</th><th>Esito</th></tr></thead><tbody>{rows.map((row) => { const corrVal = corrected.values[row.key]; const errInit = absoluteDifference(row.bike2, row.bike1); const errCorr = absoluteDifference(corrVal, row.bike1); const trend = errInit === undefined || errCorr === undefined ? 'Non valutabile' : errCorr + 0.05 < errInit ? 'Migliorato' : errCorr > errInit + 0.05 ? 'Peggiorato' : 'Invariato'; return <tr key={row.key}><td><span>{row.label}</span><small>{row.unit}</small></td><td>{formatNumber(row.bike1)}</td><td>{formatNumber(row.bike2)}</td><td>{formatNumber(corrVal)}</td><td><span className={`status-dot ${trend === 'Migliorato' ? 'dentro-tolleranza' : trend === 'Peggiorato' ? 'fuori-tolleranza' : 'non-valutabile'}`}>{trend}</span></td></tr>; })}</tbody></table></div>;
}

function VerificationUpload({ pose, iteration, photo, onUpload, onRemove, isBusy, uploadLocked }: { pose: Pose; iteration: number; photo?: PhotoRecord; onUpload: (file: File, bike: BikeKey, pose: Pose, iteration: number) => Promise<void>; onRemove: (photo: PhotoRecord) => Promise<void>; isBusy: boolean; uploadLocked: boolean }): JSX.Element { const ref = useRef<HTMLInputElement>(null); function onChange(event: ChangeEvent<HTMLInputElement>): void { const file = event.target.files?.[0]; if (file) void onUpload(file, 'bike2', pose, iteration); event.target.value = ''; } const isHeic = Boolean(photo && (photo.mimeType.includes('heic') || photo.mimeType.includes('heif'))); return <div className={`verification-upload ${photo ? 'has-photo' : ''}`}><input ref={ref} type="file" accept="image/jpeg,image/png,image/heic,image/heif" hidden onChange={onChange} /><div className="verification-preview">{photo?.previewUrl && !isHeic ? <img src={photo.previewUrl} alt={`Verifica posa ${pose} gradi`} /> : <FileImage size={25} />}</div><div><span className="pose-badge">{pose}°</span><strong>Foto corretta</strong><small>{photo ? photo.fileName : 'Ancora da caricare'}</small></div>{photo ? <button className="small-icon danger" onClick={() => void onRemove(photo)} disabled={isBusy} aria-label="Elimina foto corretta"><Trash2 size={16} /></button> : <button className="button small" onClick={() => ref.current?.click()} disabled={isBusy || uploadLocked} title={uploadLocked ? 'Conferma prima il consenso nel passo Acquisizione' : undefined}><Upload size={15} />Carica</button>}</div>; }

function ExportStep({ state, onCsv, onXlsx, onPdf, onPng }: { state: SessionState; onCsv: () => void; onXlsx: () => void; onPdf: () => void; onPng: () => Promise<void> }): JSX.Element { return <div className="step-body"><div className="export-hero"><div className="export-icon"><Download size={24} /></div><div><span className="section-kicker">PACCHETTO DELLA SESSIONE</span><h3>Esporta dati e risultati</h3><p>Ogni file mantiene la distinzione tra misurato, stimato e simulato, insieme a data e parametri della sessione.</p></div></div><div className="export-grid"><ExportCard icon={<FileText size={20} />} title="Report PDF" description="Riepilogo leggibile delle misure per posa e delle differenze." action="Scarica PDF" onClick={onPdf} /><ExportCard icon={<FileImage size={20} />} title="Sovrapposizione PNG" description="Vista grafica della posa selezionata con colori fissi." action="Scarica PNG" onClick={() => void onPng()} /><ExportCard icon={<FileSpreadsheet size={20} />} title="Tabella XLSX" description="Foglio di calcolo con misure, differenze e tolleranze." action="Scarica XLSX" onClick={onXlsx} /><ExportCard icon={<BarChart3 size={20} />} title="Dati CSV" description="Formato aperto per archiviazione e analisi successive." action="Scarica CSV" onClick={onCsv} /></div><div className="export-disclaimer"><ShieldCheck size={18} /><div><strong>Prima dell’uso pratico</strong><p>Questi risultati non sono una diagnosi biomeccanica né una garanzia di comfort o prevenzione degli infortuni. Le regolazioni simulate devono essere verificate fisicamente con una nuova coppia di foto.</p></div></div></div>; }

function ExportCard({ icon, title, description, action, onClick }: { icon: JSX.Element; title: string; description: string; action: string; onClick: () => void }): JSX.Element { return <div className="export-card"><div className="export-card-icon">{icon}</div><h4>{title}</h4><p>{description}</p><button className="button secondary" onClick={onClick}>{action}<ArrowRight size={15} /></button></div>; }

function PoseTabs({ activePose, onChange }: { activePose: Pose; onChange: (pose: Pose) => void }): JSX.Element { return <div className="pose-tabs" role="tablist">{POSES.map((pose) => <button key={pose} className={activePose === pose ? 'active' : ''} onClick={() => onChange(pose)} role="tab" aria-selected={activePose === pose}>{pose}°</button>)}</div>; }

function createIteration(state: SessionState, note: string, updateState: (patch: Partial<SessionState>) => void): void { const number = state.iterations.length + 1; updateState({ iterations: [...state.iterations, { number, label: note.trim() || `Iterazione ${number}`, createdAt: new Date().toISOString(), photoIds: [], notes: note.trim() }] }); }

function allComparisonRows(state: SessionState): Array<{ pose: Pose; metric: MetricValue }> { return POSES.flatMap((pose) => { const metrics = metricsForPose(state.photos, state.bikes, pose, 0); const simulated = simulatePose(metrics.bike2, state.simulation); return metricRowsWithSimulation(metrics.bike1, metrics.bike2, simulated, state.tolerances).map((metric) => ({ pose, metric })); }); }

function formatNumber(value: number | undefined): string { return value === undefined || !Number.isFinite(value) ? '—' : value.toFixed(1); }
function signedDifference(value: number | undefined, reference: number | undefined): number | undefined { return value === undefined || reference === undefined ? undefined : value - reference; }
function absoluteDifference(value: number | undefined, reference: number | undefined): number | undefined { const difference = signedDifference(value, reference); return difference === undefined ? undefined : Math.abs(difference); }
function statusFor(value: number | undefined, reference: number | undefined, tolerance: number): string { const difference = absoluteDifference(value, reference); return difference === undefined ? 'Non valutabile' : difference <= tolerance ? 'Dentro tolleranza' : 'Fuori tolleranza'; }
function downloadBlob(blob: Blob, name: string): void { const url = URL.createObjectURL(blob); const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
const REFERENCE_FRAME_TEXT = 'Sistema di riferimento: origine nel movimento centrale (MC), X positivo verso l’anteriore della bici, Y positivo verso l’alto, mm.';

function facingLabel(facing: Facing): string {
  return facing === 'right' ? 'destra' : 'sinistra';
}

function facingSummary(state: SessionState): string {
  const parts = state.photos.filter((photo) => photo.iteration === 0).map((photo) => `${photo.bikeKey === 'bike1' ? 'Bici 1' : 'Bici 2'} ${photo.pose}°: ${facingLabel(photo.calibration.facing)}`);
  return `Verso di marcia nelle foto: ${parts.length ? parts.join(' · ') : 'nessuna foto'}`;
}

function referenceSheetRows(state: SessionState): Array<Array<string | number>> {
  const quality = assessSession(state);
  return [
    ['Sistema di riferimento', REFERENCE_FRAME_TEXT],
    ['Coordinate', 'Le tabelle "Misure" usano questo sistema per tutte le foto, indipendentemente dal verso in cui la bici è rivolta.'],
    [],
    ['Bici', 'Posa', 'Iterazione', 'File', 'Verso di marcia', 'Rotazione (°)', 'Diametro ruota (px)', 'Fonte scala'],
    ...state.photos.map((photo) => [state.bikes[photo.bikeKey].name, `${photo.pose}°`, photo.iteration, photo.fileName, facingLabel(photo.calibration.facing), photo.calibration.rotationDeg, photo.calibration.wheelDiameterPx, photo.calibration.source === 'effective' ? 'Diametro effettivo misurato' : 'Diametro nominale']),
    [],
    ['Controlli geometrici', `${quality.overall}. ${quality.summary}. Le soglie sono di segnalazione e non indicano l’accuratezza delle misure.`],
    ['Foto', 'Livello', 'Controllo', 'Esito', 'Motivo'],
    ...state.photos.filter((photo) => quality.photos[photo.id]).flatMap((photo) => quality.photos[photo.id].checks.map((check) => [`${state.bikes[photo.bikeKey].name} ${photo.pose}°`, quality.photos[photo.id].level, check.label, check.status === 'pass' ? 'Superato' : check.status === 'warning' ? 'Avviso' : check.status === 'error' ? 'Errore' : 'Non eseguibile', check.message])),
    [],
    ['Soglie di segnalazione', ''],
    ...Object.entries(state.checks).map(([name, value]) => [name, value]),
  ];
}

async function createLocalPhoto(file: File, bikeKey: BikeKey, pose: Pose, iteration: number): Promise<PhotoRecord> { const previewUrl = URL.createObjectURL(file); const dimensions = await new Promise<{ width: number; height: number }>((resolve) => { const image = new Image(); image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight }); image.onerror = () => resolve({ width: 0, height: 0 }); image.src = previewUrl; }); return { id: newId(), bikeKey, pose, iteration, fileName: file.name, mimeType: file.type, byteSize: file.size, width: dimensions.width, height: dimensions.height, previewUrl, calibration: { wheelDiameterPx: 0, rotationDeg: 0, facing: 'right', source: 'nominal', note: '' }, markers: {}, createdAt: new Date().toISOString() }; }

export default App;
