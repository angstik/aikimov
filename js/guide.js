// Exploitation de la technique annoncée : rôles, déroulé (phases), contrôles et comblement guidé.

import { LM, N_LANDMARKS } from './skeleton.js';
import { ATTACKS, TECHNIQUES, FORMS, byId, gripMatches } from './catalog.js';
import { fillGapsHermite } from './filters.js';

const pelvis = (J) => [0, 1, 2].map((d) => (J[LM.L_HIP * 3 + d] + J[LM.R_HIP * 3 + d]) / 2);
const median = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[s.length >> 1] : NaN; };

function comHeights(metrics, k) {
  return metrics.persons[k].perFrame.map((pf) => (pf ? pf.com[1] : NaN));
}

/** Rôle déduit du mouvement : uke est celui qui descend le plus bas (chute ou immobilisation). */
export function inferUke(metrics) {
  const lows = [0, 1].map((k) => {
    const h = comHeights(metrics, k).filter((x) => !Number.isNaN(x)).sort((a, b) => a - b);
    return h.length ? h[Math.floor(h.length * 0.05)] : NaN;
  });
  if (lows.some(Number.isNaN) || Math.abs(lows[0] - lows[1]) < 0.2) return { k: null, lows };
  return { k: lows[0] < lows[1] ? 0 : 1, lows };
}

/**
 * Déroulé : approche, contact et technique, projection ou immobilisation, relevé.
 * @returns [{type, label, i0, i1}]
 */
export function phases({ metrics, grips, roles, technique, fps }) {
  const n = metrics.persons[0].perFrame.length;
  const uke = roles.indexOf('uke');
  const h = comHeights(metrics, uke);
  const valid = h.map((x, i) => [x, i]).filter(([x]) => !Number.isNaN(x));
  if (valid.length < 5) return [];
  const h0 = median(valid.slice(0, Math.max(5, Math.round(0.4 * fps))).map(([x]) => x));
  // Contact : première saisie, sinon CoM à moins de 0,9 m.
  let c = grips?.events?.length ? Math.min(...grips.events.map((e) => e.i0)) : -1;
  if (c < 0) {
    for (let i = 0; i < n; i++) {
      const a = metrics.persons[0].perFrame[i], b = metrics.persons[1].perFrame[i];
      if (a && b && Math.hypot(a.com[0] - b.com[0], a.com[2] - b.com[2]) < 0.9) { c = i; break; }
    }
  }
  if (c < 0) c = 0;
  let d = -1;
  for (let i = c; i < n; i++) if (h[i] < 0.65 * h0) { d = i; break; }
  const fam = byId(TECHNIQUES, technique)?.family;
  const segs = [];
  if (c > 0) segs.push({ type: 'approche', label: 'Approche', i0: 0, i1: c - 1 });
  if (d < 0) { segs.push({ type: 'technique', label: 'Contact et technique', i0: c, i1: n - 1 }); return segs; }
  if (d > c) segs.push({ type: 'technique', label: 'Contact et technique', i0: c, i1: d - 1 });
  // Fin de la descente : minimum de hauteur d'uke ; relevé si uke remonte au-dessus de 0,65 h0.
  let up = -1;
  for (let i = d + 1; i < n; i++) if (h[i] > 0.65 * h0) { up = i; break; }
  const end = up < 0 ? n - 1 : up - 1;
  const isOsae = fam === 'osae' || (!fam && up < 0);
  segs.push({ type: isOsae ? 'osae' : 'nage', label: isOsae ? 'Descente et immobilisation' : 'Projection et chute', i0: d, i1: end });
  if (up >= 0) segs.push({ type: 'zanshin', label: 'Relevé', i0: up, i1: n - 1 });
  return segs;
}

// Orientation finale d'uke : face au sol (ventre) ou sur le dos, d'après la normale avant du thorax.
function facing(J) {
  const sh = [0, 1, 2].map((d) => J[LM.R_SHOULDER * 3 + d] - J[LM.L_SHOULDER * 3 + d]);
  const tr = [0, 1, 2].map((d) => (J[LM.L_SHOULDER * 3 + d] + J[LM.R_SHOULDER * 3 + d] - J[LM.L_HIP * 3 + d] - J[LM.R_HIP * 3 + d]) / 2);
  let f = [tr[1] * sh[2] - tr[2] * sh[1], tr[2] * sh[0] - tr[0] * sh[2], tr[0] * sh[1] - tr[1] * sh[0]];
  const hd = [0, 1, 2].map((d) => (J[LM.L_EAR * 3 + d] + J[LM.R_EAR * 3 + d]) / 2);
  const nose = [0, 1, 2].map((d) => J[LM.NOSE * 3 + d] - hd[d]);
  if (f[0] * nose[0] + f[1] * nose[1] + f[2] * nose[2] < 0) f = f.map((x) => -x);
  const nf = Math.hypot(...f) || 1, nt = Math.hypot(...tr) || 1;
  return { down: -f[1] / nf, lying: 1 - Math.abs(tr[1] / nt) };
}

const HAND = { G: 'gauche', D: 'droite' };
function describe(e, names) { return `${names[e.k]}, main ${HAND[e.hand]} → ${e.target}`; }

/** Contrôles de cohérence avec l'attaque et la technique annoncées. */
export function checks({ frames, metrics, grips, roles, names, attack, technique, segs, fps }) {
  const out = [];
  const inf = inferUke(metrics);
  const uke = roles.indexOf('uke');
  if (inf.k == null) out.push({ status: 'na', text: 'Rôles : aucun des deux pratiquants ne descend nettement plus bas que l’autre, pas de contrôle possible.' });
  else if (inf.k === uke) out.push({ status: 'ok', text: `Rôles : ${names[uke]} descend le plus bas (${(inf.lows[uke] * 100).toFixed(0)} cm contre ${(inf.lows[1 - uke] * 100).toFixed(0)} cm), cohérent avec uke.` });
  else out.push({ status: 'warn', fix: 'roles', text: `Rôles : c’est ${names[inf.k]} qui descend le plus bas (${(inf.lows[inf.k] * 100).toFixed(0)} cm) ; uke est sans doute de l’autre côté au départ.` });

  const ev = grips?.events || [];
  const A = byId(ATTACKS, attack);
  if (A) {
    const first = ev.length ? Math.min(...ev.map((e) => e.i0)) : -1;
    // Premier contact : saisies commencées dans la seconde qui suit la toute première.
    const early = ev.filter((e) => e.i0 <= first + Math.round(fps));
    const missing = A.first.filter((x) => !early.some((e) => gripMatches(x, e, roles)));
    if (!ev.length) out.push({ status: 'na', text: `Attaque ${A.label} : aucune saisie détectée.` });
    else if (!missing.length) out.push({ status: 'ok', text: `Attaque ${A.label} : premier contact conforme (${early.filter((e) => A.first.some((x) => gripMatches(x, e, roles))).map((e) => describe(e, names)).join(' ; ')}).` });
    else out.push({ status: 'warn', text: `Attaque ${A.label} : premier contact attendu — ${A.note} — non retrouvé ; observé : ${early.map((e) => `${describe(e, names)} de ${names[1 - e.k]}`).join(' ; ')}.` });
  }
  const T = byId(TECHNIQUES, technique);
  if (T) {
    const tori = roles.indexOf('tori');
    const byTori = ev.filter((e) => e.k === tori);
    if (T.grips.length) {
      const found = T.grips.map((alts) => byTori.find((e) => alts.some((p) => p.split('|').some((q) => e.target.startsWith(q)))));
      const hands = new Set(found.filter(Boolean).map((e) => e.hand));
      const okAll = found.every(Boolean) && (T.grips.length < 2 || hands.size >= 2);
      out.push({ status: okAll ? 'ok' : found.some(Boolean) ? 'warn' : 'na', text: `${T.label} : saisies de tori attendues — ${T.note.split(' ; ')[0]} — ${okAll ? 'retrouvées' : found.some(Boolean) ? 'en partie retrouvées' : 'non retrouvées'}${found.some(Boolean) ? ` (${found.filter(Boolean).map((e) => `main ${HAND[e.hand]} → ${e.target}`).join(' ; ')})` : ''}.` });
    }
    const last = segs?.[segs.length - 1];
    const fin = segs?.find((s) => s.type === 'osae' || s.type === 'nage');
    if (!fin) out.push({ status: 'warn', text: `${T.label} : uke ne descend pas sous 65 % de sa hauteur de départ dans la plage analysée.` });
    else if (T.family === 'osae') {
      // Orientation d'uke sur le dernier quart de l'immobilisation.
      const ids = []; for (let i = Math.round(fin.i1 - 0.25 * (fin.i1 - fin.i0)); i <= fin.i1; i++) if (frames[i]?.[uke]) ids.push(i);
      const f = ids.map((i) => facing(frames[i][uke].joints));
      const down = median(f.map((x) => x.down)), lying = median(f.map((x) => x.lying));
      const ok = lying > 0.6 && down > 0.3;
      out.push({ status: ok ? 'ok' : 'warn', text: `${T.label} : en fin d’immobilisation, uke est ${lying > 0.6 ? (down > 0.3 ? 'allongé face au sol' : down < -0.3 ? 'allongé sur le dos' : 'allongé sur le côté') : 'encore redressé'} (attendu : face au sol).` });
    } else {
      out.push({ status: 'ok', text: `${T.label} : chute d’uke observée (${last?.type === 'zanshin' ? 'puis relevé' : 'jusqu’à la fin de la plage'}).` });
    }
  }
  return out;
}

/**
 * Comblement guidé : pendant une occultation où uke tourne autour de tori (forme ura, shihō nage,
 * irimi nage), sa position est interpolée en coordonnées polaires autour du bassin de tori
 * (distance et angle, vitesses conservées aux bords) au lieu d'une courbe indépendante en x et z.
 * La posture (positions relatives au bassin) reste celle du comblement général.
 * @returns nombre d'images recalculées
 */
export function orbitFill(frames, uke, fps) {
  const tori = 1 - uke, n = frames.length, dt = 1 / fps;
  let changed = 0;
  let i = 1;
  while (i < n) {
    const p = frames[i][uke];
    if (!(p && p.detected === false && frames[i - 1][uke]?.detected !== false)) { i++; continue; }
    let j = i;
    while (j < n && frames[j][uke] && frames[j][uke].detected === false) j++;
    const ok = j < n && frames[j][uke] && frames[i - 1][uke];
    let toriOk = ok;
    for (let m = i - 1; toriOk && m <= j; m++) toriOk = !!frames[m][tori];
    if (toriOk && j - i >= 3) {
      const polar = [];
      for (let m = Math.max(0, i - 4); m <= Math.min(n - 1, j + 3); m++) {
        const u = frames[m][uke], t = frames[m][tori];
        if (!u || !t) { polar.push(null); continue; }
        const pu = pelvis(u.joints), pt = pelvis(t.joints);
        polar.push({ m, r: Math.hypot(pu[0] - pt[0], pu[2] - pt[2]), a: Math.atan2(pu[2] - pt[2], pu[0] - pt[0]), det: u.detected !== false });
      }
      // Angle déroulé ; dans le trou, sens de rotation pris sur la vitesse angulaire au bord gauche.
      const seq = polar.filter(Boolean);
      for (let s = 1; s < seq.length; s++) {
        while (seq[s].a - seq[s - 1].a > Math.PI) seq[s].a -= 2 * Math.PI;
        while (seq[s].a - seq[s - 1].a < -Math.PI) seq[s].a += 2 * Math.PI;
      }
      const R = seq.map((s) => (s.det ? s.r : NaN)), Aa = seq.map((s) => (s.det ? s.a : NaN));
      const left = seq.filter((s) => s.det && s.m < i), right = seq.find((s) => s.det && s.m >= j);
      const edge = left[left.length - 1];
      // En dessous de 30 cm entre les bassins, l'angle n'a pas de sens (et deux bassins ne peuvent
      // être si proches : erreur de profondeur) : on laisse le comblement général.
      if (left.length < 2 || !right || edge.r < 0.3 || right.r < 0.3) { i = j; continue; }
      // Sens de rotation pris sur la vitesse angulaire au bord gauche ; on retient le plus petit
      // angle dans ce sens (jamais de tour complet ajouté).
      const w0 = (edge.a - left[0].a) / (edge.m - left[0].m);
      let delta = right.a - edge.a;
      while (delta > Math.PI) delta -= 2 * Math.PI;
      while (delta < -Math.PI) delta += 2 * Math.PI;
      if (w0 > 0 && delta < 0) delta += 2 * Math.PI;
      if (w0 < 0 && delta > 0) delta -= 2 * Math.PI;
      const shift = edge.a + delta - right.a;
      for (let s = seq.indexOf(right); s < seq.length; s++) { seq[s].a += shift; Aa[s] += shift; }
      const rf = fillGapsHermite(R, j - i + 1, dt, 1.5), af = fillGapsHermite(Aa, j - i + 1, dt, 4);
      seq.forEach((s, q) => {
        if (s.det || s.m < i || s.m >= j) return;
        const t = frames[s.m][tori], u = frames[s.m][uke];
        const pt = pelvis(t.joints), pu = pelvis(u.joints);
        const nx = pt[0] + rf[q] * Math.cos(af[q]), nz = pt[2] + rf[q] * Math.sin(af[q]);
        if (!Number.isFinite(nx) || !Number.isFinite(nz)) return;
        const J = Float32Array.from(u.joints);
        for (let k = 0; k < N_LANDMARKS; k++) { J[k * 3] += nx - pu[0]; J[k * 3 + 2] += nz - pu[2]; }
        frames[s.m][uke] = { ...u, joints: J, guided: true };
        changed++;
      });
    }
    i = j;
  }
  return changed;
}

export function wantsOrbit(technique, form) {
  return !!(byId(TECHNIQUES, technique)?.orbit || byId(FORMS, form)?.orbit);
}
