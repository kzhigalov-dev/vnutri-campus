import test from 'node:test';
import assert from 'node:assert/strict';
import {encodeQrMatrix, renderQrSvg} from '../public/js/qr-svg.js';

test('encodeQrMatrix produces valid finder patterns and scales versions with payload size', () => {
  const shortQr = encodeQrMatrix('https://kzhigalov-dev.github.io/vnutri-campus/?start=start-1');
  assert.ok(shortQr.version >= 2 && shortQr.version <= 5);
  assert.equal(shortQr.size, 17 + shortQr.version * 4);
  // Top-left 7x7 finder outer border must be dark, inner ring light, 3x3 core dark
  for (let i = 0; i < 7; i++) {
    assert.equal(shortQr.modules[0][i], 1);
    assert.equal(shortQr.modules[6][i], 1);
    assert.equal(shortQr.modules[i][0], 1);
    assert.equal(shortQr.modules[i][6], 1);
  }
  assert.equal(shortQr.modules[1][1], 0);
  assert.equal(shortQr.modules[3][3], 1);

  const longUrl = 'https://kzhigalov-dev.github.io/vnutri-campus/index.html?from=start-1&to=f4-s27&access=step-free&ref=diploma-vnutri-campus-2026';
  const longQr = encodeQrMatrix(longUrl);
  assert.ok(longQr.version >= 6 && longQr.version <= 10);
});

test('renderQrSvg outputs crisp valid SVG markup with quiet zone', () => {
  const svg = renderQrSvg('https://sutd.ru/', {size: 200, margin: 2});
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="200" height="200"/);
  assert.match(svg, /<rect width="\d+" height="\d+" fill="#ffffff"\/>/);
  assert.match(svg, /<path d="M\d+,\d+h1v1h-1z/);
  assert.match(svg, /<\/svg>$/);
});
