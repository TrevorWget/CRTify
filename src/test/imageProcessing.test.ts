import { describe, expect, it, vi } from 'vitest';
import {
  SHAPE_OPTIONS,
  createLayerEffect,
  createTextLayer,
  type GifFrame,
  type LoadedMedia,
  type TextLayer,
} from '../types/crt';
import { preferredExportFormat } from '../utils/exportDefaults';
import { frameIndexToTimeline, normalizeExportRange, selectFrameIndexes } from '../utils/exportRange';
import { sourceHasTransparency, spanDelay } from '../utils/exportShared';
import {
  defaultExportFilename,
  getVideoBitrate,
  getVideoCrf,
  percentToScale,
  sanitizeExportFilename,
  withExportExtension,
} from '../utils/imageExport';
import { applyLayerCanvasEffects } from '../utils/layerCanvasEffects';
import { assertFrameBudget, checkDimensions, MAX_DIMENSION, MAX_GIF_FRAMES } from '../utils/mediaLoader';
import { drawShapePath } from '../utils/shapeDrawing';

interface DrawCall {
  method: string;
  args: unknown[];
}

function createRecordingContext() {
  const calls: DrawCall[] = [];
  const props: Record<string, unknown> = { lineWidth: 0 };
  const ctx = new Proxy({} as CanvasRenderingContext2D, {
    get(_target, prop) {
      if (typeof prop !== 'string') return undefined;
      if (Object.hasOwn(props, prop) && typeof props[prop] !== 'function') return props[prop];
      return (...args: unknown[]) => {
        calls.push({ method: prop, args });
      };
    },
    set(_target, prop, value) {
      if (typeof prop === 'string') props[prop] = value;
      return true;
    },
  });
  return { ctx, calls };
}

class PixelCanvas {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray;

  constructor(width: number, height: number, fill: [number, number, number, number]) {
    this.width = width;
    this.height = height;
    this.pixels = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < this.pixels.length; i += 4) {
      this.pixels[i] = fill[0];
      this.pixels[i + 1] = fill[1];
      this.pixels[i + 2] = fill[2];
      this.pixels[i + 3] = fill[3];
    }
  }

  getContext() {
    const pixels = this.pixels;
    return {
      getImageData: () => ({ data: pixels }),
      putImageData: (image: { data: Uint8ClampedArray }) => {
        pixels.set(image.data);
      },
    };
  }
}

function grainLayer(enabled = true): TextLayer {
  return createTextLayer({
    id: 'layer-grain',
    effects: [
      createLayerEffect('filmGrain', {
        id: 'grain',
        enabled,
        intensity: 0.8,
        speed: 1,
        phase: 0,
      }),
    ],
  });
}

function asCanvas(canvas: PixelCanvas): HTMLCanvasElement {
  return canvas as unknown as HTMLCanvasElement;
}

function frame(data: number[], delay = 40): GifFrame {
  return {
    imageData: { data: Uint8ClampedArray.from(data) } as ImageData,
    delay,
  };
}

describe('shape rasterization', () => {
  it('paints every built-in shape', () => {
    for (const shape of SHAPE_OPTIONS) {
      const { ctx, calls } = createRecordingContext();
      ctx.lineWidth = 2;
      drawShapePath(ctx, shape.id, 120, 80, 2);
      expect(calls.some((call) => call.method === 'fill'), shape.id).toBe(true);
    }
  });

  it('draws a star on alternating outer and inner radii', () => {
    const { ctx, calls } = createRecordingContext();
    drawShapePath(ctx, 'star', 80, 80, 0);
    const points = calls.filter((call) => call.method === 'moveTo' || call.method === 'lineTo');
    expect(points).toHaveLength(10);
    points.forEach((point, index) => {
      const [x, y] = point.args as [number, number];
      const expected = index % 2 === 0 ? 40 : 80 / 4.5;
      expect(Math.hypot(x, y)).toBeCloseTo(expected, 5);
    });
    expect(calls.some((call) => call.method === 'stroke')).toBe(false);
  });

  it('places ellipses, rectangles, and heart curves in local coordinates', () => {
    const ellipse = createRecordingContext();
    drawShapePath(ellipse.ctx, 'ellipse', 100, 60, 0);
    expect(ellipse.calls.find((call) => call.method === 'ellipse')?.args.slice(0, 4)).toEqual([
      0, 0, 50, 30,
    ]);

    const rect = createRecordingContext();
    drawShapePath(rect.ctx, 'rect', 100, 60, 4);
    expect(rect.calls.find((call) => call.method === 'rect')?.args).toEqual([-50, -30, 100, 60]);
    expect(rect.calls.some((call) => call.method === 'stroke')).toBe(true);

    const heart = createRecordingContext();
    drawShapePath(heart.ctx, 'heart', 100, 80, 0);
    expect(heart.calls.filter((call) => call.method === 'bezierCurveTo')).toHaveLength(2);
  });
});

describe('film grain pixels', () => {
  it('perturbs opaque pixels deterministically and leaves transparent pixels alone', () => {
    const first = new PixelCanvas(8, 8, [180, 90, 40, 255]);
    const second = new PixelCanvas(8, 8, [180, 90, 40, 255]);
    for (const canvas of [first, second]) {
      canvas.pixels[0] = 1;
      canvas.pixels[1] = 2;
      canvas.pixels[2] = 3;
      canvas.pixels[3] = 0;
    }
    const before = first.pixels.slice();

    applyLayerCanvasEffects(asCanvas(first), grainLayer(), 0.2);
    applyLayerCanvasEffects(asCanvas(second), grainLayer(), 0.2);

    expect(Array.from(first.pixels)).toEqual(Array.from(second.pixels));
    expect(Array.from(first.pixels)).not.toEqual(Array.from(before));
    expect(first.pixels[0]).toBe(1);
    expect(first.pixels[1]).toBe(2);
    expect(first.pixels[2]).toBe(3);
    expect(first.pixels[3]).toBe(0);

    for (let i = 0; i < first.pixels.length; i++) {
      expect(first.pixels[i]).toBeGreaterThanOrEqual(0);
      expect(first.pixels[i]).toBeLessThanOrEqual(255);
    }

    const later = new PixelCanvas(8, 8, [180, 90, 40, 255]);
    later.pixels[0] = 1;
    later.pixels[1] = 2;
    later.pixels[2] = 3;
    later.pixels[3] = 0;
    applyLayerCanvasEffects(asCanvas(later), grainLayer(), 0.8);
    expect(Array.from(later.pixels)).not.toEqual(Array.from(second.pixels));
  });

  it('skips grain when the effect is disabled', () => {
    const canvas = new PixelCanvas(4, 4, [10, 20, 30, 255]);
    const before = canvas.pixels.slice();
    applyLayerCanvasEffects(asCanvas(canvas), grainLayer(false), 0.4);
    expect(Array.from(canvas.pixels)).toEqual(Array.from(before));
  });
});

describe('export frame selection', () => {
  it('keeps the in and out frames while stepping through the range', () => {
    expect(selectFrameIndexes(0, 1)).toEqual([]);
    expect(selectFrameIndexes(1, 3)).toEqual([0]);
    expect(selectFrameIndexes(10, 2)).toEqual([0, 2, 4, 6, 8, 9]);
    expect(normalizeExportRange(0.8, 0.2)).toEqual({ start: 0.8, end: 0.8 });
    expect(selectFrameIndexes(11, 1, 0.5, 1)[0]).toBe(5);
    expect(frameIndexToTimeline(0, 1)).toBe(0);
    expect(frameIndexToTimeline(5, 11)).toBeCloseTo(0.5);
  });

  it('sums skipped-frame delays and detects transparent pixels', () => {
    const frames = [frame([0, 0, 0, 255], 10), frame([0, 0, 0, 255], 20), frame([0, 0, 0, 255], 30)];
    expect(spanDelay(frames, [0, 2], 0)).toBe(30);
    expect(sourceHasTransparency(frames)).toBe(false);
    frames[1] = frame([0, 0, 0, 128], 20);
    expect(sourceHasTransparency(frames)).toBe(true);
  });

  it('rejects media that exceeds the decode budget', () => {
    expect(() => checkDimensions(MAX_DIMENSION, 16)).not.toThrow();
    expect(() => checkDimensions(MAX_DIMENSION + 1, 16)).toThrow(/4096/);
    expect(() => assertFrameBudget(32, 32, MAX_GIF_FRAMES, 'GIF')).not.toThrow();
    expect(() => assertFrameBudget(32, 32, MAX_GIF_FRAMES + 1, 'GIF')).toThrow(/1200/);
    expect(() => assertFrameBudget(2000, 2000, 80, 'WebP')).toThrow(/MB to decode/);
  });
});

describe('export encoding choices', () => {
  it('matches the export format to the source', () => {
    expect(preferredExportFormat(null)).toBe('png');
    const media = (type: LoadedMedia['type'], fileName: string): LoadedMedia => ({
      type,
      width: 2,
      height: 2,
      fileName,
    });
    expect(preferredExportFormat(media('gif', 'loop.gif'))).toBe('gif');
    expect(preferredExportFormat(media('video', 'clip.webm'))).toBe('webm');
    expect(preferredExportFormat(media('video', 'clip.mp4'))).toBe('mp4');
    expect(preferredExportFormat(media('image', 'still.jpeg'))).toBe('jpeg');

    const webp = media('webp', 'anim.webp');
    expect(preferredExportFormat(webp)).toBe('png');
    const spy = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue('data:image/webp;base64,abc');
    expect(preferredExportFormat(webp)).toBe('webp');
    spy.mockRestore();
  });

  it('sanitizes filenames and scales bitrate with the export size', () => {
    expect(sanitizeExportFilename('  hello world  ')).toBe('hello_world');
    expect(sanitizeExportFilename('a/b:c*d')).toBe('a_b_c_d');
    expect(sanitizeExportFilename('...')).toBe('CRT_export');
    expect(defaultExportFilename('My Title')).toBe('CRT_My_Title');
    expect(withExportExtension('clip.mov', 'webm')).toBe('clip.webm');
    expect(percentToScale(75)).toBeCloseTo(0.75);
    expect(percentToScale(1)).toBeCloseTo(0.1);
    expect(percentToScale(400)).toBe(1);
    expect(getVideoBitrate(true, 100)).toBe(1_500_000);
    expect(getVideoBitrate(false, 50)).toBe(2_500_000);
    expect(getVideoCrf(true, 'webm')).toBe(32);
    expect(getVideoCrf(false, 'mp4')).toBe(23);
  });
});
