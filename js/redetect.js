// Reprise d'un pratiquant perdu au contact.
//
// Quand l'image ne contient qu'une détection (ou aucune) alors que deux personnes étaient suivies,
// on prend la dernière boîte connue de la personne manquante, prolongée par sa vitesse, on l'élargit
// et on relance une détection ciblée sur ce recadrage (le détecteur, qui cherche d'abord les
// personnes les plus visibles, retrouve souvent la seconde quand la première est en partie hors cadre).
// Une détection retrouvée n'est retenue que si elle recouvre la zone attendue et ne double pas
// une détection déjà présente.

import { N_LANDMARKS } from './skeleton.js';

export function boxOf(det, vMin = 0.3) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, n = 0;
  for (let i = 0; i < N_LANDMARKS; i++) {
    if (det.img[i * 3 + 2] < vMin) continue;
    const x = det.img[i * 3], y = det.img[i * 3 + 1];
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); n++;
  }
  return n < 6 ? null : { x0, y0, x1, y1 };
}

// Recouvrement rapporté à la plus petite des deux boîtes (1 = l'une contient l'autre).
export function overlapMin(a, b) {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0));
}

export function iou(a, b) {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  if (w <= 0 || h <= 0) return 0;
  const inter = w * h;
  return inter / ((a.x1 - a.x0) * (a.y1 - a.y0) + (b.x1 - b.x0) * (b.y1 - b.y0) - inter);
}

const center = (b) => [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];

export function offsetDetection(det, dx, dy) {
  const img = Float32Array.from(det.img);
  for (let i = 0; i < N_LANDMARKS; i++) { img[i * 3] += dx; img[i * 3 + 1] += dy; }
  return { ...det, img, redetected: true };
}

/**
 * Recadrage carré tourné : un pratiquant allongé n'est pas reconnu par le détecteur (entraîné sur des
 * personnes à peu près debout) ; tourné de ±90°, il le redevient. Transformation image d'origine → recadrage :
 *   q = S/2 + R(θ)·(S/side)·(p − c), θ > 0 = sens horaire à l'écran (y vers le bas).
 */
export function rotatedCrop(box, grow = 1.5) {
  const cx = (box.x0 + box.x1) / 2, cy = (box.y0 + box.y1) / 2;
  return { cx, cy, side: Math.max(64, Math.max(box.x1 - box.x0, box.y1 - box.y0) * grow) };
}

/** Replace dans l'image d'origine une détection faite dans un recadrage tourné de taille S×S px. */
export function unrotateDetection(det, { cx, cy, side }, theta, S) {
  const c = Math.cos(-theta), s = Math.sin(-theta), q = side / S;
  const img = Float32Array.from(det.img), world = Float32Array.from(det.world);
  for (let i = 0; i < N_LANDMARKS; i++) {
    const u = (det.img[i * 3] - S / 2) * q, v = (det.img[i * 3 + 1] - S / 2) * q;
    img[i * 3] = cx + c * u - s * v;
    img[i * 3 + 1] = cy + s * u + c * v;
    // Repère « monde » de MediaPipe : axes de l'image analysée → même rotation inverse autour de z.
    const x = det.world[i * 3], y = det.world[i * 3 + 1];
    world[i * 3] = c * x - s * y;
    world[i * 3 + 1] = s * x + c * y;
  }
  return { img, world, redetected: true, rotation: Math.round(theta * 180 / Math.PI) };
}

/** Qualité d'un candidat : visibilité moyenne des articulations du tronc et des membres. */
const CORE = [11, 12, 13, 14, 23, 24, 25, 26, 27, 28];
export function quality(det) {
  let v = 0;
  for (const j of CORE) v += det.img[j * 3 + 2];
  return v / CORE.length;
}

/** Recadrage (pixels de l'image d'origine) autour d'une boîte, élargie et bornée à l'image. */
export function cropAround(box, width, height, grow = 1.6) {
  const [cx, cy] = center(box);
  const side = Math.max(box.x1 - box.x0, box.y1 - box.y0) * grow;
  const sw = Math.min(width, Math.max(64, side)), sh = Math.min(height, Math.max(64, side));
  const sx = Math.max(0, Math.min(width - sw, cx - sw / 2)), sy = Math.max(0, Math.min(height - sh, cy - sh / 2));
  return { sx, sy, sw, sh };
}

/**
 * Suivi léger des boîtes pendant l'extraction (avant l'attribution des identités).
 * maxAge : nombre d'images pendant lesquelles une personne perdue est encore recherchée.
 */
export class Redetector {
  constructor({ width, height, maxAge }) {
    Object.assign(this, { width, height, maxAge });
    this.tracks = []; // {box, vx, vy, age}
    this.stats = { attempts: 0, recovered: 0, rotated: 0 };
  }

  // Boîtes à rechercher pour cette image (personnes suivies non couvertes par une détection).
  missing(dets) {
    if (dets.length >= 2) return [];
    const boxes = dets.map((d) => boxOf(d)).filter(Boolean);
    return this.tracks
      .filter((t) => t.age <= this.maxAge && !boxes.some((b) => iou(b, this.predict(t)) > 0.3))
      .map((t) => this.predict(t));
  }

  // Prolongation par la vitesse limitée à 5 images : au-delà, une chute ou un changement de
  // posture rend l'extrapolation fausse ; on garde alors la dernière zone connue.
  predict(t) {
    const n = Math.min(t.age, 5);
    const dx = t.vx * n, dy = t.vy * n;
    return { x0: t.box.x0 + dx, y0: t.box.y0 + dy, x1: t.box.x1 + dx, y1: t.box.y1 + dy };
  }

  // Retient parmi les candidats (déjà replacés dans l'image entière) celui qui correspond à `expected` :
  // recouvrement de la zone attendue (intersection > 30 % de la plus petite boîte : un pratiquant
  // passé au sol occupe une boîte bien plus large que debout), pas de doublon d'une détection présente
  // (IoU < 0,5), puis meilleur produit visibilité × √recouvrement.
  accept(expected, candidates, dets) {
    const existing = dets.map((d) => boxOf(d)).filter(Boolean);
    let best = null, bestScore = 0;
    for (const c of candidates) {
      const b = boxOf(c);
      if (!b || existing.some((e) => iou(e, b) > 0.5 || overlapMin(e, b) > 0.6)) continue;
      const o = overlapMin(b, expected);
      if (o <= 0.3) continue;
      const score = quality(c) * Math.sqrt(o);
      if (score > bestScore) { best = c; bestScore = score; }
    }
    return best;
  }

  // Recherche libre autour du seul pratiquant visible (partenaire jamais vu, ou perdu depuis trop
  // longtemps) : on garde le candidat le plus net qui ne double pas une détection présente (une boîte
  // contenue à plus de 50 % dans celle du pratiquant visible est un morceau de lui : refusée).
  acceptFree(candidates, dets, minQuality = 0.5) {
    const existing = dets.map((d) => boxOf(d)).filter(Boolean);
    let best = null, bestQ = minQuality;
    for (const c of candidates) {
      const b = boxOf(c);
      if (!b || existing.some((e) => iou(e, b) > 0.4 || overlapMin(e, b) > 0.5)) continue;
      const q = quality(c);
      if (q > bestQ) { best = c; bestQ = q; }
    }
    return best;
  }

  // Mise à jour des pistes avec les détections finales de l'image. Appariement glouton par recouvrement
  // (une détection qui chevauche deux pistes au contact va à celle qu'elle recouvre le plus), puis,
  // pour les pistes restantes, par proximité du centre (moins d'une demi-taille).
  update(dets) {
    const boxes = dets.map((d) => boxOf(d)).filter(Boolean);
    const used = new Set(), done = new Set();
    const pairs = [];
    this.tracks.forEach((t, ti) => boxes.forEach((b, bi) => {
      const o = iou(this.predict(t), b);
      if (o > 0.2) pairs.push({ ti, bi, o });
    }));
    pairs.sort((x, y) => y.o - x.o);
    const assign = (t, bi) => {
      const [ox, oy] = center(t.box), [nx, ny] = center(boxes[bi]);
      t.vx = 0.5 * t.vx + 0.5 * (nx - ox) / t.age;
      t.vy = 0.5 * t.vy + 0.5 * (ny - oy) / t.age;
      t.box = boxes[bi];
      t.age = 1;
    };
    for (const { ti, bi } of pairs) {
      if (done.has(ti) || used.has(bi)) continue;
      assign(this.tracks[ti], bi); done.add(ti); used.add(bi);
    }
    this.tracks.forEach((t, ti) => {
      if (done.has(ti)) return;
      const p = this.predict(t), [px, py] = center(p);
      let k = -1, dmin = 0.5 * Math.max(p.x1 - p.x0, p.y1 - p.y0);
      boxes.forEach((b, bi) => {
        if (used.has(bi)) return;
        const [bx, by] = center(b), d = Math.hypot(bx - px, by - py);
        if (d < dmin) { dmin = d; k = bi; }
      });
      if (k < 0) { t.age++; return; }
      assign(t, k); used.add(k);
    });
    boxes.forEach((b, i) => { if (!used.has(i) && this.tracks.length < 2) this.tracks.push({ box: b, vx: 0, vy: 0, age: 1 }); });
    this.tracks = this.tracks.filter((t) => t.age <= this.maxAge);
  }
}
