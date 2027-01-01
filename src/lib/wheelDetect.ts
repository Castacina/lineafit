/**
 * Rilevamento automatico del cerchio ruota tramite trasformata di Hough circolare
 * guidata dal gradiente (in TypeScript puro, senza dipendenze esterne né API cloud).
 *
 * Scelta progettuale: OpenCV.js pesa 8-10 MB ed è complicato da includere offline.
 * Questa implementazione è deterministica, gratuita, eseguibile nel browser in poche
 * decine di millisecondi e verificabile direttamente con test raster in Node.
 */

export interface ImagePixels {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

export type WheelReliability = 'high' | 'medium' | 'low' | 'none';

export interface WheelCandidate {
  /** Centro X in pixel dell'immagine originale. */
  centerX: number;
  /** Centro Y in pixel dell'immagine originale. */
  centerY: number;
  /** Raggio in pixel dell'immagine originale. */
  radiusPx: number;
  /** Diametro in pixel dell'immagine originale. */
  diameterPx: number;
  /** Frazione di settori angolari (0..1) con bordi coerenti. */
  arcCoverage: number;
  /** Scarto quadratico medio radiale in pixel originali. */
  radialRmsPx: number;
  /** Punteggio sintetico 0..1 basato su copertura, allineamento radiale e supporto bordi. */
  confidence: number;
  /** Numero di punti di bordo allineati (inlier) trovati sulla circonferenza. */
  inlierCount: number;
}

export interface WheelDetectionResult {
  detected: boolean;
  centerX?: number;
  centerY?: number;
  radiusPx?: number;
  diameterPx?: number;
  confidence: number;
  reliability: WheelReliability;
  arcCoverage: number;
  radialRmsPx?: number;
  candidates: WheelCandidate[];
  reason: string;
  warnings: string[];
}

export interface WheelDetectOptions {
  /** Dimensione massima di lavoro (px) per il downscaling. Default 420. */
  maxWorkDim?: number;
  /** Raggio minimo come frazione di min(width, height). Default 0.11. */
  minRadiusFraction?: number;
  /** Raggio massimo come frazione di min(width, height). Default 0.45. */
  maxRadiusFraction?: number;
  /** Numero di settori angolari per stimare la copertura dell'arco. Default 36. */
  sectors?: number;
  /** Numero massimo di candidati restituiti. Default 3. */
  maxCandidates?: number;
}

const DEFAULT_OPTIONS: Required<WheelDetectOptions> = {
  maxWorkDim: 420,
  minRadiusFraction: 0.11,
  maxRadiusFraction: 0.45,
  sectors: 36,
  maxCandidates: 3,
};

/** Rileva automaticamente centro e diametro esterno (pneumatico) di una ruota da pixel RGBA. */
export function detectWheelFromPixels(
  image: ImagePixels,
  userOptions?: WheelDetectOptions,
): WheelDetectionResult {
  const opts = { ...DEFAULT_OPTIONS, ...userOptions };
  const { width: origW, height: origH, data } = image;

  if (!origW || !origH || data.length < origW * origH * 4) {
    return emptyResult('Immagine non valida o dimensioni nulle.');
  }
  if (origW < 40 || origH < 40) {
    return emptyResult('Immagine troppo piccola per rilevare una ruota in modo affidabile.');
  }

  // 1. Downscale in scala di grigi (luminanza Rec. 709)
  const scale = Math.min(1, opts.maxWorkDim / Math.max(origW, origH));
  const w = Math.max(24, Math.round(origW * scale));
  const h = Math.max(24, Math.round(origH * scale));
  const invScale = origW / w; // ≈ origH / h
  const gray = downsampleToGray(image, w, h);

  // 2. Filtro gaussiano 3x3 per attenuare il rumore
  const blurred = gaussianBlur3x3(gray, w, h);

  // 3. Gradiente Sobel
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  const mag = new Float32Array(w * h);
  let maxMag = 0;

  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = row + x;
      const a = blurred[idx - w - 1];
      const b = blurred[idx - w];
      const c = blurred[idx - w + 1];
      const d = blurred[idx - 1];
      const f = blurred[idx + 1];
      const g = blurred[idx + w - 1];
      const hh = blurred[idx + w];
      const ii = blurred[idx + w + 1];
      const dx = -a + c - 2 * d + 2 * f - g + ii;
      const dy = -a - 2 * b - c + g + 2 * hh + ii;
      const m = Math.hypot(dx, dy);
      gx[idx] = dx;
      gy[idx] = dy;
      mag[idx] = m;
      if (m > maxMag) maxMag = m;
    }
  }

  if (maxMag < 18) {
    return emptyResult('Contrasto insufficiente: nessun bordo netto rilevato nell’immagine.');
  }

  // Soglia adattiva: mantieni i bordi forti limitando il numero di votanti per prestazioni
  const edgeThreshold = computeAdaptiveEdgeThreshold(mag, w, h, maxMag);
  const edgeX: number[] = [];
  const edgeY: number[] = [];
  const edgeNx: number[] = [];
  const edgeNy: number[] = [];
  const edgeMag: number[] = [];

  for (let y = 2; y < h - 2; y++) {
    const row = y * w;
    for (let x = 2; x < w - 2; x++) {
      const idx = row + x;
      const m = mag[idx];
      if (m < edgeThreshold) continue;
      // Non-maximum suppression lungo la direzione del gradiente
      const nx = gx[idx] / m;
      const ny = gy[idx] / m;
      const ax = Math.round(x + nx);
      const ay = Math.round(y + ny);
      const bx = Math.round(x - nx);
      const by = Math.round(y - ny);
      if (m < mag[ay * w + ax] || m < mag[by * w + bx]) continue;
      edgeX.push(x);
      edgeY.push(y);
      edgeNx.push(nx);
      edgeNy.push(ny);
      edgeMag.push(m);
    }
  }

  if (edgeX.length < 30) {
    return emptyResult('Troppi pochi punti di bordo per identificare una circonferenza.');
  }

  // 4. Accumulatore Hough sui centri (passo 2 px per robustezza al rumore e velocità)
  const minDim = Math.min(w, h);
  const minR = Math.max(10, Math.round(minDim * opts.minRadiusFraction));
  const maxR = Math.max(minR + 6, Math.round(minDim * opts.maxRadiusFraction));
  const binStep = 2;
  const aw = Math.ceil(w / binStep);
  const ah = Math.ceil(h / binStep);
  const acc = new Float32Array(aw * ah);

  // Sottocampionamento uniforme se ci sono tantissimi pixel di bordo
  const maxVoters = 4500;
  const stride = Math.max(1, Math.floor(edgeX.length / maxVoters));
  const rStep = 2;

  for (let i = 0; i < edgeX.length; i += stride) {
    const ex = edgeX[i];
    const ey = edgeY[i];
    const nx = edgeNx[i];
    const ny = edgeNy[i];
    const weight = Math.min(2.0, edgeMag[i] / (edgeThreshold * 2));
    for (let r = minR; r <= maxR; r += rStep) {
      // Vota in entrambe le direzioni della normale (gestisce sia pneumatico scuro su sfondo chiaro che viceversa)
      const cx1 = Math.floor((ex + nx * r) / binStep);
      const cy1 = Math.floor((ey + ny * r) / binStep);
      if (cx1 >= 0 && cx1 < aw && cy1 >= 0 && cy1 < ah) {
        acc[cy1 * aw + cx1] += weight;
      }
      const cx2 = Math.floor((ex - nx * r) / binStep);
      const cy2 = Math.floor((ey - ny * r) / binStep);
      if (cx2 >= 0 && cx2 < aw && cy2 >= 0 && cy2 < ah) {
        acc[cy2 * aw + cx2] += weight;
      }
    }
  }

  // 5. Estrazione dei picchi locali di centro con soppressione non-massimi
  const centerPeaks = findCenterPeaks(acc, aw, ah, binStep, minR);
  if (centerPeaks.length === 0) {
    return emptyResult('Nessun centro ruota plausibile rilevato nell’immagine.');
  }

  // 6. Per ogni centro candidato, trova i picchi radiali (cerchio + eventuale contorno esterno pneumatico)
  const candidates: WheelCandidate[] = [];
  for (const peak of centerPeaks) {
    const rPeaks = findRadialPeaks(peak.cx, peak.cy, edgeX, edgeY, edgeNx, edgeNy, minR, maxR);
    for (const rInit of rPeaks) {
      const refined = refineCircleLeastSquares(
        peak.cx,
        peak.cy,
        rInit,
        edgeX,
        edgeY,
        edgeNx,
        edgeNy,
        opts.sectors,
      );
      if (!refined) continue;
      if (refined.r < minR * 0.85 || refined.r > maxR * 1.15) continue;
      // Verifica che la circonferenza non sia praticamente tutta fuori immagine
      const outerRefined = maybeExpandToOuterTire(
        refined,
        edgeX,
        edgeY,
        edgeNx,
        edgeNy,
        maxR,
        opts.sectors,
      );
      const cand: WheelCandidate = {
        centerX: outerRefined.cx * invScale,
        centerY: outerRefined.cy * invScale,
        radiusPx: outerRefined.r * invScale,
        diameterPx: outerRefined.r * 2 * invScale,
        arcCoverage: outerRefined.arcCoverage,
        radialRmsPx: outerRefined.rms * invScale,
        confidence: outerRefined.confidence,
        inlierCount: outerRefined.inliers,
      };
      // Evita duplicati quasi identici
      const duplicate = candidates.some(
        (existing) =>
          Math.hypot(existing.centerX - cand.centerX, existing.centerY - cand.centerY) < Math.max(12, cand.radiusPx * 0.12) &&
          Math.abs(existing.radiusPx - cand.radiusPx) < Math.max(10, cand.radiusPx * 0.08),
      );
      if (!duplicate) candidates.push(cand);
    }
  }

  // Ordina per punteggio dando una leggera preferenza al contorno esterno se quasi a pari merito
  candidates.sort((a, b) => {
    const concentric =
      Math.hypot(a.centerX - b.centerX, a.centerY - b.centerY) < Math.max(8, Math.min(a.radiusPx, b.radiusPx) * 0.08);
    if (concentric && Math.abs(a.confidence - b.confidence) < 0.08) {
      return b.radiusPx - a.radiusPx;
    }
    return b.confidence - a.confidence;
  });

  const best = candidates[0];
  if (!best || best.arcCoverage < 0.42 || best.confidence < 0.34) {
    return {
      detected: false,
      confidence: best ? best.confidence : 0,
      reliability: 'none',
      arcCoverage: best ? best.arcCoverage : 0,
      candidates: candidates.slice(0, opts.maxCandidates),
      reason: 'Nessuna ruota sufficientemente chiara rilevata. Inserisci o regola il diametro manualmente.',
      warnings: ['Rilevamento automatico non affidabile su questa foto: usa la calibrazione manuale.'],
    };
  }

  const reliability = classifyReliability(best.confidence, best.arcCoverage);
  const warnings: string[] = [];

  if (best.arcCoverage < 0.6) {
    warnings.push(
      `Ruota parzialmente nascosta: solo il ${Math.round(best.arcCoverage * 100)}% della circonferenza mostra bordi coerenti.`,
    );
  }
  if (reliability === 'low') {
    warnings.push('Affidabilità bassa: verifica e correggi manualmente centro e diametro prima di usare la scala.');
  } else if (reliability === 'medium') {
    warnings.push('Affidabilità media: controlla che il cerchio coincida con il bordo esterno dello pneumatico.');
  }
  if (candidates.length > 1) {
    const second = candidates[1];
    const sep = Math.hypot(best.centerX - second.centerX, best.centerY - second.centerY);
    if (sep > best.radiusPx * 0.4 && second.confidence > best.confidence * 0.85) {
      warnings.push('Rilevate più circonferenze simili (es. ruota anteriore e posteriore): controlla che sia selezionata la ruota desiderata.');
    }
  }

  const reason = `Rilevata ruota con diametro ${best.diameterPx.toFixed(0)} px (copertura arco ${Math.round(best.arcCoverage * 100)}%, affidabilità ${reliabilityLabel(reliability)}).`;

  return {
    detected: true,
    centerX: best.centerX,
    centerY: best.centerY,
    radiusPx: best.radiusPx,
    diameterPx: best.diameterPx,
    confidence: best.confidence,
    reliability,
    arcCoverage: best.arcCoverage,
    radialRmsPx: best.radialRmsPx,
    candidates: candidates.slice(0, opts.maxCandidates),
    reason,
    warnings,
  };
}

/** Wrapper per il browser: carica l'URL (es. blob URL locale) in un canvas e avvia Hough. */
export async function detectWheelFromUrl(
  url: string,
  options?: WheelDetectOptions,
): Promise<WheelDetectionResult> {
  const img = await loadHtmlImage(url);
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) return emptyResult('Contesto canvas 2D non disponibile nel browser.');
  ctx.drawImage(img, 0, 0);
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return detectWheelFromPixels(
    { width: imageData.width, height: imageData.height, data: imageData.data },
    options,
  );
}

function loadHtmlImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Impossibile decodificare l’immagine (formato non supportato dal browser).'));
    img.src = url;
  });
}

function emptyResult(reason: string): WheelDetectionResult {
  return {
    detected: false,
    confidence: 0,
    reliability: 'none',
    arcCoverage: 0,
    candidates: [],
    reason,
    warnings: [],
  };
}

function reliabilityLabel(reliability: WheelReliability): string {
  switch (reliability) {
    case 'high':
      return 'alta';
    case 'medium':
      return 'media';
    case 'low':
      return 'bassa';
    default:
      return 'nulla';
  }
}

function classifyReliability(confidence: number, arcCoverage: number): WheelReliability {
  if (confidence >= 0.72 && arcCoverage >= 0.65) return 'high';
  if (confidence >= 0.45 && arcCoverage >= 0.50) return 'medium';
  if (confidence >= 0.34 && arcCoverage >= 0.42) return 'low';
  return 'none';
}

function downsampleToGray(image: ImagePixels, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  const { width: srcW, height: srcH, data } = image;
  const sx = srcW / w;
  const sy = srcH / h;

  for (let y = 0; y < h; y++) {
    const y0 = Math.min(srcH - 1, Math.floor(y * sy));
    const y1 = Math.min(srcH - 1, Math.max(y0, Math.floor((y + 1) * sy) - 1));
    for (let x = 0; x < w; x++) {
      const x0 = Math.min(srcW - 1, Math.floor(x * sx));
      const x1 = Math.min(srcW - 1, Math.max(x0, Math.floor((x + 1) * sx) - 1));
      let sum = 0;
      let count = 0;
      // Campionamento semplice sul blocco (al massimo 2x2 punti se blocco grande)
      const stepY = Math.max(1, Math.floor((y1 - y0 + 1) / 2));
      const stepX = Math.max(1, Math.floor((x1 - x0 + 1) / 2));
      for (let yy = y0; yy <= y1; yy += stepY) {
        const row = yy * srcW * 4;
        for (let xx = x0; xx <= x1; xx += stepX) {
          const idx = row + xx * 4;
          sum += 0.2126 * data[idx] + 0.7152 * data[idx + 1] + 0.0722 * data[idx + 2];
          count++;
        }
      }
      out[y * w + x] = count > 0 ? sum / count : 0;
    }
  }
  return out;
}

function gaussianBlur3x3(src: Float32Array, w: number, h: number): Float32Array {
  const dst = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const ym = Math.max(0, y - 1) * w;
    const y0 = y * w;
    const yp = Math.min(h - 1, y + 1) * w;
    for (let x = 0; x < w; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(w - 1, x + 1);
      dst[y0 + x] =
        (src[ym + xm] + 2 * src[ym + x] + src[ym + xp] +
          2 * src[y0 + xm] + 4 * src[y0 + x] + 2 * src[y0 + xp] +
          src[yp + xm] + 2 * src[yp + x] + src[yp + xp]) /
        16;
    }
  }
  return dst;
}

function computeAdaptiveEdgeThreshold(mag: Float32Array, w: number, h: number, maxMag: number): number {
  const base = Math.max(22, maxMag * 0.2);
  // Istogramma grezzo per evitare di saturare con troppo rumore
  const bins = 64;
  const hist = new Int32Array(bins);
  let total = 0;
  for (let y = 2; y < h - 2; y++) {
    const row = y * w;
    for (let x = 2; x < w - 2; x++) {
      const m = mag[row + x];
      if (m > 10) {
        const b = Math.min(bins - 1, Math.floor((m / maxMag) * bins));
        hist[b]++;
        total++;
      }
    }
  }
  if (total === 0) return base;
  // Mantieni circa il 18% dei bordi più forti sopra 10
  const target = Math.floor(total * 0.18);
  let acc = 0;
  for (let b = bins - 1; b >= 0; b--) {
    acc += hist[b];
    if (acc >= target) {
      const pThresh = (b / bins) * maxMag;
      return Math.max(22, Math.min(maxMag * 0.45, Math.max(base, pThresh)));
    }
  }
  return base;
}

function findCenterPeaks(
  acc: Float32Array,
  aw: number,
  ah: number,
  binStep: number,
  minR: number,
): Array<{ cx: number; cy: number; score: number }> {
  const smoothed = new Float32Array(aw * ah);
  let maxScore = 0;
  for (let y = 1; y < ah - 1; y++) {
    const r = y * aw;
    for (let x = 1; x < aw - 1; x++) {
      const v =
        acc[r - aw + x - 1] + acc[r - aw + x] + acc[r - aw + x + 1] +
        acc[r + x - 1] + 2 * acc[r + x] + acc[r + x + 1] +
        acc[r + aw + x - 1] + acc[r + aw + x] + acc[r + aw + x + 1];
      smoothed[r + x] = v;
      if (v > maxScore) maxScore = v;
    }
  }
  if (maxScore <= 0) return [];

  const minSep = Math.max(10, Math.round(minR * 0.5));
  const raw: Array<{ cx: number; cy: number; score: number }> = [];
  const floorScore = maxScore * 0.38;

  for (let y = 1; y < ah - 1; y++) {
    const r = y * aw;
    for (let x = 1; x < aw - 1; x++) {
      const s = smoothed[r + x];
      if (s < floorScore) continue;
      if (
        s >= smoothed[r - aw + x] &&
        s >= smoothed[r + aw + x] &&
        s >= smoothed[r + x - 1] &&
        s >= smoothed[r + x + 1]
      ) {
        raw.push({ cx: (x + 0.5) * binStep, cy: (y + 0.5) * binStep, score: s });
      }
    }
  }

  raw.sort((a, b) => b.score - a.score);
  const selected: Array<{ cx: number; cy: number; score: number }> = [];
  for (const peak of raw) {
    if (selected.some((p) => Math.hypot(p.cx - peak.cx, p.cy - peak.cy) < minSep)) continue;
    selected.push(peak);
    if (selected.length >= 6) break;
  }
  return selected;
}

function findRadialPeaks(
  cx: number,
  cy: number,
  edgeX: number[],
  edgeY: number[],
  edgeNx: number[],
  edgeNy: number[],
  minR: number,
  maxR: number,
): number[] {
  const len = maxR - minR + 1;
  const hist = new Float32Array(len);

  for (let i = 0; i < edgeX.length; i++) {
    const dx = edgeX[i] - cx;
    const dy = edgeY[i] - cy;
    const r = Math.hypot(dx, dy);
    if (r < minR - 2 || r > maxR + 2) continue;
    const dot = Math.abs((dx * edgeNx[i] + dy * edgeNy[i]) / (r || 1));
    if (dot < 0.78) continue;
    const bin = Math.round(r) - minR;
    if (bin >= 0 && bin < len) {
      hist[bin] += dot;
      if (bin > 0) hist[bin - 1] += dot * 0.5;
      if (bin < len - 1) hist[bin + 1] += dot * 0.5;
    }
  }

  let maxVal = 0;
  for (let i = 0; i < len; i++) {
    if (hist[i] > maxVal) maxVal = hist[i];
  }
  if (maxVal < 6) return [];

  const peaks: Array<{ r: number; v: number }> = [];
  for (let i = 1; i < len - 1; i++) {
    const v = hist[i];
    if (v < maxVal * 0.35) continue;
    if (v >= hist[i - 1] && v >= hist[i + 1]) {
      peaks.push({ r: minR + i, v });
    }
  }
  peaks.sort((a, b) => b.v - a.v);

  const chosen: number[] = [];
  for (const p of peaks) {
    if (chosen.some((r) => Math.abs(r - p.r) < 5)) continue;
    chosen.push(p.r);
    if (chosen.length >= 3) break;
  }
  return chosen;
}

interface RefinedCircle {
  cx: number;
  cy: number;
  r: number;
  arcCoverage: number;
  rms: number;
  inliers: number;
  confidence: number;
}

function refineCircleLeastSquares(
  cx0: number,
  cy0: number,
  r0: number,
  edgeX: number[],
  edgeY: number[],
  edgeNx: number[],
  edgeNy: number[],
  sectors: number,
): RefinedCircle | null {
  let cx = cx0;
  let cy = cy0;
  let r = r0;

  for (let iter = 0; iter < 3; iter++) {
    const band = iter === 0 ? Math.max(4, r * 0.06) : Math.max(2.5, r * 0.035);
    const ptsX: number[] = [];
    const ptsY: number[] = [];
    for (let i = 0; i < edgeX.length; i++) {
      const dx = edgeX[i] - cx;
      const dy = edgeY[i] - cy;
      const dist = Math.hypot(dx, dy);
      if (Math.abs(dist - r) > band) continue;
      const dot = Math.abs((dx * edgeNx[i] + dy * edgeNy[i]) / (dist || 1));
      if (dot < 0.72) continue;
      ptsX.push(edgeX[i]);
      ptsY.push(edgeY[i]);
    }
    if (ptsX.length < 15) return null;
    const fit = kasaCircleFit(ptsX, ptsY);
    if (!fit || !Number.isFinite(fit.r) || fit.r < 5) break;
    // Evita salti eccessivi in presenza di outlier/occlusioni
    if (Math.hypot(fit.cx - cx, fit.cy - cy) > r * 0.15 || Math.abs(fit.r - r) > r * 0.15) break;
    cx = fit.cx;
    cy = fit.cy;
    r = fit.r;
  }

  return evaluateCircle(cx, cy, r, edgeX, edgeY, edgeNx, edgeNy, sectors);
}

/** Fit algebrico di Kåsa con centering per stabilità numerica. */
function kasaCircleFit(xs: number[], ys: number[]): { cx: number; cy: number; r: number } | null {
  const n = xs.length;
  if (n < 3) return null;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += xs[i];
    my += ys[i];
  }
  mx /= n;
  my /= n;

  let suu = 0;
  let suv = 0;
  let svv = 0;
  let suuu = 0;
  let svvv = 0;
  let suvv = 0;
  let svuu = 0;

  for (let i = 0; i < n; i++) {
    const u = xs[i] - mx;
    const v = ys[i] - my;
    const uu = u * u;
    const vv = v * v;
    suu += uu;
    svv += vv;
    suv += u * v;
    suuu += uu * u;
    svvv += vv * v;
    suvv += u * vv;
    svuu += v * uu;
  }

  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-6) return null;
  const b1 = 0.5 * (suuu + suvv);
  const b2 = 0.5 * (svvv + svuu);
  const uc = (b1 * svv - b2 * suv) / det;
  const vc = (suu * b2 - suv * b1) / det;
  const r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / n);
  return { cx: mx + uc, cy: my + vc, r };
}

function evaluateCircle(
  cx: number,
  cy: number,
  r: number,
  edgeX: number[],
  edgeY: number[],
  edgeNx: number[],
  edgeNy: number[],
  sectors: number,
): RefinedCircle {
  const tol = Math.max(2.0, r * 0.018);
  const sectorHit = new Uint8Array(sectors);
  let sumSq = 0;
  let inliers = 0;

  for (let i = 0; i < edgeX.length; i++) {
    const dx = edgeX[i] - cx;
    const dy = edgeY[i] - cy;
    const dist = Math.hypot(dx, dy);
    const err = dist - r;
    if (Math.abs(err) > tol) continue;
    const dot = Math.abs((dx * edgeNx[i] + dy * edgeNy[i]) / (dist || 1));
    if (dot < 0.94) continue;
    sumSq += err * err;
    inliers++;
    const angle = Math.atan2(dy, dx); // -PI..PI
    const sec = Math.min(sectors - 1, Math.floor(((angle + Math.PI) / (2 * Math.PI)) * sectors));
    sectorHit[sec] = 1;
  }

  let covered = 0;
  for (let s = 0; s < sectors; s++) covered += sectorHit[s];
  const arcCoverage = covered / sectors;
  const rms = inliers > 0 ? Math.sqrt(sumSq / inliers) : r;

  // Coerenza radiale normalizzata (1.0 se RMS ~ 0, decresce fino a 0 intorno a tol)
  const rmsScore = Math.max(0, 1 - rms / (tol * 1.1));
  // Supporto densità lungo la circonferenza
  const expectedPerim = 2 * Math.PI * r;
  const supportScore = Math.min(1, inliers / Math.max(20, expectedPerim * 0.45));

  const confidence = Math.max(0, Math.min(1, arcCoverage * 0.55 + rmsScore * 0.25 + supportScore * 0.2));
  return { cx, cy, r, arcCoverage, rms, inliers, confidence };
}

/**
 * Se è stato rilevato il cerchio interno (cerchione), controlla se esiste un anello
 * concentrico coerente subito all'esterno (pneumatico) e seleziona quello esterno.
 */
function maybeExpandToOuterTire(
  base: RefinedCircle,
  edgeX: number[],
  edgeY: number[],
  edgeNx: number[],
  edgeNy: number[],
  maxR: number,
  sectors: number,
): RefinedCircle {
  const minOuter = Math.round(base.r * 1.03);
  const maxOuter = Math.min(Math.round(maxR * 1.12), Math.round(base.r * 1.18));
  if (maxOuter <= minOuter) return base;

  let bestOuter: RefinedCircle = base;
  let bestScore = 0;

  for (let rTry = minOuter; rTry <= maxOuter; rTry += 2) {
    const ev = evaluateCircle(base.cx, base.cy, rTry, edgeX, edgeY, edgeNx, edgeNy, sectors);
    if (ev.arcCoverage >= Math.max(0.4, base.arcCoverage * 0.65) && ev.confidence >= 0.35) {
      // Scegli l'anello esterno più coerente (privilegia raggio maggiore se copertura simile)
      const score = ev.confidence + (rTry - minOuter) * 0.002;
      if (score >= bestScore) {
        bestScore = score;
        bestOuter = ev;
      }
    }
  }

  if (bestOuter !== base) {
    const refined = refineCircleLeastSquares(
      bestOuter.cx,
      bestOuter.cy,
      bestOuter.r,
      edgeX,
      edgeY,
      edgeNx,
      edgeNy,
      sectors,
    );
    if (refined && refined.arcCoverage >= Math.max(0.38, base.arcCoverage * 0.6)) {
      return refined;
    }
  }
  return base;
}
