// Habillages 3D d'un même squelette (33 points MediaPipe, mètres, Y vers le haut).
// Quatre modes : filaire (lignes), cylindres (volumes simples), keikogi (veste et pantalon blancs,
// ceinture à la couleur du pratiquant), hakama (keikogi + hakama plissé, koshi-ita).
// Chaque habillage crée ses objets dans un groupe et renvoie update(J, {alpha}).

import * as THREE from 'three';
import { LM, BONES, JOINTS, boneSide } from './skeleton.js';

const V = THREE.Vector3;
const Y = new V(0, 1, 0);
const CYL = new THREE.CylinderGeometry(1, 1, 1, 18);
const SPH = new THREE.SphereGeometry(1, 20, 14);
const BOX = new THREE.BoxGeometry(1, 1, 1);

export const SKIN_IDS = ['filaire', 'cylindres', 'keikogi', 'hakama'];

// ---------- repère du corps ----------
const p3 = (P, j) => new V(P[j * 3], P[j * 3 + 1], P[j * 3 + 2]);
const mid = (a, b) => a.clone().add(b).multiplyScalar(0.5);

/** Points et repères utiles à l'habillage. */
export function bodyFrame(P) {
  const J = {};
  for (const [k, j] of Object.entries({
    nose: LM.NOSE, earl: LM.L_EAR, earr: LM.R_EAR, sl: LM.L_SHOULDER, sr: LM.R_SHOULDER, el: LM.L_ELBOW, er: LM.R_ELBOW,
    wl: LM.L_WRIST, wr: LM.R_WRIST, pil: LM.L_PINKY, pir: LM.R_PINKY, il: LM.L_INDEX, ir: LM.R_INDEX, thl: LM.L_THUMB, thr: LM.R_THUMB,
    hipl: LM.L_HIP, hipr: LM.R_HIP, kl: LM.L_KNEE, kr: LM.R_KNEE, al: LM.L_ANKLE, ar: LM.R_ANKLE,
    hl: LM.L_HEEL, hr: LM.R_HEEL, tl: LM.L_FOOT, tr: LM.R_FOOT,
  })) J[k] = p3(P, j);
  J.pv = mid(J.hipl, J.hipr);
  J.ch = mid(J.sl, J.sr);
  J.hd = mid(J.earl, J.earr);
  J.n = J.ch.clone().lerp(J.hd, 0.35);
  // Repères bassin et thorax : r vers la droite du pratiquant, u le long du tronc, f vers l'avant
  // (orienté par le nez, ce qui évite toute hypothèse sur l'orientation du repère monde).
  const frame = (right, up) => {
    const r = right.clone().normalize();
    const u = up.clone().addScaledVector(r, -up.dot(r)).normalize();
    let f = new V().crossVectors(u, r).normalize();
    if (f.dot(J.nose.clone().sub(J.hd)) < 0) f.negate();
    return { r, u, f };
  };
  const trunk = J.ch.clone().sub(J.pv);
  J.pb = frame(J.hipr.clone().sub(J.hipl), trunk);
  J.cb = frame(J.sr.clone().sub(J.sl), trunk);
  J.gaze = J.nose.clone().sub(J.hd).normalize();
  return J;
}

// ---------- outils ----------
function placeCyl(o, r, a, b, k = 1) {
  const d = b.clone().sub(a), L = d.length();
  o.position.copy(a).addScaledVector(d, 0.5);
  o.scale.set(r, Math.max(L * k, 1e-4), r);
  if (L > 1e-6) o.quaternion.setFromUnitVectors(Y, d.normalize());
}
function orient(o, pos, basis, sx, sy, sz) {
  o.position.copy(pos);
  o.scale.set(sx, sy, sz);
  o.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(basis.r, basis.u, basis.f));
}
function mat(color, rough = 0.7, side = THREE.FrontSide) {
  return new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0, side });
}
function add(g, geo, m) { const o = new THREE.Mesh(geo, m); o.castShadow = true; g.add(o); return o; }
function setAlpha(mats, alpha) {
  for (const m of mats) { m.transparent = alpha < 1; m.opacity = alpha; m.depthWrite = alpha >= 1; }
}

// Main : boîte orientée poignet → (index + auriculaire)/2, paume ⟂ ; pouce.
function makeHand(g, m) {
  return { palm: add(g, BOX, m), thumb: add(g, BOX, m) };
}
function placeHand(h, J, s) {
  const w = J['w' + s], i = J['i' + s], p = J['pi' + s], t = J['th' + s];
  const tip = mid(i, p), dir = tip.clone().sub(w);
  const L = Math.max(0.06, Math.min(0.13, dir.length() * 1.25));
  dir.normalize();
  const across = i.clone().sub(p);
  across.addScaledVector(dir, -across.dot(dir)).normalize();
  const n = new V().crossVectors(dir, across).normalize();
  const basis = { r: across, u: dir, f: n };
  orient(h.palm, w.clone().addScaledVector(dir, L / 2), basis, 0.085, L, 0.03);
  const td = t.clone().sub(w);
  placeCyl(h.thumb, 1, w.clone().addScaledVector(td, 0.2), w.clone().add(td.multiplyScalar(1.15)));
  h.thumb.scale.x = h.thumb.scale.z = 0.022;
}
// Pied : boîte talon → orteils.
function placeFoot(o, J, s) {
  const h = J['h' + s], t = J['t' + s], a = J['a' + s];
  const dir = t.clone().sub(h);
  const L = Math.max(0.15, Math.min(0.3, dir.length() * 1.1));
  dir.normalize();
  const up = a.clone().sub(h); up.addScaledVector(dir, -up.dot(dir));
  if (up.lengthSq() < 1e-6) up.copy(Y);
  up.normalize();
  const r = new V().crossVectors(dir, up).normalize();
  orient(o, h.clone().addScaledVector(dir, L / 2).addScaledVector(up, 0.025), { r, u: up, f: dir }, 0.09, 0.05, L);
}

// ---------- 1. Filaire ----------
function filaire(g, col) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(BONES.length * 6), 3));
  const colors = new Float32Array(BONES.length * 6);
  BONES.forEach((b, i) => {
    const s = boneSide(b), c = s === 'L' ? col.left : s === 'R' ? col.right : col.center;
    colors.set([c.r, c.g, c.b, c.r, c.g, c.b], i * 6);
  });
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const lm = new THREE.LineBasicMaterial({ vertexColors: true });
  const lines = new THREE.LineSegments(geo, lm);
  g.add(lines);
  const jm = new THREE.MeshBasicMaterial({ color: col.left });
  const joints = new THREE.InstancedMesh(new THREE.SphereGeometry(0.022, 10, 8), jm, JOINTS.length);
  g.add(joints);
  const tmp = new THREE.Object3D();
  return (P, { alpha }) => {
    const pos = geo.getAttribute('position');
    BONES.forEach(([a, b], i) => {
      pos.setXYZ(i * 2, P[a * 3], P[a * 3 + 1], P[a * 3 + 2]);
      pos.setXYZ(i * 2 + 1, P[b * 3], P[b * 3 + 1], P[b * 3 + 2]);
    });
    pos.needsUpdate = true;
    geo.computeBoundingSphere();
    JOINTS.forEach((j, i) => {
      tmp.position.set(P[j * 3], P[j * 3 + 1], P[j * 3 + 2]);
      tmp.updateMatrix();
      joints.setMatrixAt(i, tmp.matrix);
    });
    joints.instanceMatrix.needsUpdate = true;
    setAlpha([lm, jm], alpha);
  };
}

// ---------- 2. Cylindres ----------
const SEG = [ // [a, b, rayon, côté]
  ['hipl', 'kl', 0.07, 'l'], ['kl', 'al', 0.052, 'l'], ['hipr', 'kr', 0.07, 'r'], ['kr', 'ar', 0.052, 'r'],
  ['sl', 'el', 0.047, 'l'], ['el', 'wl', 0.038, 'l'], ['sr', 'er', 0.047, 'r'], ['er', 'wr', 0.038, 'r'],
  ['hipl', 'hipr', 0.085, 'c'], ['sl', 'sr', 0.06, 'c'], ['ch', 'n', 0.045, 'c'],
];
function cylindres(g, col) {
  const m = { l: mat(col.left), r: mat(col.right), c: mat(col.center) };
  const segs = SEG.map(([a, b, r, s]) => ({ a, b, r, o: add(g, CYL, m[s]), ca: add(g, SPH, m[s]), cb: add(g, SPH, m[s]) }));
  const trunk = add(g, CYL, m.c), chest = add(g, SPH, m.c), pelvis = add(g, SPH, m.c);
  const head = add(g, SPH, m.c), nose = add(g, new THREE.ConeGeometry(0.028, 0.08, 12), m.c);
  const hands = { l: makeHand(g, m.l), r: makeHand(g, m.r) };
  const feet = { l: add(g, BOX, m.l), r: add(g, BOX, m.r) };
  return (P, { alpha }) => {
    const J = bodyFrame(P);
    for (const s of segs) {
      placeCyl(s.o, s.r, J[s.a], J[s.b]);
      s.ca.position.copy(J[s.a]); s.ca.scale.setScalar(s.r);
      s.cb.position.copy(J[s.b]); s.cb.scale.setScalar(s.r);
    }
    placeCyl(trunk, 0.1, J.pv, J.ch);
    orient(chest, J.ch.clone().addScaledVector(J.cb.u, -0.12), J.cb, 0.17, 0.16, 0.11);
    orient(pelvis, J.pv.clone().addScaledVector(J.pb.u, 0.03), J.pb, 0.16, 0.11, 0.11);
    head.position.copy(J.hd); head.scale.set(0.09, 0.11, 0.1);
    nose.position.copy(J.hd).addScaledVector(J.gaze, 0.11);
    nose.quaternion.setFromUnitVectors(Y, J.gaze);
    placeHand(hands.l, J, 'l'); placeHand(hands.r, J, 'r');
    placeFoot(feet.l, J, 'l'); placeFoot(feet.r, J, 'r');
    setAlpha(Object.values(m), alpha);
  };
}

// ---------- 3 et 4. Keikogi, hakama ----------
function ringPoints(c, axis, r, n, pleat) {
  const a = axis.clone().normalize();
  const t = Math.abs(a.y) < 0.9 ? new V(0, 1, 0) : new V(1, 0, 0);
  const u = new V().crossVectors(a, t).normalize(), w = new V().crossVectors(a, u);
  const pts = [];
  for (let i = 0; i < n; i++) {
    const th = (i / n) * Math.PI * 2;
    const rr = r * (1 + pleat * Math.sin(th * 9) ** 2); // plis
    pts.push(c.clone().addScaledVector(u, Math.cos(th) * rr).addScaledVector(w, Math.sin(th) * rr));
  }
  return pts;
}
function tubeGeometry(rings, n) {
  const g = new THREE.BufferGeometry();
  const idx = [];
  for (let j = 0; j < rings - 1; j++) for (let i = 0; i < n; i++) {
    const a = j * n + i, b = j * n + ((i + 1) % n), c = (j + 1) * n + i, d = (j + 1) * n + ((i + 1) % n);
    idx.push(a, c, b, b, c, d);
  }
  g.setIndex(idx);
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(rings * n * 3), 3));
  return g;
}

function dressed(g, col, withHakama) {
  const skin = mat('#e3bd9a', 0.75);
  const gi = mat(new THREE.Color('#f6f4ee').lerp(col.base, 0.1), 0.95); // blanc légèrement teinté
  const obi = mat(col.base, 0.6);
  const hkMat = mat('#1c1f2b', 0.85, THREE.DoubleSide);
  const mats = [skin, gi, obi, hkMat];
  const torso = add(g, CYL, gi), chest = add(g, SPH, gi), belly = add(g, SPH, gi);
  const collarL = add(g, CYL, gi), collarR = add(g, CYL, gi);
  const sleeves = ['l', 'r'].map((s) => ({ s, up: add(g, CYL, gi), cuff: add(g, CYL, gi), fore: add(g, CYL, skin), elbow: add(g, SPH, gi) }));
  const neck = add(g, CYL, skin), head = add(g, SPH, skin);
  const hands = { l: makeHand(g, skin), r: makeHand(g, skin) };
  const feet = { l: add(g, BOX, skin), r: add(g, BOX, skin) };
  const belt = add(g, new THREE.TorusGeometry(1, 0.22, 8, 28), obi);
  // Bas : pantalon (keikogi) ou hakama.
  const N = 48, RINGS = 4;
  const hk = withHakama ? { l: add(g, tubeGeometry(RINGS, N), hkMat), r: add(g, tubeGeometry(RINGS, N), hkMat), koshi: add(g, BOX, hkMat), himo: add(g, new THREE.TorusGeometry(1, 0.12, 6, 28), hkMat) } : null;
  const pants = withHakama ? null : ['l', 'r'].map((s) => ({ s, th: add(g, CYL, gi), sh: add(g, CYL, gi), kn: add(g, SPH, gi) }));
  return (P, { alpha }) => {
    const J = bodyFrame(P);
    placeCyl(torso, 0.135, J.pv.clone().addScaledVector(J.pb.u, -0.02), J.ch.clone().addScaledVector(J.cb.u, -0.06));
    orient(chest, J.ch.clone().addScaledVector(J.cb.u, -0.09), J.cb, 0.2, 0.12, 0.13);
    orient(belly, J.pv.clone().lerp(J.ch, 0.3), J.pb, 0.16, 0.14, 0.12);
    // Revers croisés (gauche sur droite).
    const throat = J.ch.clone().addScaledVector(J.cb.f, 0.07).addScaledVector(J.cb.u, 0.02);
    const crossL = J.pv.clone().lerp(J.ch, 0.45).addScaledVector(J.pb.f, 0.13).addScaledVector(J.pb.r, 0.05);
    placeCyl(collarL, 0.022, J.sl.clone().addScaledVector(J.cb.f, 0.05), crossL);
    placeCyl(collarR, 0.02, J.sr.clone().addScaledVector(J.cb.f, 0.05), throat.clone().lerp(crossL, 0.5).addScaledVector(J.pb.r, -0.08));
    for (const sl of sleeves) {
      const sh = J['s' + sl.s], el = J['e' + sl.s], wr = J['w' + sl.s];
      const cuffEnd = el.clone().lerp(wr, 0.55);
      placeCyl(sl.up, 0.065, sh, el);
      sl.elbow.position.copy(el); sl.elbow.scale.setScalar(0.068);
      placeCyl(sl.cuff, 0.072, el, cuffEnd);
      placeCyl(sl.fore, 0.034, cuffEnd, wr);
    }
    placeCyl(neck, 0.045, J.ch, J.n.clone().lerp(J.hd, 0.5));
    head.position.copy(J.hd); head.scale.set(0.092, 0.115, 0.1);
    placeHand(hands.l, J, 'l'); placeHand(hands.r, J, 'r');
    placeFoot(feet.l, J, 'l'); placeFoot(feet.r, J, 'r');
    // Ceinture (obi) à la couleur du pratiquant, à la taille.
    const waist = J.pv.clone().addScaledVector(J.pb.u, withHakama ? 0.14 : 0.08);
    belt.position.copy(waist);
    belt.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(J.pb.r, J.pb.f, J.pb.u));
    belt.scale.set(0.17, 0.13, 0.17);
    if (hk) {
      for (const s of ['l', 'r']) {
        const hip = J['hip' + s], knee = J['k' + s], ank = J['a' + s];
        const top = hip.clone().lerp(J.pv, 0.4).addScaledVector(J.pb.u, 0.12);
        const kneeAxis = knee.clone().sub(hip).normalize().add(ank.clone().sub(knee).normalize());
        const hem = ank.clone().addScaledVector(ank.clone().sub(knee).normalize(), 0.03);
        const rings = [
          ringPoints(top, J.pb.u, 0.15, N, 0),
          ringPoints(hip.clone().lerp(knee, 0.35), hip.clone().sub(knee), 0.165, N, 0.03),
          ringPoints(knee, kneeAxis, 0.18, N, 0.045),
          ringPoints(hem, ank.clone().sub(knee), 0.2, N, 0.055),
        ];
        const pos = hk[s].geometry.getAttribute('position');
        rings.flat().forEach((q, i) => pos.setXYZ(i, q.x, q.y, q.z));
        pos.needsUpdate = true;
        hk[s].geometry.computeVertexNormals();
        hk[s].geometry.computeBoundingSphere();
      }
      // Koshi-ita : plaque rigide au bas du dos.
      orient(hk.koshi, J.pv.clone().addScaledVector(J.pb.f, -0.12).addScaledVector(J.pb.u, 0.15), J.pb, 0.22, 0.13, 0.02);
      hk.himo.position.copy(waist);
      hk.himo.quaternion.copy(belt.quaternion);
      hk.himo.scale.set(0.16, 0.12, 0.165);
    } else {
      for (const pa of pants) {
        const hip = J['hip' + pa.s], knee = J['k' + pa.s], ank = J['a' + pa.s];
        placeCyl(pa.th, 0.08, hip, knee);
        pa.kn.position.copy(knee); pa.kn.scale.setScalar(0.072);
        placeCyl(pa.sh, 0.068, knee, ank.clone().lerp(knee, 0.08));
      }
    }
    setAlpha(mats, alpha);
  };
}

/** Crée l'habillage `id` pour un pratiquant de couleur `color` (THREE.Color). */
export function makeSkin(id, group, color) {
  const col = {
    base: color.clone(),
    left: color.clone(),
    right: color.clone().lerp(new THREE.Color('#ffffff'), 0.45),
    center: color.clone().multiplyScalar(0.8),
  };
  if (id === 'cylindres') return cylindres(group, col);
  if (id === 'keikogi') return dressed(group, col, false);
  if (id === 'hakama') return dressed(group, col, true);
  return filaire(group, col);
}
