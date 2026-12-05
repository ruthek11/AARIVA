import test from 'node:test';
import assert from 'node:assert/strict';
import { rgbToHsv, analyzeYellowTactilePixels } from './tactileAnalyzer';

function makeFrame(
  width: number,
  height: number,
  stripStartXRatio?: number,
  stripEndXRatio?: number,
  stripTopYRatio = 0.45
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const inYellow =
        stripStartXRatio !== undefined &&
        stripEndXRatio !== undefined &&
        y >= height * stripTopYRatio &&
        x >= width * stripStartXRatio &&
        x <= width * stripEndXRatio;
      if (inYellow) {
        data[idx] = 245;
        data[idx + 1] = 200;
        data[idx + 2] = 15;
        data[idx + 3] = 255;
      } else {
        data[idx] = 95;
        data[idx + 1] = 100;
        data[idx + 2] = 105;
        data[idx + 3] = 255;
      }
    }
  }
  return data;
}

test('rgbToHsv accurately converts tactile yellow and neutral gray', () => {
  const [hY, sY, vY] = rgbToHsv(255, 215, 0);
  assert.ok(hY >= 49 && hY <= 52, `Expected hue ~50.6, got ${hY}`);
  assert.equal(sY, 1);
  assert.equal(vY, 1);

  const [hG, sG] = rgbToHsv(120, 120, 120);
  assert.equal(hG, 0);
  assert.equal(sG, 0);
});

test('detects centered yellow tactile strip as On yellow path', () => {
  const frame = makeFrame(160, 120, 0.38, 0.62);
  const result = analyzeYellowTactilePixels(frame, 160, 120);
  assert.equal(result.guidance, 'On yellow path');
  assert.ok(result.coverageRatio > 0.2);
  assert.ok(result.centroidX !== null && result.centroidX > 0.45 && result.centroidX < 0.55);
});

test('detects yellow strip shifted left in camera frame as Drifting right', () => {
  const frame = makeFrame(160, 120, 0.05, 0.25);
  const result = analyzeYellowTactilePixels(frame, 160, 120);
  assert.equal(result.guidance, 'Drifting right');
  assert.ok(result.centroidX !== null && result.centroidX < 0.3);
});

test('detects yellow strip shifted right in camera frame as Drifting left', () => {
  const frame = makeFrame(160, 120, 0.75, 0.95);
  const result = analyzeYellowTactilePixels(frame, 160, 120);
  assert.equal(result.guidance, 'Drifting left');
  assert.ok(result.centroidX !== null && result.centroidX > 0.7);
});

test('ignores yellow pixels in the upper half sky/sign region', () => {
  const frame = makeFrame(160, 120);
  for (let y = 0; y < 50; y++) {
    for (let x = 20; x < 140; x++) {
      const idx = (y * 160 + x) * 4;
      frame[idx] = 250;
      frame[idx + 1] = 210;
      frame[idx + 2] = 0;
    }
  }
  const result = analyzeYellowTactilePixels(frame, 160, 120);
  assert.equal(result.guidance, 'No tactile path');
  assert.equal(result.yellowPixelCount, 0);
});

test('handles empty or malformed buffers safely without throwing', () => {
  const result = analyzeYellowTactilePixels(new Uint8ClampedArray(0), 0, 0);
  assert.equal(result.guidance, 'No tactile path');
  assert.equal(result.centroidX, null);
});
