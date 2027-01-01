import type { Facing, MarkerMap, MarkerName, MarkerPoint } from './types';

/**
 * Riconoscimento automatico dei punti anatomici tramite MediaPipe Pose Landmarker.
 *
 * Scelta conforme al contratto V4.0 (§4, §11) e alla preferenza dell'utente:
 * - Elaborazione esclusivamente di fotografie statiche (`runningMode: 'IMAGE'`), nessun video.
 * - Nessuna API cloud né servizi a pagamento: il modello `pose_landmarker_lite.task` (~5,8 MB)
 *   e il runtime WASM vengono scaricati **solo su richiesta**, quando l'utente preme «Rileva».
 * - Le fotografie NON lasciano mai il browser: l'inferenza avviene interamente in locale.
 * - I marker manuali non vengono mai sovrascritti senza conferma esplicita.
 */

export const MEDIAPIPE_WASM_CDN =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304/wasm';

export const POSE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

export const DEFAULT_MIN_VISIBILITY = 0.35;

export interface RawLandmark {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
}

/** Marker anatomici rilevabili da MediaPipe (esclude i 4 marker bici: MC, pedale, sella, manubrio). */
export const ANATOMICAL_MARKERS: readonly MarkerName[] = [
  'toe',
  'heel',
  'ankle',
  'knee',
  'hip',
  'shoulder',
  'elbow',
  'wrist',
];

const LANDMARK_INDEX: Record<'right' | 'left', Partial<Record<MarkerName, number>>> = {
  right: {
    shoulder: 12,
    elbow: 14,
    wrist: 16,
    hip: 24,
    knee: 26,
    ankle: 28,
    heel: 30,
    toe: 32,
  },
  left: {
    shoulder: 11,
    elbow: 13,
    wrist: 15,
    hip: 23,
    knee: 25,
    ankle: 27,
    heel: 29,
    toe: 31,
  },
};

export interface PoseDetectionResult {
  detected: boolean;
  sideUsed: 'right' | 'left';
  markers: MarkerMap;
  foundCount: number;
  missingMarkers: MarkerName[];
  warnings: string[];
  reason: string;
}

/** Converte i 33 landmark grezzi di MediaPipe nei marker anatomici della foto, filtrando quelli poco visibili. */
export function mapLandmarksToMarkers(
  landmarks: readonly RawLandmark[],
  facing: Facing,
  options?: { minVisibility?: number; now?: string },
): PoseDetectionResult {
  const minVisibility = options?.minVisibility ?? DEFAULT_MIN_VISIBILITY;
  const now = options?.now ?? new Date().toISOString();

  if (!landmarks || landmarks.length < 33) {
    return {
      detected: false,
      sideUsed: facing,
      markers: {},
      foundCount: 0,
      missingMarkers: [...ANATOMICAL_MARKERS],
      warnings: [],
      reason: 'Nessuna persona rilevata nella fotografia. Inserisci i marker manualmente.',
    };
  }

  const preferredSide: 'right' | 'left' = facing === 'right' ? 'right' : 'left';
  const otherSide: 'right' | 'left' = preferredSide === 'right' ? 'left' : 'right';

  const avgVis = (side: 'right' | 'left'): number => {
    const map = LANDMARK_INDEX[side];
    let sum = 0;
    let count = 0;
    for (const marker of ANATOMICAL_MARKERS) {
      const idx = map[marker];
      if (idx === undefined) continue;
      const lm = landmarks[idx];
      if (!lm) continue;
      sum += clamp01(lm.visibility ?? 0.5);
      count++;
    }
    return count > 0 ? sum / count : 0;
  };

  const visPreferred = avgVis(preferredSide);
  const visOther = avgVis(otherSide);
  const warnings: string[] = [];

  // Usa il lato opposto solo se la visibilità media è nettamente migliore
  let sideUsed = preferredSide;
  if (visOther > visPreferred + 0.18) {
    sideUsed = otherSide;
    warnings.push(
      `Usato il lato ${sideUsed === 'right' ? 'destro' : 'sinistro'} dell’atleta perché molto più visibile rispetto al verso selezionato (${facing === 'right' ? 'destra' : 'sinistra'}). Verifica la corrispondenza.`,
    );
  }

  const indices = LANDMARK_INDEX[sideUsed];
  const markers: MarkerMap = {};
  const missingMarkers: MarkerName[] = [];

  for (const name of ANATOMICAL_MARKERS) {
    const idx = indices[name];
    const lm = idx !== undefined ? landmarks[idx] : undefined;
    const confidence = lm && typeof lm.visibility === 'number' ? clamp01(lm.visibility) : undefined;
    const validCoord =
      lm &&
      Number.isFinite(lm.x) &&
      Number.isFinite(lm.y) &&
      lm.x >= 0 &&
      lm.x <= 1 &&
      lm.y >= 0 &&
      lm.y <= 1;

    if (!lm || !validCoord || (confidence !== undefined && confidence < minVisibility)) {
      missingMarkers.push(name);
      continue;
    }

    const point: MarkerPoint = {
      x: lm.x,
      y: lm.y,
      source: 'estimated',
      updatedAt: now,
      ...(confidence !== undefined ? { confidence } : {}),
    };
    markers[name] = point;
  }

  const foundCount = Object.keys(markers).length;
  if (missingMarkers.length > 0) {
    warnings.push(
      `Marker non identificati o con bassa confidenza (< ${Math.round(minVisibility * 100)}%): ${missingMarkers.join(', ')}. Inseriscili manualmente senza affidarti a stime.`,
    );
  }

  const detected = foundCount > 0;
  const reason = detected
    ? `Rilevati ${foundCount}/${ANATOMICAL_MARKERS.length} punti anatomici (lato ${sideUsed === 'right' ? 'destro' : 'sinistro'}). Tutti i marker sono modificabili manualmente; MC, pedale, sella e manubrio restano da confermare a mano.`
    : 'I punti rilevati non hanno una confidenza sufficiente. Inserisci i marker manualmente.';

  return {
    detected,
    sideUsed,
    markers,
    foundCount,
    missingMarkers,
    warnings,
    reason,
  };
}

/**
 * Unisce i marker stimati con quelli esistenti nella foto.
 * Se `overwriteManual` è false, i marker già confermati manualmente NON vengono toccati.
 */
export function mergeDetectedMarkers(
  existing: MarkerMap,
  detected: MarkerMap,
  overwriteManual = false,
): { merged: MarkerMap; applied: MarkerName[]; skippedManual: MarkerName[] } {
  const merged: MarkerMap = { ...existing };
  const applied: MarkerName[] = [];
  const skippedManual: MarkerName[] = [];

  for (const [key, point] of Object.entries(detected) as Array<[MarkerName, MarkerPoint | undefined]>) {
    if (!point) continue;
    if (existing[key]?.source === 'manual' && !overwriteManual) {
      skippedManual.push(key);
      continue;
    }
    merged[key] = point;
    applied.push(key);
  }

  return { merged, applied, skippedManual };
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

// --- Caricamento pigro del runtime MediaPipe nel browser (download solo su richiesta) ---

interface LoadedLandmarker {
  detect: (image: HTMLImageElement) => { landmarks: RawLandmark[][] };
}

let cachedLandmarkerPromise: Promise<LoadedLandmarker> | null = null;

async function getLandmarker(): Promise<LoadedLandmarker> {
  if (!cachedLandmarkerPromise) {
    cachedLandmarkerPromise = (async () => {
      const vision = await import('@mediapipe/tasks-vision');
      const fileset = await vision.FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_CDN);
      return await vision.PoseLandmarker.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath: POSE_MODEL_URL,
          delegate: 'CPU',
        },
        runningMode: 'IMAGE',
        numPoses: 1,
      });
    })().catch((error) => {
      cachedLandmarkerPromise = null;
      throw error;
    });
  }
  return cachedLandmarkerPromise;
}

/** Scarica su richiesta MediaPipe Pose Landmarker ed esegue la stima su un'immagine statica locale. */
export async function detectPoseFromUrl(
  url: string,
  facing: Facing,
  minVisibility = DEFAULT_MIN_VISIBILITY,
): Promise<PoseDetectionResult> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Impossibile decodificare l’immagine (formato non supportato dal browser).'));
    el.src = url;
  });

  const landmarker = await getLandmarker();
  const output = landmarker.detect(img);
  const firstPose = output.landmarks?.[0] ?? [];
  return mapLandmarksToMarkers(firstPose, facing, { minVisibility });
}
