import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');

function read(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

test('D-01: mobile @media uses fixed floating pill tab bar with safe-area-inset-bottom and stage clearance', () => {
  const css = read('mvp_web/style.css');
  const coarseIdx = css.indexOf('@media (max-width: 1024px) and (pointer: coarse)');
  assert.notEqual(coarseIdx, -1, 'coarse media query missing');
  const coarseBlock = css.slice(coarseIdx, css.indexOf('@media (prefers-reduced-motion: reduce)', coarseIdx));

  assert.match(coarseBlock, /\.stage\s*\{[^}]*padding:\s*0\s+0\s+calc\(78px\s*\+\s*env\(safe-area-inset-bottom\)\)/s);
  assert.match(coarseBlock, /\.device-left\s+\.tab-bar\s*\{[^}]*position:\s*fixed/s);
  assert.match(coarseBlock, /\.device-left\s+\.tab-bar\s*\{[^}]*env\(safe-area-inset-bottom\)/s);
  assert.doesNotMatch(coarseBlock, /\.device-left\s+\.tab-bar\s*\{[^}]*position:\s*sticky/s);
});

test('D-02: .formulary-modal is centered in viewport and .formulary-sheet has 16px border-radius', () => {
  const css = read('mvp_web/style.css');
  assert.match(css, /\.formulary-modal\s*\{[^}]*align-items:\s*center[^}]*justify-content:\s*center/s);
  assert.match(css, /\.formulary-sheet\s*\{[^}]*border-radius:\s*16px;/s);
});

test('D-03: formulary_ui.js <= 300 lines, no innerHTML, crop canvas & computeDiscCropRect bounds', () => {
  const src = read('mvp_web/formulary_ui.js');
  const lineCount = src.split(/\r?\n/).length;
  assert.ok(lineCount <= 300, `Expected <= 300 lines, got ${lineCount}`);
  assert.equal(src.includes('innerHTML'), false, 'innerHTML is forbidden');
  assert.ok(src.includes('formulary-crop-canvas'), 'missing formulary-crop-canvas');

  const ui = require(path.join(ROOT, 'mvp_web/formulary_ui.js'));
  assert.equal(ui.computeDiscCropRect(null, 400, 400, 0, 0, 10), null);
  assert.equal(ui.computeDiscCropRect({ cx: 100, cy: 100 }, 0, 400, 0, 0, 10), null);

  const rect = ui.computeDiscCropRect({ cx: 210, cy: 220 }, 400, 400, 10, 20, 10);
  assert.ok(rect);
  assert.equal(rect.rDisk, 30);
  // cx - ox = 200, cy - oy = 200, half = round(30 * 1.45) = 44 => [156..244] => sw=88, sh=88
  assert.equal(rect.sx, 156);
  assert.equal(rect.sy, 156);
  assert.equal(rect.sw, 88);
  assert.equal(rect.sh, 88);

  const clamped = ui.computeDiscCropRect({ cx: 5, cy: 5 }, 100, 100, 0, 0, 10);
  assert.equal(clamped.sx, 0);
  assert.equal(clamped.sy, 0);
  assert.ok(clamped.sw >= 1 && clamped.sh >= 1);
});

test('D-04: inference loading modal DOM, bench suppression, finally cleanup, and edge stages', () => {
  const html = read('mvp_web/index.html');
  assert.ok(html.includes('id="inference-loading-modal"'));
  assert.ok(html.includes('id="inference-loading-stage"'));

  const app = read('mvp_web/app.js');
  assert.match(app, /function\s+isBenchMode\s*\(\)\s*\{[^}]*parseBenchCount/s);
  assert.match(app, /function\s+showInferenceLoading[\s\S]*?if\s*\(isBenchMode\(\)\)\s*return;/);
  assert.match(app, /finally\s*\{\s*hideInferenceLoading\(\);\s*\}/s);

  const edge = read('mvp_web/inference/edge_detector.js');
  assert.ok(edge.includes("o.onStage('Cargando modelo IA...')"));
  assert.ok(edge.includes("o.onStage('Detectando discos y halos...')"));
  assert.ok(edge.includes("o.onStage('Leyendo códigos de antibióticos...')"));
});
