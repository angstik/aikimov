// Estimation du champ horizontal de la caméra (hfov) à partir des pratiquants et du sol.
//
// Modèle sténopé : un pratiquant d'échelle s (px/m) dont le milieu des hanches se projette en (u, v)
// est en X = (u − cx)/s, Y = (v − cy)/s, Z = f/s. X et Y ne dépendent pas de f ; seule la profondeur
// Z est proportionnelle à f. Les pieds de tous les pratiquants debout reposent sur un même plan :
// en projetant sur la verticale ↑ (exprimée dans le repère caméra), la hauteur d'un appui vaut
//   h = A + (f/f0)·B,  avec A = (X + w)·↑ hors terme de profondeur, B = (f0/s)·↑z,
// et h doit être constante. Une régression robuste de A sur B donne f/f0, donc hfov.
//
// Ce n'est observable que si les appuis s'étalent en profondeur ET si la caméra est inclinée
// (↑z ≠ 0) : on refuse l'estimation quand l'étalement utile ou l'accord entre moitiés est insuffisant.

import { LM, FOOT_POINTS } from './skeleton.js';

const SEG = [
  [LM.L_SHOULDER, LM.L_HIP], [LM.R_SHOULDER, LM.R_HIP], [LM.L_HIP, LM.L_KNEE], [LM.R_HIP, LM.R_KNEE],
  [LM.L_KNEE, LM.L_ANKLE], [LM.R_KNEE, LM.R_ANKLE], [LM.L_SHOULDER, LM.R_SHOULDER], [LM.L_HIP, LM.R_HIP],
];
const FEET = [...FOOT_POINTS.L, ...FOOT_POINTS.R];
const REF_HFOV = 60;

function scaleOf(p) {
  let sp = 0, sw = 0;
  for (const [a, b] of SEG) {
    const va = p.img[a * 3 + 2], vb = p.img[b * 3 + 2];
    if (va < 0.5 || vb < 0.5) continue;
    const lw = Math.hypot(p.world[a * 3] - p.world[b * 3], p.world[a * 3 + 1] - p.world[b * 3 + 1]);
    if (lw < 0.05) continue;
    const w = Math.min(va, vb);
    sp += w * Math.hypot(p.img[a * 3] - p.img[b * 3], p.img[a * 3 + 1] - p.img[b * 3 + 1]);
    sw += w * lw;
  }
  return sw < 0.3 ? null : sp / sw;
}

const mid = (w, a, b) => [0, 1, 2].map((d) => (w[a * 3 + d] + w[b * 3 + d]) / 2);
const unit = (a) => { const n = Math.hypot(...a) || 1; return a.map((x) => x / n); };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// Pente robuste k telle que A + k·B ≈ constante (moindres carrés tronqués).
function robustSlope(A, B) {
  let idx = A.map((_, i) => i), k = 0;
  for (let it = 0; it < 4; it++) {
    const n = idx.length;
    if (n < 8) return null;
    let ma = 0, mb = 0;
    for (const i of idx) { ma += A[i]; mb += B[i]; }
    ma /= n; mb /= n;
    let c = 0, v = 0;
    for (const i of idx) { c += (A[i] - ma) * (B[i] - mb); v += (B[i] - mb) ** 2; }
    if (v <= 0) return null;
    k = -c / v;
    const res = idx.map((i) => Math.abs(A[i] + k * B[i] - (ma + k * mb))).sort((x, y) => x - y);
    const cut = Math.max(0.03, 2.5 * res[Math.floor(res.length / 2)]);
    idx = idx.filter((i) => Math.abs(A[i] + k * B[i] - (ma + k * mb)) <= cut);
  }
  return k;
}

/**
 * @param assigned [[personA|null, personB|null]] (détections {img, world})
 * @returns {ok, hfov?, range?, n, spread, reason}
 */
export function estimateHfov(assigned, { width, height }) {
  const cx = width / 2, cy = height / 2;
  const f0 = (width / 2) / Math.tan((REF_HFOV / 2) * Math.PI / 180);
  const samples = [];
  for (const frame of assigned) {
    for (const p of frame) {
      if (!p) continue;
      const s = scaleOf(p);
      if (!s) continue;
      const w = p.world;
      const axis = unit(mid(w, LM.L_SHOULDER, LM.R_SHOULDER).map((x, i) => x - mid(w, LM.L_HIP, LM.R_HIP)[i]));
      const u = (p.img[LM.L_HIP * 3] + p.img[LM.R_HIP * 3]) / 2, v = (p.img[LM.L_HIP * 3 + 1] + p.img[LM.R_HIP * 3 + 1]) / 2;
      samples.push({ p, s, axis, X: (u - cx) / s, Y: (v - cy) / s });
    }
  }
  if (samples.length < 20) return { ok: false, n: samples.length, spread: 0, reason: 'trop peu de détections exploitables' };

  // Verticale dans le repère caméra : moyenne des axes du tronc des postures proches de la verticale.
  let up = [0, -1, 0];
  for (let it = 0; it < 2; it++) {
    const acc = [0, 0, 0];
    for (const smp of samples) if (dot(smp.axis, up) > Math.cos(35 * Math.PI / 180)) for (let d = 0; d < 3; d++) acc[d] += smp.axis[d];
    if (Math.hypot(...acc) > 0) up = unit(acc);
  }

  const A = [], B = [], half = [];
  samples.forEach((smp, i) => {
    if (dot(smp.axis, up) < Math.cos(20 * Math.PI / 180)) return; // pratiquant debout uniquement
    const w = smp.p.world;
    let best = null, bh = Infinity;
    for (const j of FEET) {
      if (smp.p.img[j * 3 + 2] < 0.3) continue;
      const q = [w[j * 3], w[j * 3 + 1], w[j * 3 + 2]];
      const h = dot(q, up);
      if (h < bh) { bh = h; best = q; }
    }
    if (!best) return;
    A.push((smp.X + best[0]) * up[0] + (smp.Y + best[1]) * up[1] + best[2] * up[2]);
    B.push((f0 / smp.s) * up[2]);
    half.push(i < samples.length / 2 ? 0 : 1);
  });
  const n = A.length;
  const pitch = Math.asin(Math.max(-1, Math.min(1, up[2]))) * 180 / Math.PI;
  if (n < 20) return { ok: false, n, spread: 0, pitch, reason: 'trop peu d’appuis de pratiquants debout' };

  const k = robustSlope(A, B);
  const toHfov = (kk) => 2 * Math.atan((width / 2) / (kk * f0)) * 180 / Math.PI;
  // Étalement utile : écart-type de Z·↑z (m) ; il doit dominer le bruit de hauteur des pieds (~3-5 cm).
  const mb = B.reduce((a, b) => a + b, 0) / n;
  const spread = (k > 0 ? k : 1) * Math.sqrt(B.reduce((a, b) => a + (b - mb) ** 2, 0) / n);
  const base = { n, spread, pitch };
  if (spread < 0.12) {
    return { ...base, ok: false, reason: `non observable : caméra presque horizontale (${pitch.toFixed(1)}°) ou appuis peu étalés en profondeur (${(spread * 100).toFixed(0)} cm utiles)` };
  }
  if (!(k > 0)) return { ...base, ok: false, reason: 'régression incohérente (pente négative)' };
  const pick = (h) => { const a = [], b = []; half.forEach((x, i) => { if (x === h) { a.push(A[i]); b.push(B[i]); } }); return robustSlope(a, b); };
  const k1 = pick(0), k2 = pick(1);
  if (!(k1 > 0) || !(k2 > 0) || Math.abs(Math.log(k1 / k2)) > 0.25) {
    return { ...base, ok: false, reason: `instable : les deux moitiés de la plage donnent ${k1 > 0 ? toHfov(k1).toFixed(0) : '—'}° et ${k2 > 0 ? toHfov(k2).toFixed(0) : '—'}°` };
  }
  const hfov = toHfov(k);
  if (hfov < 15 || hfov > 120) return { ...base, ok: false, reason: `valeur hors plage plausible (${hfov.toFixed(0)}°)` };
  const range = [toHfov(Math.max(k1, k2)), toHfov(Math.min(k1, k2))];
  return { ...base, ok: true, hfov, range, reason: `estimé sur ${n} appuis, moitiés ${range[0].toFixed(0)}–${range[1].toFixed(0)}°, inclinaison ${pitch.toFixed(1)}°` };
}

