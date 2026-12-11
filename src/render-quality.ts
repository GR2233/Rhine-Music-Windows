/** Rendering controls are independent of lighting, materials and animation. */
export type RenderQuality = {
  scale: number;
  pixelRatio: number;
  antialias: "off" | "smaa";
  shadows: number;
  aoSamples: number;
  aoResolution: number;
  depthOfField: number;
  transmission: number;
  anisotropy: number;
  /** 单帧要渲染的像素上限；屏幕越大、渲染比例越高，超了就自动按比例收回。 */
  maxPixels: number;
};

export const qualityPresets = {
  // 极低：每一项都取最低值
  minimal: {
    scale: 50,
    pixelRatio: 1,
    antialias: "off",
    shadows: 0,
    aoSamples: 0,
    aoResolution: 0.5,
    depthOfField: 0,
    transmission: 0.25,
    anisotropy: 1,
    maxPixels: 1_200_000,
  },
  low: {
    scale: 70,
    pixelRatio: 1,
    antialias: "off",
    shadows: 1024,
    aoSamples: 0,
    aoResolution: 0.5,
    depthOfField: 0,
    transmission: 0.5,
    anisotropy: 2,
    maxPixels: 2_000_000,
  },
  medium: {
    scale: 90,
    pixelRatio: 1,
    antialias: "smaa",
    shadows: 1024,
    aoSamples: 16,
    aoResolution: 0.5,
    depthOfField: 60,
    transmission: 0.75,
    anisotropy: 4,
    maxPixels: 4_000_000,
  },
  high: {
    scale: 110,
    pixelRatio: 1.5,
    antialias: "smaa",
    shadows: 2048,
    aoSamples: 32,
    aoResolution: 0.75,
    depthOfField: 100,
    transmission: 1,
    anisotropy: 8,
    maxPixels: 5_600_000,
  },
  // 极高：每一项都取最高值
  max: {
    scale: 200,
    pixelRatio: 3,
    antialias: "smaa",
    shadows: 4096,
    aoSamples: 64,
    aoResolution: 1,
    depthOfField: 150,
    transmission: 1,
    anisotropy: 16,
    maxPixels: 8_300_000,
  },
} as const satisfies Record<string, RenderQuality>;
export type QualityPreset = keyof typeof qualityPresets;

export const presetLabels: Record<QualityPreset, string> = {
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  max: "极高",
};

/** 旧版本的四档名字映射到新的五档。 */
const LEGACY_PRESETS: Record<string, QualityPreset> = {
  performance: "medium",
  original: "high",
  ultra: "max",
};

export function resolvePreset(name: unknown): QualityPreset {
  if (typeof name === "string" && Object.hasOwn(qualityPresets, name))
    return name as QualityPreset;
  if (typeof name === "string" && Object.hasOwn(LEGACY_PRESETS, name))
    return LEGACY_PRESETS[name];
  return "high";
}

const member = <T>(value: unknown, choices: readonly T[], fallback: T): T =>
  choices.includes(value as T) ? (value as T) : fallback;
const range = (
  value: unknown,
  min: number,
  max: number,
  step: number,
  fallback: number,
) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value / step) * step))
    : fallback;

export function normalizeQuality(
  value: unknown,
  legacyHigh = true,
): RenderQuality {
  const base = qualityPresets.high;
  const v =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  // Older low quality retained full resolution, shadows and transmission.
  const fallback = legacyHigh
    ? base
    : { ...base, pixelRatio: 1, aoSamples: 0, depthOfField: 0 };
  return {
    scale: range(v.scale, 50, 200, 5, fallback.scale),
    pixelRatio: member(v.pixelRatio, [1, 1.5, 2, 3], fallback.pixelRatio),
    antialias: member(
      v.antialias,
      ["off", "smaa"] as const,
      fallback.antialias,
    ),
    shadows: member(v.shadows, [0, 1024, 2048, 4096], fallback.shadows),
    aoSamples: member(v.aoSamples, [0, 16, 32, 64], fallback.aoSamples),
    aoResolution: member(v.aoResolution, [0.5, 0.75, 1], fallback.aoResolution),
    depthOfField: range(v.depthOfField, 0, 150, 5, fallback.depthOfField),
    transmission: member(
      v.transmission,
      [0.25, 0.5, 0.75, 1],
      fallback.transmission,
    ),
    anisotropy: member(v.anisotropy, [1, 2, 4, 8, 16], fallback.anisotropy),
    maxPixels: range(v.maxPixels, 500_000, 12_000_000, 100_000, fallback.maxPixels),
  };
}

export function matchingPreset(
  quality: RenderQuality,
): QualityPreset | "custom" {
  return (
    (Object.keys(qualityPresets) as QualityPreset[]).find((key) =>
      Object.entries(qualityPresets[key]).every(
        ([field, value]) => quality[field as keyof RenderQuality] === value,
      ),
    ) ?? "custom"
  );
}

export function renderDimensions(
  quality: RenderQuality,
  width: number,
  height: number,
  stageScale: number,
  deviceRatio: number,
  maxTextureSize: number,
) {
  const requested =
    (Math.min(deviceRatio, quality.pixelRatio) * stageScale * quality.scale) /
    100;
  // Bound all full-resolution postprocessing targets to 8.3 MP and device limits.
  const ratio = Math.min(
    requested,
    Math.sqrt(8_294_400 / Math.max(1, width * height)),
    maxTextureSize / Math.max(1, width, height),
  );
  return {
    ratio,
    width: Math.max(1, Math.floor(width * ratio)),
    height: Math.max(1, Math.floor(height * ratio)),
    limited: ratio < requested - 0.0001,
  };
}
