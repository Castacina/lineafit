import { useEffect, useMemo, useRef, useState } from 'react';
import { getPhoto } from './lib/geometry';
import {
  buildCaptionLines, buildOverlayScene, drawOverlayScene, exportOverlayCanvas,
  type CanvasFactory, type OverlayImages, type OverlayOptions,
} from './lib/overlay';
import type { BikeKey, PhotoRecord, Pose, SessionState } from './lib/types';

export interface OverlaySize { width: number; height: number }

const decodable = (photo?: PhotoRecord): boolean => Boolean(photo?.previewUrl) && !photo!.mimeType.includes('heic') && !photo!.mimeType.includes('heif');

function loadImage(url: string): Promise<HTMLImageElement | undefined> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(undefined);
    image.src = url;
  });
}

async function loadImages(photos: Array<PhotoRecord | undefined>): Promise<OverlayImages> {
  const images: OverlayImages = {};
  for (const photo of photos) {
    if (photo && decodable(photo)) {
      const image = await loadImage(photo.previewUrl!);
      if (image) images[photo.id] = image;
    }
  }
  return images;
}

function undecodableBikes(photo1?: PhotoRecord, photo2?: PhotoRecord): BikeKey[] {
  const bikes: BikeKey[] = [];
  if (photo1 && !decodable(photo1)) bikes.push('bike1');
  if (photo2 && !decodable(photo2)) bikes.push('bike2');
  return bikes;
}

/**
 * Sovrapposizione: un unico canvas disegnato da `drawOverlayScene`, la stessa funzione usata per il PNG.
 * Foto di Bici 1 e Bici 2 sono allineate su MC e portate alla stessa scala fisica (mm), ciascuna con la propria calibrazione.
 */
export function OverlayCanvas({ state, pose, options, onSize }: { state: SessionState; pose: Pose; options: OverlayOptions; onSize: (size: OverlaySize) => void }): JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<OverlaySize>({ width: 0, height: 0 });
  const [images, setImages] = useState<OverlayImages>({});
  const photo1 = getPhoto(state.photos, 'bike1', pose, 0);
  const photo2 = getPhoto(state.photos, 'bike2', pose, 0);
  const imageKey = `${photo1?.id}:${photo1?.previewUrl}|${photo2?.id}:${photo2?.previewUrl}`;

  useEffect(() => {
    let cancelled = false;
    void loadImages([photo1, photo2]).then((loaded) => { if (!cancelled) setImages(loaded); });
    return () => { cancelled = true; };
  }, [imageKey]);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return undefined;
    const update = (): void => {
      const next = { width: Math.round(element.clientWidth), height: Math.round(element.clientHeight) };
      setSize((previous) => (previous.width === next.width && previous.height === next.height ? previous : next));
      if (next.width > 0 && next.height > 0) onSize(next);
    };
    update();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    observer?.observe(element);
    window.addEventListener('resize', update);
    return () => { observer?.disconnect(); window.removeEventListener('resize', update); };
  }, []);

  const scene = useMemo(() => (size.width > 0 && size.height > 0
    ? buildOverlayScene({ photo1, photo2, bike1: state.bikes.bike1, bike2: state.bikes.bike2, simulation: state.simulation, options, width: size.width, height: size.height, undecodable: undecodableBikes(photo1, photo2) })
    : null), [photo1, photo2, state.bikes, state.simulation, options, size]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !scene) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(scene.width * ratio);
    canvas.height = Math.round(scene.height * ratio);
    const context = canvas.getContext('2d');
    if (!context) return;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.scale(ratio, ratio);
    drawOverlayScene(context, scene, images);
  }, [scene, images]);

  return <div className="overlay-canvas" ref={containerRef}><canvas ref={canvasRef} role="img" aria-label={`Sovrapposizione geometrica delle due biciclette, posa ${pose}°`} /></div>;
}

const domCanvas: CanvasFactory = (width, height) => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

/** PNG della sovrapposizione effettiva: stessa scena e stesso disegno dell'anteprima (stesse dimensioni logiche), più la didascalia. */
export async function exportOverlayPng(input: { state: SessionState; pose: Pose; options: OverlayOptions; size: OverlaySize }): Promise<Blob | null> {
  const { state, pose, options, size } = input;
  const photo1 = getPhoto(state.photos, 'bike1', pose, 0);
  const photo2 = getPhoto(state.photos, 'bike2', pose, 0);
  const images = await loadImages([photo1, photo2]);
  const scene = buildOverlayScene({ photo1, photo2, bike1: state.bikes.bike1, bike2: state.bikes.bike2, simulation: state.simulation, options, width: size.width, height: size.height, undecodable: undecodableBikes(photo1, photo2) });
  const lines = buildCaptionLines({ pose, scene, photo1, photo2, bike1: state.bikes.bike1, bike2: state.bikes.bike2, date: new Date() });
  const pixelScale = Math.min(4, Math.max(2, Math.ceil(1800 / size.width)));
  const canvas = exportOverlayCanvas(domCanvas, scene, images, lines, pixelScale) as HTMLCanvasElement;
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}
