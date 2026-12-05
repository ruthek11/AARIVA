export type TactileGuidance =
  | 'On yellow path'
  | 'Drifting left'
  | 'Drifting right'
  | 'No tactile path';

export interface TactileAnalysisResult {
  guidance: TactileGuidance;
  coverageRatio: number;
  coveragePercent: number;
  centroidX: number | null;
  yellowPixelCount: number;
  totalSampled: number;
  leftBandRatio: number;
  centerBandRatio: number;
  rightBandRatio: number;
}

export interface TactileThresholds {
  minHue: number;
  maxHue: number;
  minSaturation: number;
  minValue: number;
  minCoverageRatio: number;
  leftBoundary: number;
  rightBoundary: number;
  sampleStep: number;
  roiStartYRatio: number;
}

export const DEFAULT_TACTILE_THRESHOLDS: TactileThresholds = {
  minHue: 36,
  maxHue: 66,
  minSaturation: 0.38,
  minValue: 0.36,
  minCoverageRatio: 0.045,
  leftBoundary: 0.38,
  rightBoundary: 0.62,
  sampleStep: 3,
  roiStartYRatio: 0.5,
};

/**
 * Pure RGB (0..255) to HSV conversion matching Android Color.colorToHSV:
 * hue in [0, 360), saturation in [0, 1], value in [0, 1].
 */
export function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;

  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;

  let hue = 0;
  if (delta > 0) {
    if (max === rn) {
      hue = 60 * (((gn - bn) / delta) % 6);
    } else if (max === gn) {
      hue = 60 * ((bn - rn) / delta + 2);
    } else {
      hue = 60 * ((rn - gn) / delta + 4);
    }
    if (hue < 0) hue += 360;
  }

  const sat = max === 0 ? 0 : delta / max;
  return [hue, sat, max];
}

/**
 * Mirrors the refactored Kotlin TactilePathAnalyzer.kt algorithm on raw RGBA pixel data.
 *
 * Perspective convention:
 * - If yellow paving tiles appear on the LEFT of the camera frame (centroidX < leftBoundary),
 *   the user has stepped right of the strip -> "Drifting right".
 * - If yellow paving tiles appear on the RIGHT of the camera frame (centroidX > rightBoundary),
 *   the user has stepped left of the strip -> "Drifting left".
 */
export function analyzeYellowTactilePixels(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  thresholds: TactileThresholds = DEFAULT_TACTILE_THRESHOLDS
): TactileAnalysisResult {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return {
      guidance: 'No tactile path',
      coverageRatio: 0,
      coveragePercent: 0,
      centroidX: null,
      yellowPixelCount: 0,
      totalSampled: 0,
      leftBandRatio: 0,
      centerBandRatio: 0,
      rightBandRatio: 0,
    };
  }

  const startY = Math.max(0, Math.min(height - 1, Math.floor(height * thresholds.roiStartYRatio)));
  const step = Math.max(1, Math.floor(thresholds.sampleStep));

  let yellowPixelCount = 0;
  let yellowXSum = 0;
  let totalSampled = 0;
  let leftYellow = 0;
  let centerYellow = 0;
  let rightYellow = 0;
  let leftTotal = 0;
  let centerTotal = 0;
  let rightTotal = 0;

  const leftPx = width * thresholds.leftBoundary;
  const rightPx = width * thresholds.rightBoundary;

  for (let y = startY; y < height; y += step) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x += step) {
      totalSampled++;
      if (x < leftPx) leftTotal++;
      else if (x > rightPx) rightTotal++;
      else centerTotal++;

      const idx = rowOffset + x * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];

      // Fast pre-reject before HSV math: yellow tiles always have strong red & green above blue.
      if (r < 90 || g < 75 || b > r * 0.72) continue;

      const [hue, sat, val] = rgbToHsv(r, g, b);
      if (
        hue >= thresholds.minHue &&
        hue <= thresholds.maxHue &&
        sat >= thresholds.minSaturation &&
        val >= thresholds.minValue
      ) {
        yellowPixelCount++;
        yellowXSum += x;
        if (x < leftPx) leftYellow++;
        else if (x > rightPx) rightYellow++;
        else centerYellow++;
      }
    }
  }

  if (totalSampled === 0) {
    return {
      guidance: 'No tactile path',
      coverageRatio: 0,
      coveragePercent: 0,
      centroidX: null,
      yellowPixelCount: 0,
      totalSampled: 0,
      leftBandRatio: 0,
      centerBandRatio: 0,
      rightBandRatio: 0,
    };
  }

  const coverageRatio = yellowPixelCount / totalSampled;
  const coveragePercent = Math.round(coverageRatio * 1000) / 10;
  const leftBandRatio = leftTotal > 0 ? leftYellow / leftTotal : 0;
  const centerBandRatio = centerTotal > 0 ? centerYellow / centerTotal : 0;
  const rightBandRatio = rightTotal > 0 ? rightYellow / rightTotal : 0;

  if (coverageRatio < thresholds.minCoverageRatio || yellowPixelCount === 0) {
    return {
      guidance: 'No tactile path',
      coverageRatio,
      coveragePercent,
      centroidX: null,
      yellowPixelCount,
      totalSampled,
      leftBandRatio,
      centerBandRatio,
      rightBandRatio,
    };
  }

  const centroidX = yellowXSum / yellowPixelCount / width;
  let guidance: TactileGuidance = 'On yellow path';
  if (centroidX < thresholds.leftBoundary) {
    guidance = 'Drifting right';
  } else if (centroidX > thresholds.rightBoundary) {
    guidance = 'Drifting left';
  }

  return {
    guidance,
    coverageRatio,
    coveragePercent,
    centroidX,
    yellowPixelCount,
    totalSampled,
    leftBandRatio,
    centerBandRatio,
    rightBandRatio,
  };
}
