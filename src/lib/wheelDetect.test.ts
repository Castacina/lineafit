import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { detectWheelFromPixels, type ImagePixels } from './wheelDetect';

function renderWheelScene(options: {
  width: number;
  height: number;
  cx: number;
  cy: number;
  outerR: number;
  innerRimR?: number;
  tireThickness?: number;
  spokes?: boolean;
  frame?: boolean;
  occludeFraction?: number;
  noiseLevel?: number;
  darkBg?: boolean;
}): ImagePixels {
  const { width, height, cx, cy, outerR, tireThickness = Math.max(8, outerR * 0.08), darkBg = false } = options;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = darkBg ? '#182230' : '#f1f4f7';
  ctx.fillRect(0, 0, width, height);

  const rimR = options.innerRimR ?? outerR - tireThickness;
  // Pneumatico esterno
  ctx.beginPath();
  ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
  ctx.fillStyle = darkBg ? '#d8e0e8' : '#1f262e';
  ctx.fill();

  // Cerchio interno
  ctx.beginPath();
  ctx.arc(cx, cy, rimR, 0, Math.PI * 2);
  ctx.fillStyle = darkBg ? '#4f6478' : '#b7c2cc';
  ctx.fill();

  // Interno ruota
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(4, rimR - Math.max(5, outerR * 0.05)), 0, Math.PI * 2);
  ctx.fillStyle = darkBg ? '#182230' : '#f1f4f7';
  ctx.fill();

  // Raggi
  if (options.spokes) {
    ctx.strokeStyle = darkBg ? '#738598' : '#7b8794';
    ctx.lineWidth = 1.5;
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(a) * rimR, cy + Math.sin(a) * rimR);
      ctx.stroke();
    }
  }

  // Telaio / forcella davanti
  if (options.frame) {
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + outerR * 1.15, cy - outerR * 0.1);
    ctx.lineTo(cx + outerR * 0.65, cy - outerR * 1.05);
    ctx.closePath();
    ctx.stroke();
  }

  // Occlusione parziale (rettangolo che copre parte della ruota)
  if (options.occludeFraction && options.occludeFraction > 0) {
    ctx.fillStyle = darkBg ? '#182230' : '#f1f4f7';
    if (options.occludeFraction <= 0.5) {
      ctx.fillRect(cx - outerR - 10, cy - outerR - 10, outerR * (options.occludeFraction * 2), outerR * 2 + 20);
    } else {
      ctx.fillRect(cx - outerR - 10, cy - outerR - 10, outerR * 2 * options.occludeFraction, outerR * 2 + 20);
    }
  }

  const imageData = ctx.getImageData(0, 0, width, height);
  if (options.noiseLevel && options.noiseLevel > 0) {
    // Rumore deterministico (LCG) per test riproducibili
    let seed = 42;
    const next = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0xffffffff - 0.5;
    };
    const amp = options.noiseLevel * 255;
    for (let i = 0; i < imageData.data.length; i += 4) {
      const n = next() * amp;
      imageData.data[i] = Math.max(0, Math.min(255, imageData.data[i] + n));
      imageData.data[i + 1] = Math.max(0, Math.min(255, imageData.data[i + 1] + n));
      imageData.data[i + 2] = Math.max(0, Math.min(255, imageData.data[i + 2] + n));
    }
  }

  return { width: imageData.width, height: imageData.height, data: imageData.data };
}

describe('detectWheelFromPixels (Hough circolare)', () => {
  it('rileva correttamente centro e diametro esterno di una ruota su sfondo chiaro', () => {
    const img = renderWheelScene({ width: 800, height: 520, cx: 260, cy: 310, outerR: 135, spokes: true });
    const res = detectWheelFromPixels(img);
    expect(res.detected).toBe(true);
    expect(res.reliability === 'high' || res.reliability === 'medium').toBe(true);
    expect(Math.abs(res.centerX! - 260)).toBeLessThan(6);
    expect(Math.abs(res.centerY! - 310)).toBeLessThan(6);
    // Tolleranza sul diametro: entro ~4% del diametro reale (270 px)
    expect(Math.abs(res.diameterPx! - 270)).toBeLessThan(12);
    expect(res.arcCoverage).toBeGreaterThan(0.75);
  });

  it('rileva ruote di diametro differente a scale differenti', () => {
    const small = renderWheelScene({ width: 900, height: 600, cx: 300, cy: 350, outerR: 110 });
    const large = renderWheelScene({ width: 900, height: 600, cx: 520, cy: 320, outerR: 190 });
    const resSmall = detectWheelFromPixels(small);
    const resLarge = detectWheelFromPixels(large);

    expect(resSmall.detected).toBe(true);
    expect(resLarge.detected).toBe(true);
    expect(Math.abs(resSmall.diameterPx! - 220)).toBeLessThan(12);
    expect(Math.abs(resLarge.diameterPx! - 380)).toBeLessThan(18);
    expect(resLarge.diameterPx!).toBeGreaterThan(resSmall.diameterPx! * 1.6);
  });

  it('seleziona il contorno esterno (pneumatico) invece del cerchio interno', () => {
    const img = renderWheelScene({
      width: 720,
      height: 480,
      cx: 360,
      cy: 250,
      outerR: 140,
      innerRimR: 124,
      spokes: true,
    });
    const res = detectWheelFromPixels(img);
    expect(res.detected).toBe(true);
    expect(Math.abs(res.diameterPx! - 280)).toBeLessThan(14);
  });

  it('gestisce una ruota parzialmente nascosta e emette un avviso di copertura', () => {
    const img = renderWheelScene({
      width: 760,
      height: 500,
      cx: 380,
      cy: 260,
      outerR: 130,
      occludeFraction: 0.45,
      spokes: true,
    });
    const res = detectWheelFromPixels(img);
    expect(res.detected).toBe(true);
    expect(Math.abs(res.diameterPx! - 260)).toBeLessThan(16);
    expect(res.arcCoverage).toBeLessThan(0.75);
    expect(res.warnings.length).toBeGreaterThan(0);
  });

  it('funziona con sfondo scuro (polarità invertita) e rumore', () => {
    const img = renderWheelScene({
      width: 760,
      height: 500,
      cx: 310,
      cy: 270,
      outerR: 128,
      darkBg: true,
      spokes: true,
      frame: true,
      noiseLevel: 0.14,
    });
    const res = detectWheelFromPixels(img);
    expect(res.detected).toBe(true);
    expect(Math.abs(res.centerX! - 310)).toBeLessThan(8);
    expect(Math.abs(res.centerY! - 270)).toBeLessThan(8);
    expect(Math.abs(res.diameterPx! - 256)).toBeLessThan(16);
  });

  it('è invariante al ribaltamento orizzontale (bici a destra vs sinistra)', () => {
    const imgRight = renderWheelScene({ width: 800, height: 520, cx: 240, cy: 300, outerR: 130, spokes: true });
    // Specchia orizzontalmente
    const flipped = new Uint8ClampedArray(imgRight.data.length);
    for (let y = 0; y < imgRight.height; y++) {
      for (let x = 0; x < imgRight.width; x++) {
        const src = (y * imgRight.width + x) * 4;
        const dst = (y * imgRight.width + (imgRight.width - 1 - x)) * 4;
        flipped[dst] = imgRight.data[src];
        flipped[dst + 1] = imgRight.data[src + 1];
        flipped[dst + 2] = imgRight.data[src + 2];
        flipped[dst + 3] = imgRight.data[src + 3];
      }
    }
    const resR = detectWheelFromPixels(imgRight);
    const resL = detectWheelFromPixels({ width: imgRight.width, height: imgRight.height, data: flipped });
    expect(resR.detected).toBe(true);
    expect(resL.detected).toBe(true);
    expect(Math.abs(resR.diameterPx! - resL.diameterPx!)).toBeLessThan(4);
    expect(Math.abs(resR.centerX! + resL.centerX! - imgRight.width)).toBeLessThan(4);
  });

  it('rifiuta immagini senza ruota riconoscibile (tinta unita o rettangolo)', () => {
    const flatCanvas = createCanvas(400, 300);
    const fctx = flatCanvas.getContext('2d');
    fctx.fillStyle = '#dde3e8';
    fctx.fillRect(0, 0, 400, 300);
    const flat = fctx.getImageData(0, 0, 400, 300);
    const resFlat = detectWheelFromPixels({ width: 400, height: 300, data: flat.data });
    expect(resFlat.detected).toBe(false);
    expect(resFlat.reliability).toBe('none');

    const rectCanvas = createCanvas(500, 400);
    const rctx = rectCanvas.getContext('2d');
    rctx.fillStyle = '#ffffff';
    rctx.fillRect(0, 0, 500, 400);
    rctx.strokeStyle = '#000000';
    rctx.lineWidth = 8;
    rctx.strokeRect(100, 80, 300, 220);
    const rectImg = rctx.getImageData(0, 0, 500, 400);
    const resRect = detectWheelFromPixels({ width: 500, height: 400, data: rectImg.data });
    expect(resRect.detected).toBe(false);
  });
});
