import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(path.resolve(import.meta.dirname, '../004-disk-crop-ocr-accuracy/package.json'));
const sharp = require('sharp');
const { createWorker, PSM } = require('tesseract.js');

const ROOT = path.resolve(import.meta.dirname, '../../..');
const VALID_DIR = path.join(ROOT, 'data/Antibiogram_demo/Valid');

function loadBreakpointsDict() {
  const code = fs.readFileSync(path.join(ROOT, 'mvp_web/breakpoints_data.js'), 'utf8');
  const ctx = { window: {} };
  vm.runInNewContext(code, ctx);
  const bp = ctx.window.ADLMS_BREAKPOINTS;
  const aliases = bp.aliases || {};
  const drugs = bp.drugs || {};
  const validCanonical = new Set(Object.keys(drugs));
  const codeToCanonical = new Map();
  for (const c of validCanonical) codeToCanonical.set(c.toUpperCase(), c.toUpperCase());
  for (const [k, v] of Object.entries(aliases)) {
    if (validCanonical.has(v)) codeToCanonical.set(k.toUpperCase(), v.toUpperCase());
  }
  return { codeToCanonical };
}

function confusionVariants(tok) {
  const swaps = { '0': 'O', 'O': '0', '1': 'I', 'I': '1', 'L': 'I', '5': 'S', 'S': '5', '8': 'B', 'B': '8', 'Q': 'O', 'D': 'O' };
  const out = new Set([tok]);
  for (let i = 0; i < tok.length; i++) {
    const rep = swaps[tok[i]];
    if (rep) out.add(tok.slice(0, i) + rep + tok.slice(i + 1));
  }
  return Array.from(out);
}

function matchStrict(rawText, conf, dict) {
  const clean = String(rawText || '').toUpperCase().replace(/[^A-Z0-9\s]/g, ' ');
  const parts = clean.split(/\s+/).filter(Boolean);
  let best = null;
  for (const part of parts) {
    const alphaOnly = part.replace(/\d+$/, '');
    if (!alphaOnly) continue;
    const candidates = new Set([part, alphaOnly, ...confusionVariants(part), ...confusionVariants(alphaOnly)]);
    for (const cand of candidates) {
      if (!cand || !dict.codeToCanonical.has(cand)) continue;
      if (cand.length === 1 && (conf < 0.65 || parts.length > 2)) continue;
      const canonical = dict.codeToCanonical.get(cand);
      const lenBonus = cand.length >= 3 ? 0.30 : (cand.length === 2 ? 0.18 : 0.0);
      const exactBase = (cand === part || cand === alphaOnly) ? 0.70 : 0.58;
      const score = exactBase + lenBonus;
      if (!best || score > best.score) best = { canonical, matched: cand, score };
    }
  }
  return best;
}

function getDiskBounds(shape) {
  const pts = shape.points || [];
  if (shape.shape_type === 'circle' && pts.length >= 2) {
    const [cx, cy] = pts[0];
    const [px, py] = pts[1];
    return { cx, cy, r: Math.hypot(px - cx, py - cy) };
  }
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const r = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2;
  return { cx, cy, r };
}

async function prepareDisks(dict) {
  const plates = ['IMG_20230313_102749.json', 'IMG_20230313_102655.json'];
  const items = [];
  for (const jsonName of plates) {
    const data = JSON.parse(fs.readFileSync(path.join(VALID_DIR, jsonName), 'utf8'));
    const imgPath = path.join(VALID_DIR, jsonName.replace('.json', '.jpg'));
    const meta = await sharp(imgPath).metadata();
    const disks = data.shapes.filter((s) => !['inhibition_zone', 'inner_colony', 'unk'].includes(s.label));
    for (const s of disks) {
      const gtRaw = s.label.split('_')[0].toUpperCase();
      const gtCanonical = dict.codeToCanonical.get(gtRaw) || gtRaw;
      const { cx, cy, r } = getDiskBounds(s);
      const pad = Math.round(r * 0.85);
      const left = Math.max(0, Math.round(cx - pad));
      const top = Math.max(0, Math.round(cy - pad));
      const width = Math.min(meta.width - left, pad * 2);
      const height = Math.min(meta.height - top, pad * 2);
      const baseCrop = await sharp(imgPath)
        .extract({ left, top, width, height })
        .resize(192, 192, { kernel: 'cubic' })
        .grayscale()
        .blur(0.6)
        .normalize()
        .extend({ top: 24, bottom: 24, left: 24, right: 24, background: { r: 245, g: 245, b: 245 } })
        .withMetadata({ density: 300 })
        .png()
        .toBuffer();
      items.push({ gtCanonical, baseCrop });
    }
  }
  return items;
}

async function evalVariant(name, items, worker, dict, angles, earlyExit) {
  let hits = 0;
  let falsePos = 0;
  let totalCalls = 0;
  const t0 = performance.now();

  for (const item of items) {
    let best = null;
    for (const ang of angles) {
      totalCalls++;
      const rotBuf = ang === 0
        ? item.baseCrop
        : await sharp(item.baseCrop).rotate(ang, { background: { r: 245, g: 245, b: 245 } }).withMetadata({ density: 300 }).png().toBuffer();
      const { data: ocr } = await worker.recognize(rotBuf);
      const conf = (ocr.confidence || 0) / 100;
      const match = matchStrict(ocr.text, conf, dict);
      if (match) {
        const combined = match.score * 0.8 + conf * 0.2;
        if (!best || combined > best.combined) best = { ...match, combined };
        if (earlyExit && match.score >= 0.88 && conf >= 0.45) break;
      }
    }
    const pred = best ? best.canonical : 'UNK';
    if (pred === item.gtCanonical) hits++;
    else if (pred !== 'UNK') falsePos++;
  }

  const totalMs = Math.round(performance.now() - t0);
  console.log(`${name.padEnd(28)} | Hits: ${hits}/${items.length} (${((hits / items.length) * 100).toFixed(1)}%) | FP: ${falsePos} | OCR calls: ${totalCalls} | ${totalMs} ms total (${Math.round(totalMs / items.length)} ms/disk)`);
}

async function run() {
  const dict = loadBreakpointsDict();
  const items = await prepareDisks(dict);
  const worker = await createWorker('eng');
  await worker.setParameters({
    tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
    tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
  });

  await evalVariant('A: 12-angle full sweep', items, worker, dict, [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330], false);
  await evalVariant('B: 4-angle cardinal+early', items, worker, dict, [0, 180, 90, 270], true);
  await evalVariant('C: 6-angle+early-exit', items, worker, dict, [0, 180, 90, 270, 45, 315], true);

  await worker.terminate();
}

run().catch((err) => { console.error(err); process.exit(1); });
