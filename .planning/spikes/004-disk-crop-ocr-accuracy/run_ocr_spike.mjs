import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import sharp from 'sharp';
import { createWorker, PSM } from 'tesseract.js';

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
  const allTokens = Array.from(codeToCanonical.keys()).sort((a, b) => b.length - a.length);
  return { codeToCanonical, allTokens, drugs };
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

function matchTokenToDictionary(rawText, dict) {
  const clean = String(rawText || '').toUpperCase().replace(/[^A-Z0-9\s]/g, ' ');
  const parts = clean.split(/\s+/).filter(Boolean);
  let best = null;

  for (const part of parts) {
    const alphaOnly = part.replace(/\d+$/, '');
    if (!alphaOnly) continue;
    const candidates = new Set([part, alphaOnly, ...confusionVariants(part), ...confusionVariants(alphaOnly)]);

    for (const cand of candidates) {
      if (!cand) continue;
      if (dict.codeToCanonical.has(cand)) {
        const canonical = dict.codeToCanonical.get(cand);
        const lenBonus = cand.length >= 3 ? 0.30 : (cand.length === 2 ? 0.18 : -0.45);
        const exactBase = (cand === part || cand === alphaOnly) ? 0.70 : 0.58;
        const score = exactBase + lenBonus;
        if (!best || score > best.score) best = { canonical, matched: cand, score };
      }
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

function makeCircleMaskSvg(size) {
  const half = size / 2;
  const r = Math.floor(size * 0.44);
  return Buffer.from(`<svg width="${size}" height="${size}"><rect width="${size}" height="${size}" fill="black"/><circle cx="${half}" cy="${half}" r="${r}" fill="white"/></svg>`);
}

async function run() {
  const dict = loadBreakpointsDict();
  const plates = ['IMG_20230313_102749.json', 'IMG_20230313_102655.json'];
  const angles = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330];
  const SIZE = 192;
  const circleMask = makeCircleMaskSvg(SIZE);

  const worker = await createWorker('eng');
  await worker.setParameters({
    tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
    tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
  });

  let total = 0;
  let exactHits = 0;
  let totalMs = 0;

  for (const jsonName of plates) {
    const data = JSON.parse(fs.readFileSync(path.join(VALID_DIR, jsonName), 'utf8'));
    const imgPath = path.join(VALID_DIR, jsonName.replace('.json', '.jpg'));
    const meta = await sharp(imgPath).metadata();
    const disks = data.shapes.filter((s) => !['inhibition_zone', 'inner_colony', 'unk'].includes(s.label));

    for (const s of disks) {
      total++;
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

      const tDisk = performance.now();
      let best = null;
      let bestAngle = 0;
      let bestRaw = '';

      for (const ang of angles) {
        const rotBuf = ang === 0
          ? baseCrop
          : await sharp(baseCrop).rotate(ang, { background: { r: 245, g: 245, b: 245 } }).withMetadata({ density: 300 }).png().toBuffer();
        const { data: ocr } = await worker.recognize(rotBuf);
        const text = (ocr.text || '').trim().replace(/\s+/g, ' ');
        const match = matchTokenToDictionary(text, dict);
        const conf = (ocr.confidence || 0) / 100;
        if (match) {
          const combined = match.score * 0.8 + conf * 0.2;
          if (!best || combined > best.combined) {
            best = { ...match, combined };
            bestAngle = ang;
            bestRaw = text;
          }
        }
      }

      const diskMs = Math.round(performance.now() - tDisk);
      totalMs += diskMs;
      const pred = best ? best.canonical : 'UNK';
      const ok = pred === gtCanonical;
      if (ok) exactHits++;
      console.log(`[${ok ? 'OK  ' : 'MISS'}] ${jsonName.slice(13, 19)} GT=${gtCanonical.padEnd(4)} PRED=${pred.padEnd(4)} ang=${String(bestAngle).padStart(3)} raw="${bestRaw}" (${diskMs} ms)`);
    }
  }

  await worker.terminate();
  console.log(`\nSUMMARY: ${exactHits}/${total} (${((exactHits / total) * 100).toFixed(1)}%) | Avg ${(totalMs / total).toFixed(0)} ms/disk | Total ${(totalMs / 1000).toFixed(2)} s`);
}

run().catch((err) => { console.error(err); process.exit(1); });
