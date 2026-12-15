import { describe, expect, it } from 'vitest';
import fragSource from '../shaders/crt.frag?raw';
import vertSource from '../shaders/crt.vert?raw';
import {
  createLayerEffect,
  createTextLayer,
  defaultCrtSettings,
  normalizeCrtSettings,
  normalizeLayerEffect,
  type CrtSettings,
  type GifFrame,
  type LoadedMedia,
} from '../types/crt';
import { frameSequenceTime, getPreviewTime, getTimelinePosition } from '../utils/animationMedia';
import {
  applyLayerEffects,
  effectEnvelopeGain,
  hash01,
  resolveEffectText,
} from '../utils/layerEffects';
import { getLayerDistortionOptions, hasLayerDistortion } from '../utils/layerShaderEffects';
import {
  positionUpdate,
  resolveLayerAtTime,
  upsertKeyframe,
} from '../utils/keyframes';
import { mutateLook, randomizeLook } from '../utils/mutateLook';
import { BUILTIN_PRESETS } from '../utils/presets';
import { encodeShareLook, applyShareHash, buildProject, parseProject } from '../utils/projectIO';
import { listSceneKits, resolveSceneKit } from '../utils/sceneKits';

const SLIDER_BOUNDS: Record<keyof Omit<CrtSettings, 'tint' | 'flicker' | 'showBezel'>, [number, number]> = {
  curvature: [0, 1],
  scanlineIntensity: [0, 1],
  scanlineCount: [50, 800],
  aberration: [0, 0.02],
  vignette: [0, 1],
  noise: [0, 0.3],
  bloom: [0, 1],
  tintStrength: [0, 1],
  brightness: [0.5, 2],
  contrast: [0.5, 2],
  flickerIntensity: [0, 0.2],
  rgbMask: [0, 1],
  interlace: [0, 1],
  rollBar: [0, 1],
  phosphorDecay: [0, 1],
};

function expectSettingsInRange(settings: CrtSettings) {
  expect(settings.tint).toMatch(/^#[0-9a-f]{6}$/i);
  expect(typeof settings.flicker).toBe('boolean');
  expect(typeof settings.showBezel).toBe('boolean');
  for (const [key, [min, max]] of Object.entries(SLIDER_BOUNDS) as Array<
    [keyof typeof SLIDER_BOUNDS, [number, number]]
  >) {
    expect(settings[key]).toBeGreaterThanOrEqual(min);
    expect(settings[key]).toBeLessThanOrEqual(max);
  }
}

describe('CRT settings', () => {
  it('fills missing knobs from the studio default', () => {
    expect(normalizeCrtSettings(null)).toEqual(defaultCrtSettings);
    expect(normalizeCrtSettings({ curvature: 0.8, tint: '#112233' })).toMatchObject({
      curvature: 0.8,
      tint: '#112233',
      scanlineCount: defaultCrtSettings.scanlineCount,
      showBezel: false,
    });
  });

  it('keeps built-in looks inside the effect-slider ranges', () => {
    expect(new Set(BUILTIN_PRESETS.map((preset) => preset.id)).size).toBe(BUILTIN_PRESETS.length);
    for (const preset of BUILTIN_PRESETS) {
      expectSettingsInRange(preset.settings);
    }
  });

  it('mutates a look without leaving the knob limits', () => {
    const original = Math.random;
    let index = 0;
    const sequence = [0, 0.15, 0.5, 0.85, 1];
    Math.random = () => sequence[index++ % sequence.length];
    try {
      for (const strength of [-1, 0.35, 2]) {
        expectSettingsInRange(mutateLook(defaultCrtSettings, strength));
      }
      expectSettingsInRange(randomizeLook(BUILTIN_PRESETS[1].settings));
      expect(Number.isInteger(mutateLook(defaultCrtSettings).scanlineCount)).toBe(true);
    } finally {
      Math.random = original;
    }
  });
});

describe('CRT shader contract', () => {
  it('declares the uniforms the renderer writes', () => {
    const floatUniforms = [
      'u_time',
      'u_curvature',
      'u_scanlineIntensity',
      'u_scanlineCount',
      'u_aberration',
      'u_vignette',
      'u_noise',
      'u_bloom',
      'u_tintStrength',
      'u_brightness',
      'u_contrast',
      'u_flicker',
      'u_flickerIntensity',
      'u_preserveAlpha',
      'u_rgbMask',
      'u_interlace',
      'u_rollBar',
      'u_phosphorDecay',
    ];
    for (const name of floatUniforms) {
      expect(fragSource).toContain(`uniform float ${name}`);
    }
    expect(fragSource).toContain('uniform vec3 u_tint');
    expect(fragSource).toContain('uniform vec2 u_resolution');
    for (const name of ['u_layerWave', 'u_layerRipple', 'u_layerBulge', 'u_layerShimmer']) {
      expect(fragSource).toContain(`uniform vec3 ${name}`);
    }
    expect(fragSource).toContain('vec2 curveUV');
    expect(vertSource).toContain('attribute vec2 a_position');
    expect(vertSource).toContain('attribute vec2 a_texCoord');
  });
});

describe('keyframes and layer motion', () => {
  it('interpolates position and opacity between keyframes', () => {
    const layer = createTextLayer({
      x: 0.1,
      y: 0.2,
      opacity: 1,
      keyframes: [
        { id: 'start', t: 0, x: 0, y: 0, opacity: 0 },
        { id: 'end', t: 1, x: 1, y: 1, opacity: 1 },
      ],
    });

    const mid = resolveLayerAtTime(layer, 0.5);
    expect(mid.x).toBeCloseTo(0.5);
    expect(mid.y).toBeCloseTo(0.5);
    expect(mid.opacity).toBeCloseTo(0.5);
    expect(resolveLayerAtTime(layer, -2).x).toBe(0);
    expect(resolveLayerAtTime(layer, 4).opacity).toBe(1);
  });

  it('replaces a keyframe that lands on the same time', () => {
    const first = upsertKeyframe([], { id: 'a', t: 0.5, x: 0.2 });
    const replaced = upsertKeyframe(first, { t: 0.5004, x: 0.8 });
    expect(replaced).toHaveLength(1);
    expect(replaced[0]?.id).toBe('a');
    expect(replaced[0]?.x).toBe(0.8);
  });

  it('bobs a layer and inverts that offset when the user drags it', () => {
    const layer = createTextLayer({
      x: 0.5,
      y: 0.5,
      effects: [createLayerEffect('bob', { intensity: 1, speed: 1, phase: 0.25 })],
    });

    const rendered = applyLayerEffects(layer, 0);
    expect(rendered.y).toBeCloseTo(0.545);

    const patch = positionUpdate(layer, { y: 0.5 }, 0);
    expect(patch.y).toBeCloseTo(0.455);
  });

  it('gates effect strength with the envelope', () => {
    const effect = normalizeLayerEffect({
      kind: 'pulse',
      envelopeStart: 0.2,
      envelopeEnd: 0.8,
      fadeIn: 0.5,
      fadeOut: 0.5,
      intensity: 5,
      speed: 0,
    });
    expect(effect.intensity).toBe(1);
    expect(effect.speed).toBe(0.05);
    expect(effectEnvelopeGain(effect, 0)).toBe(0);
    expect(effectEnvelopeGain(effect, 1)).toBe(0);
    expect(effectEnvelopeGain(effect, 0.2)).toBe(0);
    expect(effectEnvelopeGain(effect, 0.5)).toBeCloseTo(1);
  });

  it('reveals typewriter text across the timeline', () => {
    const layer = createTextLayer({
      text: 'ABCD',
      effects: [createLayerEffect('typewriter', { intensity: 1, speed: 1, phase: 0 })],
    });
    expect(resolveEffectText(layer, 0)).toBe('');
    expect(resolveEffectText(layer, 0.5)).toBe('AB');
    expect(resolveEffectText(layer, 1)).toBe('ABCD');
  });

  it('hashes deterministically into 0–1', () => {
    expect(hash01('crtify')).toBe(hash01('crtify'));
    expect(hash01('crtify')).toBeGreaterThanOrEqual(0);
    expect(hash01('crtify')).toBeLessThan(1);
    expect(hash01('crtify')).not.toBe(hash01('crt'));
  });

  it('averages stacked shader distortions by intensity', () => {
    const quiet = createTextLayer({
      effects: [
        createLayerEffect('wave', {
          intensity: 1,
          speed: 1,
          phase: 0,
          envelopeStart: 0.2,
          envelopeEnd: 0.4,
        }),
      ],
    });
    expect(hasLayerDistortion(quiet, 0.9)).toBe(false);

    const stacked = createTextLayer({
      effects: [
        createLayerEffect('wave', { intensity: 1, speed: 1, phase: 0 }),
        createLayerEffect('wave', { intensity: 1, speed: 3, phase: 1 }),
      ],
    });
    const wave = getLayerDistortionOptions(stacked, 0.5).wave;
    expect(wave?.amount).toBe(1);
    expect(wave?.speed).toBeCloseTo(2);
    expect(wave?.phase).toBeCloseTo(0.5);
  });
});

describe('preview clock and saved looks', () => {
  it('maps frame sequences onto the shader clock and the 0–1 playhead', () => {
    const frames = [{ delay: 100 }, { delay: 100 }, { delay: 100 }, { delay: 100 }, { delay: 100 }];
    const media = {
      type: 'gif',
      width: 8,
      height: 8,
      gifFrames: frames as GifFrame[],
    } satisfies LoadedMedia;

    expect(getPreviewTime(null, 4)).toBe(0);
    expect(frameSequenceTime(3)).toBeCloseTo(0.3);
    expect(getPreviewTime(media, 3)).toBeCloseTo(0.3);
    expect(getTimelinePosition(media, 2)).toBeCloseTo(0.5);
    expect(getTimelinePosition({ type: 'image', width: 8, height: 8 }, 2)).toBe(0);
  });

  it('round-trips a project and a shareable look hash', () => {
    const layer = createTextLayer({ text: 'PLAY ME', x: 0.5, y: 0.4 });
    const project = buildProject(
      { ...defaultCrtSettings, curvature: 0.62 },
      [layer],
      true,
      null,
      undefined,
      'Demo',
    );
    const parsed = parseProject(JSON.parse(JSON.stringify(project)));
    expect(parsed.name).toBe('Demo');
    expect(parsed.crtAffectText).toBe(true);
    expect(parsed.settings.curvature).toBeCloseTo(0.62);
    expect(parsed.textLayers[0]?.text).toBe('PLAY ME');
    expect(() => parseProject({ version: 2 })).toThrow(/Unsupported project version/);

    const encoded = encodeShareLook({
      settings: parsed.settings,
      crtAffectText: true,
      textLayers: parsed.textLayers,
    });
    const shared = applyShareHash(`#${encoded}`);
    expect(shared?.crtAffectText).toBe(true);
    expect(shared?.settings.curvature).toBeCloseTo(0.62);
    expect(shared?.textLayers?.[0]?.text).toBe('PLAY ME');
    expect(applyShareHash('#nope')).toBeNull();
  });

  it('resolves the VHS title scene kit onto the VHS look', () => {
    const kit = listSceneKits().find((item) => item.id === 'vhs-title-card');
    expect(kit).toBeDefined();
    const resolved = resolveSceneKit(kit!);
    expect(resolved.settings?.tint).toBe('#ffb070');
    expect(resolved.settings?.flicker).toBe(true);
    expect(resolved.crtAffectText).toBe(true);
    expect(resolved.layers.map((layer) => layer.text)).toEqual(['PLAY ME', 'TRACK 01']);
    expect(resolved.layers[0]?.effects.map((effect) => effect.kind)).toEqual([
      'trackingTear',
      'rgbSplit',
      'static',
    ]);
  });
});
