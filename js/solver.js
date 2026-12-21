// Solveur contraint, prototype (version 1.2.0).
//
// Prend la scène reconstruite (33 points MediaPipe par personne, en mètres, Y vertical) et impose,
// image par image, les règles de la spécification :
//   - longueurs d'os fixes, calibrées une fois par séquence (médiane sur les images bien vues) ;
//   - genoux qui ne plient pas à l'envers, flexion maximale du genou et du coude ;
//   - aucune interpénétration entre capsules, sur soi et entre partenaires ;
//   - rien sous le sol.
// Méthode : projection itérative de contraintes sur les positions (les points peu visibles bougent
// davantage que les points bien vus), rappel vers l'observation, inversion gauche/droite des membres
// quand MediaPipe les confond. La sortie garde le format 33 points : tout l'aval (CoM, courbes, 3D) en profite.
// L'optimisation dans l'espace des rotations (Levenberg-Marquardt) viendra dans une version suivante.

import { LM, N_LANDMARKS } from './skeleton.js';

const ITER = 16;
const PULL = 0.15;           // rappel vers l'observation à chaque itération
const TOL_BODY = 0.01;       // m, contact toléré entre corps
const TOL_HAND = 0.015;      // m, mains (saisies, épaisseur des manches)
const KNEE_FLEX_MAX = 140;   // ° (CDC, adultes 20–44 ans, arrondi)
const ELBOW_FLEX_MAX = 150;  // ° (AAOS)

// Os : [a, b, groupe (pour la symétrie gauche/droite), raideur]
const L = LM;
const BONES = [
  [L.L_SHOULDER, L.R_SHOULDER, 'sh', 1], [L.L_HIP, L.R_HIP, 'hip', 1],
  [L.L_SHOULDER, L.L_HIP, 'side', 1], [L.R_SHOULDER, L.R_HIP, 'side', 1],
  [L.L_SHOULDER, L.L_ELBOW, 'ua', 1], [L.R_SHOULDER, L.R_ELBOW, 'ua', 1],
  [L.L_ELBOW, L.L_WRIST, 'fa', 1], [L.R_ELBOW, L.R_WRIST, 'fa', 1],
  [L.L_HIP, L.L_KNEE, 'th', 1], [L.R_HIP, L.R_KNEE, 'th', 1],
  [L.L_KNEE, L.L_ANKLE, 'sk', 1], [L.R_KNEE, L.R_ANKLE, 'sk', 1],
  [L.L_ANKLE, L.L_HEEL, 'ah', 1], [L.R_ANKLE, L.R_HEEL, 'ah', 1],
  [L.L_HEEL, L.L_FOOT, 'hf', 1], [L.R_HEEL, L.R_FOOT, 'hf', 1],
  [L.L_ANKLE, L.L_FOOT, 'af', 1], [L.R_ANKLE, L.R_FOOT, 'af', 1],
  [L.L_WRIST, L.L_INDEX, 'wi', 1], [L.R_WRIST, L.R_INDEX, 'wi', 1],
  [L.L_WRIST, L.L_PINKY, 'wp', 1], [L.R_WRIST, L.R_PINKY, 'wp', 1],
  [L.L_WRIST, L.L_THUMB, 'wt', 1], [L.R_WRIST, L.R_THUMB, 'wt', 1],
  [L.L_INDEX, L.L_PINKY, 'ip', 1], [L.R_INDEX, L.R_PINKY, 'ip', 1],
  [L.L_EAR, L.R_EAR, 'ears', 1], [L.NOSE, L.L_EAR, 'ne', 1], [L.NOSE, L.R_EAR, 'ne', 1],
  [L.L_SHOULDER, L.L_EAR, 'se', 0.3], [L.R_SHOULDER, L.R_EAR, 'se', 0.3],
];
const FACE_EXTRA = [1, 2, 3, 4, 5, 6, 9, 10]; // yeux, bouche : suivent le nez

// Membres échangeables (gauche ↔ droite)
const SWAP_GROUPS = [
  [[L.L_ELBOW, L.R_ELBOW], [L.L_WRIST, L.R_WRIST], [L.L_INDEX, L.R_INDEX], [L.L_PINKY, L.R_PINKY], [L.L_THUMB, L.R_THUMB]],
  [[L.L_KNEE, L.R_KNEE], [L.L_ANKLE, L.R_ANKLE], [L.L_HEEL, L.R_HEEL], [L.L_FOOT, L.R_FOOT]],
];

// Capsules : extrémités = combinaisons pondérées de points, rayon pour 1,75 m.
const mid = (a, b) => [[a, 0.5], [b, 0.5]];
const along = (a, b, t) => [[a, 1 - t], [b, t]];
const one = (a) => [[a, 1]];
const CAPS = [
  { k: 'head', a: one(L.L_EAR), b: one(L.R_EAR), r: 0.085 },
  { k: 'thorax', a: along(L.L_SHOULDER, L.R_SHOULDER, 0.15), b: along(L.L_SHOULDER, L.R_SHOULDER, 0.85), r: 0.10 },
  { k: 'abdomen', a: [[L.L_SHOULDER, 0.5], [L.R_SHOULDER, 0.5]], b: [[L.L_HIP, 0.5], [L.R_HIP, 0.5]], r: 0.11 },
  { k: 'pelvis', a: one(L.L_HIP), b: one(L.R_HIP), r: 0.10 },
  { k: 'uaL', a: along(L.L_SHOULDER, L.L_ELBOW, 0.25), b: one(L.L_ELBOW), r: 0.045, side: 'L', limb: 'arm' },
  { k: 'uaR', a: along(L.R_SHOULDER, L.R_ELBOW, 0.25), b: one(L.R_ELBOW), r: 0.045, side: 'R', limb: 'arm' },
  { k: 'faL', a: one(L.L_ELBOW), b: one(L.L_WRIST), r: 0.038, side: 'L', limb: 'arm' },
  { k: 'faR', a: one(L.R_ELBOW), b: one(L.R_WRIST), r: 0.038, side: 'R', limb: 'arm' },
  { k: 'handL', a: one(L.L_WRIST), b: mid(L.L_INDEX, L.L_PINKY), r: 0.03, side: 'L', limb: 'arm', hand: true },
  { k: 'handR', a: one(L.R_WRIST), b: mid(L.R_INDEX, L.R_PINKY), r: 0.03, side: 'R', limb: 'arm', hand: true },
  { k: 'thL', a: along(L.L_HIP, L.L_KNEE, 0.2), b: one(L.L_KNEE), r: 0.07, side: 'L', limb: 'leg' },
  { k: 'thR', a: along(L.R_HIP, L.R_KNEE, 0.2), b: one(L.R_KNEE), r: 0.07, side: 'R', limb: 'leg' },
  { k: 'skL', a: one(L.L_KNEE), b: one(L.L_ANKLE), r: 0.05, side: 'L', limb: 'leg' },
  { k: 'skR', a: one(L.R_KNEE), b: one(L.R_ANKLE), r: 0.05, side: 'R', limb: 'leg' },
  { k: 'ftL', a: one(L.L_HEEL), b: one(L.L_FOOT), r: 0.035, side: 'L', limb: 'leg' },
  { k: 'ftR', a: one(L.R_HEEL), b: one(L.R_FOOT), r: 0.035, side: 'R', limb: 'leg' },
];
const TORSO = new Set(['thorax', 'abdomen', 'pelvis']);
// Le tronc est plus lourd à déplacer : une correction porte d'abord sur les membres.
const TRUNK = new Set([L.L_SHOULDER, L.R_SHOULDER, L.L_HIP, L.R_HIP]);
function selfPair(a, b) {
  if (a.k === 'head' || b.k === 'head') return false;
  if (a.limb === 'arm' && TORSO.has(b.k)) return !(b.k === 'thorax' && a.k.startsWith('ua'));
  if (b.limb === 'arm' && TORSO.has(a.k)) return !(a.k === 'thorax' && b.k.startsWith('ua'));
  if (a.limb && b.limb && a.limb !== b.limb) return true;               // bras contre jambes
  if (a.limb === 'leg' && b.limb === 'leg') return a.side !== b.side;   // jambe gauche contre jambe droite
  if (a.limb === 'arm' && b.limb === 'arm') return a.side !== b.side;   // bras gauche contre bras droit
  return false;
}
const SELF_PAIRS = [];
for (let i = 0; i < CAPS.length; i++) for (let j = i + 1; j < CAPS.length; j++) if (selfPair(CAPS[i], CAPS[j])) SELF_PAIRS.push([i, j]);

// ---------- petite algèbre sur tableaux plats ----------
const get = (X, i) => [X[i * 3], X[i * 3 + 1], X[i * 3 + 2]];
const add = (X, i, d, s = 1) => { X[i * 3] += d[0] * s; X[i * 3 + 1] += d[1] * s; X[i * 3 + 2] += d[2] * s; };
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const pt = (X, combo) => { const p = [0, 0, 0]; for (const [i, w] of combo) { p[0] += X[i * 3] * w; p[1] += X[i * 3 + 1] * w; p[2] += X[i * 3 + 2] * w; } return p; };

function median(a) { const s = Float64Array.from(a).sort(); return s.length ? s[s.length >> 1] : NaN; }

// ---------- calibration ----------
export function calibrate(frames, k) {
  const samples = {};
  for (const f of frames) {
    const p = f[k];
    if (!p) continue;
    for (const [a, b, g] of BONES) {
      const va = p.img[a * 3 + 2], vb = p.img[b * 3 + 2];
      if (va < 0.7 || vb < 0.7) continue;
      (samples[g] ||= []).push(len(sub(get(p.joints, a), get(p.joints, b))));
    }
  }
  const lengths = {};
  for (const [a, b, g] of BONES) {
    if (lengths[g]) continue;
    let s = samples[g] || [];
    if (s.length < 10) { // repli : toutes les images
      s = [];
      for (const f of frames) { const p = f[k]; if (p) s.push(len(sub(get(p.joints, a), get(p.joints, b)))); }
    }
    lengths[g] = median(s);
  }
  const legs = (lengths.th || 0.44) + (lengths.sk || 0.43);
  return { lengths, scale: legs / 0.87 };
}

// ---------- contraintes ----------
function invMass(vis) { return 0.15 + 0.85 * (1 - Math.max(0, Math.min(1, vis))); }

function boneStep(X, W, lengths) {
  for (const [a, b, g, k] of BONES) {
    const L0 = lengths[g];
    if (!(L0 > 0)) continue;
    const d = sub(get(X, b), get(X, a)), l = len(d) || 1e-9;
    const wa = W[a], wb = W[b], ws = wa + wb;
    const c = ((l - L0) / l) * k;
    add(X, a, d, (c * wa) / ws);
    add(X, b, d, (-c * wb) / ws);
  }
}

function minDistStep(X, W, a, b, dMin) {
  const d = sub(get(X, b), get(X, a)), l = len(d) || 1e-9;
  if (l >= dMin) return;
  const wa = W[a], wb = W[b], c = (l - dMin) / l;
  add(X, a, d, (c * wa) / (wa + wb));
  add(X, b, d, (-c * wb) / (wa + wb));
}

function limitStep(X, W, lengths) {
  const minAt = (l1, l2, flexMax) => Math.sqrt(l1 * l1 + l2 * l2 - 2 * l1 * l2 * Math.cos((180 - flexMax) * Math.PI / 180));
  for (const [h, k, a, heel, foot] of [[L.L_HIP, L.L_KNEE, L.L_ANKLE, L.L_HEEL, L.L_FOOT], [L.R_HIP, L.R_KNEE, L.R_ANKLE, L.R_HEEL, L.R_FOOT]]) {
    minDistStep(X, W, h, a, minAt(lengths.th, lengths.sk, KNEE_FLEX_MAX));
    // Le genou doit être du côté des orteils par rapport à la ligne hanche–cheville.
    const H = get(X, h), A = get(X, a), K = get(X, k);
    const fd = sub(get(X, foot), get(X, heel)); fd[1] = 0;
    const nf = len(fd);
    if (nf < 1e-3) continue;
    const ax = sub(A, H), la = len(ax) || 1e-9;
    const t = dot(sub(K, H), ax) / (la * la);
    const Kp = [H[0] + ax[0] * t, H[1] + ax[1] * t, H[2] + ax[2] * t];
    const off = sub(K, Kp);
    if (dot(off, fd) / nf < -0.01) add(X, k, off, -2); // genou à l'envers : symétrie par rapport à la ligne
  }
  for (const [s, w] of [[L.L_SHOULDER, L.L_WRIST], [L.R_SHOULDER, L.R_WRIST]]) {
    minDistStep(X, W, s, w, minAt(lengths.ua, lengths.fa, ELBOW_FLEX_MAX));
  }
}

function floorStep(X) {
  for (let i = 0; i < N_LANDMARKS; i++) if (X[i * 3 + 1] < 0) X[i * 3 + 1] = 0;
}

// Points les plus proches entre deux segments (Ericson, Real-Time Collision Detection).
function closest(p1, q1, p2, q2) {
  const d1 = sub(q1, p1), d2 = sub(q2, p2), r = sub(p1, p2);
  const a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r);
  let s, t;
  if (a <= 1e-9 && e <= 1e-9) { s = t = 0; }
  else if (a <= 1e-9) { s = 0; t = Math.min(1, Math.max(0, f / e)); }
  else {
    const c = dot(d1, r);
    if (e <= 1e-9) { t = 0; s = Math.min(1, Math.max(0, -c / a)); }
    else {
      const b = dot(d1, d2), den = a * e - b * b;
      s = den > 1e-12 ? Math.min(1, Math.max(0, (b * f - c * e) / den)) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = Math.min(1, Math.max(0, -c / a)); }
      else if (t > 1) { t = 1; s = Math.min(1, Math.max(0, (b - c) / a)); }
    }
  }
  const c1 = [p1[0] + d1[0] * s, p1[1] + d1[1] * s, p1[2] + d1[2] * s];
  const c2 = [p2[0] + d2[0] * t, p2[1] + d2[1] * t, p2[2] + d2[2] * t];
  return { s, t, c1, c2 };
}

// Pénétration (m, > 0 si les capsules s'enfoncent au-delà de la tolérance).
function capsulePen(XA, capA, sA, XB, capB, sB) {
  const a0 = pt(XA, capA.a), a1 = pt(XA, capA.b), b0 = pt(XB, capB.a), b1 = pt(XB, capB.b);
  const c = closest(a0, a1, b0, b1);
  const d = sub(c.c2, c.c1), l = len(d);
  const tol = capA.hand || capB.hand ? TOL_HAND : TOL_BODY;
  return { pen: capA.r * sA + capB.r * sB - tol - l, c, d, l };
}

function pushEnd(X, W, combo, delta, share) {
  let n = 0;
  for (const [, w] of combo) n += w * w;
  for (const [i, w] of combo) add(X, i, delta, (share * w * W[i]) / (n || 1));
}

function resolvePair(XA, WA, capA, sA, XB, WB, capB, sB) {
  const r = capsulePen(XA, capA, sA, XB, capB, sB);
  if (r.pen <= 0) return 0;
  let n = r.l > 1e-6 ? [r.d[0] / r.l, r.d[1] / r.l, r.d[2] / r.l] : [0, 1, 0];
  const { s, t } = r.c;
  const ka = (1 - s) * (1 - s) + s * s, kb = (1 - t) * (1 - t) + t * t;
  const half = r.pen / 2;
  pushEnd(XA, WA, capA.a, n, (-half * (1 - s)) / ka);
  pushEnd(XA, WA, capA.b, n, (-half * s) / ka);
  pushEnd(XB, WB, capB.a, n, (half * (1 - t)) / kb);
  pushEnd(XB, WB, capB.b, n, (half * t) / kb);
  return r.pen;
}

function maxPenetration(Xs, scales) {
  let selfMax = 0, interMax = 0;
  Xs.forEach((X, k) => {
    if (!X) return;
    for (const [i, j] of SELF_PAIRS) selfMax = Math.max(selfMax, capsulePen(X, CAPS[i], scales[k], X, CAPS[j], scales[k]).pen);
  });
  if (Xs[0] && Xs[1]) {
    for (const ca of CAPS) for (const cb of CAPS) interMax = Math.max(interMax, capsulePen(Xs[0], ca, scales[0], Xs[1], cb, scales[1]).pen);
  }
  return { selfMax, interMax };
}

function swapLimbs(obs, prev) {
  let swaps = 0;
  for (const group of SWAP_GROUPS) {
    let direct = 0, crossed = 0;
    for (const [l, r] of group) {
      direct += len(sub(get(obs, l), get(prev, l))) + len(sub(get(obs, r), get(prev, r)));
      crossed += len(sub(get(obs, r), get(prev, l))) + len(sub(get(obs, l), get(prev, r)));
    }
    if (direct > 0.15 * group.length && crossed < 0.5 * direct) {
      for (const [l, r] of group) for (let d = 0; d < 3; d++) { const t = obs[l * 3 + d]; obs[l * 3 + d] = obs[r * 3 + d]; obs[r * 3 + d] = t; }
      swaps++;
    }
  }
  return swaps;
}

/**
 * @param frames reconstruction.frames : [[{joints, img, detected}|null, …|null], …]
 * @returns { frames (même format, points contraints), stats }
 */
export function solveSequence(frames) {
  const t0 = (globalThis.performance || Date).now();
  const cal = [0, 1].map((k) => calibrate(frames, k));
  const scales = cal.map((c) => c.scale);
  const prev = [null, null];
  let before = { self: 0, inter: 0, n: 0, penFrames: 0 }, after = { self: 0, inter: 0, penFrames: 0 };
  let swaps = 0;
  const out = frames.map((pp) => {
    const X = pp.map((p) => (p ? Float64Array.from(p.joints) : null));
    const O = X.map((x) => (x ? Float64Array.from(x) : null));
    const W = pp.map((p) => (p ? Float64Array.from({ length: N_LANDMARKS }, (_, j) => invMass(p.img[j * 3 + 2]) * (TRUNK.has(j) ? 0.12 : 1)) : null));
    for (let k = 0; k < 2; k++) if (O[k] && prev[k]) { const s = swapLimbs(O[k], prev[k]); if (s) { swaps += s; X[k].set(O[k]); } }
    const pb = maxPenetration(X, scales);
    before.self = Math.max(before.self, pb.selfMax); before.inter = Math.max(before.inter, pb.interMax);
    if (pb.selfMax > 0.005 || pb.interMax > 0.005) before.penFrames++;
    before.n++;
    const nose0 = X.map((x) => (x ? get(x, L.NOSE) : null));
    for (let it = 0; it < ITER; it++) {
      for (let k = 0; k < 2; k++) {
        if (!X[k]) continue;
        if (it > 0) for (let j = 0; j < N_LANDMARKS * 3; j++) X[k][j] += PULL * (1 - W[k][(j / 3) | 0]) * (O[k][j] - X[k][j]);
        boneStep(X[k], W[k], cal[k].lengths);
        limitStep(X[k], W[k], cal[k].lengths);
        for (const [i, j] of SELF_PAIRS) resolvePair(X[k], W[k], CAPS[i], scales[k], X[k], W[k], CAPS[j], scales[k]);
      }
      if (X[0] && X[1]) for (const ca of CAPS) for (const cb of CAPS) resolvePair(X[0], W[0], ca, scales[0], X[1], W[1], cb, scales[1]);
      for (const x of X) if (x) floorStep(x);
    }
    // Passes finales : collisions, puis longueurs, puis collisions encore, pour que les deux règles tiennent.
    const collide = () => {
      for (let k = 0; k < 2; k++) if (X[k]) for (const [i, j] of SELF_PAIRS) resolvePair(X[k], W[k], CAPS[i], scales[k], X[k], W[k], CAPS[j], scales[k]);
      if (X[0] && X[1]) for (const ca of CAPS) for (const cb of CAPS) resolvePair(X[0], W[0], ca, scales[0], X[1], W[1], cb, scales[1]);
    };
    for (let round = 0; round < 3; round++) {
      collide(); collide();
      for (let k = 0; k < 2; k++) if (X[k]) { boneStep(X[k], W[k], cal[k].lengths); boneStep(X[k], W[k], cal[k].lengths); }
    }
    collide(); collide();
    // Les points du visage suivent le déplacement du nez.
    X.forEach((x, k) => {
      if (!x) return;
      const dn = sub(get(x, L.NOSE), nose0[k]);
      for (const i of FACE_EXTRA) add(x, i, dn);
    });
    const pa = maxPenetration(X, scales);
    after.self = Math.max(after.self, pa.selfMax); after.inter = Math.max(after.inter, pa.interMax);
    if (pa.selfMax > 0.005 || pa.interMax > 0.005) after.penFrames++;
    X.forEach((x, k) => { if (x) prev[k] = x; });
    return pp.map((p, k) => (p ? { ...p, joints: Float32Array.from(X[k]), solved: true } : null));
  });
  const ms = (globalThis.performance || Date).now() - t0;
  return {
    frames: out,
    stats: {
      ms, swaps, lengths: cal.map((c) => c.lengths),
      before: { selfMaxCm: before.self * 100, interMaxCm: before.inter * 100, penFramesPct: (100 * before.penFrames) / Math.max(1, before.n) },
      after: { selfMaxCm: after.self * 100, interMaxCm: after.inter * 100, penFramesPct: (100 * after.penFrames) / Math.max(1, before.n) },
    },
  };
}

export const SOLVER_INTERNALS = { BONES, CAPS, SELF_PAIRS, capsulePen };
