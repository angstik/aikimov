// Saisies et contacts de la main sur le partenaire.
//
// Pour chaque main (milieu de poignet, index et auriculaire), on cherche la zone du partenaire la plus
// proche : poignet, avant-bras, coude, bras, épaule, revers, nuque, tête, hanche. La profondeur
// monoculaire étant le point faible de la reconstruction, le test est d'abord fait dans l'image
// (distance ramenée en mètres par l'échelle du partenaire), puis confirmé en 3D avec une tolérance large.
// Hystérésis : saisie ouverte sous le seuil d'entrée, fermée après 3 images au-delà du seuil de sortie ;
// une saisie de moins de 0,2 s est ignorée.

import { LM } from './skeleton.js';

const IN_2D = 0.06, OUT_2D = 0.1, TOL_3D = 0.3; // m

// Zones : segment [a, b, t0, t1] (portion de a vers b) ou point (b absent), rayon (m).
const TARGETS = [
  { id: 'poignet', side: true, a: 'w', b: 'e', t0: 0, t1: 0.3, r: 0.035 },
  { id: 'avant-bras', side: true, a: 'w', b: 'e', t0: 0.3, t1: 1, r: 0.04 },
  { id: 'coude', side: true, a: 'e', r: 0.05 },
  { id: 'bras', side: true, a: 's', b: 'e', t0: 0.2, t1: 0.85, r: 0.05 },
  { id: 'épaule', side: true, a: 's', r: 0.06 },
  { id: 'revers', a: 'chest', r: 0.09 },
  { id: 'nuque', a: 'neck', r: 0.06 },
  { id: 'tête', a: 'head', r: 0.1 },
  { id: 'hanche', side: true, a: 'hip', r: 0.08 },
];
const SIDES = { G: { w: LM.L_WRIST, e: LM.L_ELBOW, s: LM.L_SHOULDER, hip: LM.L_HIP }, D: { w: LM.R_WRIST, e: LM.R_ELBOW, s: LM.R_SHOULDER, hip: LM.R_HIP } };
const HANDS = { G: [LM.L_WRIST, LM.L_INDEX, LM.L_PINKY], D: [LM.R_WRIST, LM.R_INDEX, LM.R_PINKY] };

function pt(arr, j, dim) { return dim === 3 ? [arr[j * 3], arr[j * 3 + 1], arr[j * 3 + 2]] : [arr[j * 3], arr[j * 3 + 1]]; }
const avg = (ps) => ps[0].map((_, d) => ps.reduce((a, p) => a + p[d], 0) / ps.length);
const lerp = (a, b, t) => a.map((x, d) => x + (b[d] - x) * t);

function named(arr, name, dim) {
  const P = (j) => pt(arr, j, dim);
  const ch = avg([P(LM.L_SHOULDER), P(LM.R_SHOULDER)]), pv = avg([P(LM.L_HIP), P(LM.R_HIP)]);
  const hd = avg([P(LM.L_EAR), P(LM.R_EAR)]);
  if (name === 'chest') return lerp(ch, pv, 0.22);
  if (name === 'neck') return lerp(ch, hd, 0.3);
  if (name === 'head') return hd;
  return null;
}

function segDist(p, a, b) {
  const ab = a.map((x, d) => b[d] - x), ap = a.map((x, d) => p[d] - x);
  const L2 = ab.reduce((s, x) => s + x * x, 0);
  const t = L2 > 0 ? Math.max(0, Math.min(1, ap.reduce((s, x, d) => s + x * ab[d], 0) / L2)) : 0;
  return { d: Math.hypot(...p.map((x, d) => x - (a[d] + t * ab[d]))), q: a.map((x, d) => x + t * ab[d]) };
}

// Distance de la main aux zones du partenaire, dans l'image (px) et en 3D (m).
function nearest(hand2, hand3, Q, pxPerM) {
  let best = null;
  for (const tg of TARGETS) {
    for (const side of tg.side ? ['G', 'D'] : ['']) {
      const S = SIDES[side];
      const geo = (arr, dim) => {
        const A = S && S[tg.a] != null ? pt(arr, S[tg.a], dim) : named(arr, tg.a, dim);
        if (!tg.b) return { a: A, b: A };
        const B = pt(arr, S[tg.b], dim);
        return { a: lerp(A, B, tg.t0), b: lerp(A, B, tg.t1) };
      };
      const g2 = geo(Q.img, 2), g3 = geo(Q.joints, 3);
      const d2 = segDist(hand2, g2.a, g2.b).d / pxPerM - tg.r;
      const s3 = segDist(hand3, g3.a, g3.b);
      const d3 = s3.d - tg.r;
      if (d3 > TOL_3D) continue;
      if (!best || d2 < best.d2) best = { target: side ? `${tg.id} ${side}` : tg.id, d2, d3, point: s3.q };
    }
  }
  return best;
}

function scaleOf(Q) {
  const s2 = Math.hypot(...[0, 1].map((d) => (Q.img[LM.L_SHOULDER * 3 + d] + Q.img[LM.R_SHOULDER * 3 + d] - Q.img[LM.L_HIP * 3 + d] - Q.img[LM.R_HIP * 3 + d]) / 2));
  const s3 = Math.hypot(...[0, 1, 2].map((d) => (Q.joints[LM.L_SHOULDER * 3 + d] + Q.joints[LM.R_SHOULDER * 3 + d] - Q.joints[LM.L_HIP * 3 + d] - Q.joints[LM.R_HIP * 3 + d]) / 2));
  return s3 > 0.2 ? s2 / s3 : null;
}

/**
 * @param frames recon.frames : [[{joints, img, detected}|null, …]]
 * @returns {perFrame: [[{hand, target, point, estimated}]] par pratiquant, events: [{k, hand, target, i0, i1, estimated}]}
 */
export function computeGrips(frames, fps) {
  const minLen = Math.max(2, Math.round(0.2 * fps));
  const perFrame = frames.map(() => [[], []]);
  const events = [];
  for (const k of [0, 1]) {
    for (const hand of ['G', 'D']) {
      let open = null, outCount = 0;
      const close = (iEnd) => {
        if (open && iEnd - open.i0 + 1 >= minLen) {
          const counts = {};
          for (const t of open.targets) counts[t] = (counts[t] || 0) + 1;
          const target = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
          const dm = open.d.reduce((a, b) => a + b, 0) / open.d.length;
          events.push({ k, hand, target, i0: open.i0, i1: iEnd, estimated: open.est / open.targets.length > 0.5, dist: dm });
          for (let i = open.i0; i <= iEnd; i++) if (open.hits[i - open.i0]) perFrame[i][k].push({ hand, ...open.hits[i - open.i0] });
        }
        open = null;
      };
      frames.forEach((pair, i) => {
        const P = pair[k], Q = pair[1 - k];
        const s = Q && P ? scaleOf(Q) : null;
        let hit = null;
        if (s) {
          const h2 = avg(HANDS[hand].map((j) => pt(P.img, j, 2)));
          const h3 = avg(HANDS[hand].map((j) => pt(P.joints, j, 3)));
          hit = nearest(h2, h3, Q, s);
        }
        const inside = hit && hit.d2 < (open ? OUT_2D : IN_2D);
        if (inside) {
          outCount = 0;
          if (!open) open = { i0: i, targets: [], hits: [], est: 0, d: [] };
          const estimated = P.detected === false || Q.detected === false;
          open.targets.push(hit.target);
          open.d.push(hit.d2);
          open.est += estimated ? 1 : 0;
          open.hits[i - open.i0] = { target: hit.target, point: hit.point, estimated };
        } else if (open) {
          if (++outCount >= 3) { close(i - outCount); outCount = 0; } else open.hits[i - open.i0] = null;
        }
      });
      if (open) close(frames.length - 1);
    }
  }
  // Saisie réciproque apparente : si A tient le poignet de B, la main de B est aussi tout près du
  // poignet de A. On garde, pour chaque paire qui se chevauche, celle où la main est la plus proche.
  const wristOf = (e) => /^(poignet|avant-bras) ([GD])$/.exec(e.target);
  const drop = new Set();
  for (const e of events) {
    const m = wristOf(e);
    if (!m) continue;
    for (const f of events) {
      const n = wristOf(f);
      if (f.k === e.k || !n || n[2] !== e.hand || m[2] !== f.hand) continue;
      const ov = Math.min(e.i1, f.i1) - Math.max(e.i0, f.i0) + 1;
      if (ov < 0.5 * Math.min(e.i1 - e.i0 + 1, f.i1 - f.i0 + 1)) continue;
      drop.add(e.dist > f.dist ? e : f);
    }
  }
  const kept = events.filter((e) => !drop.has(e));
  for (const e of drop) for (let i = e.i0; i <= e.i1; i++) perFrame[i][e.k] = perFrame[i][e.k].filter((h) => h.hand !== e.hand);
  kept.sort((a, b) => a.i0 - b.i0 || a.k - b.k);
  return { perFrame, events: kept };
}
