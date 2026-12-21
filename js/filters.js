// Traitements temporels hors ligne (zéro déphasage) sur des séries pouvant contenir des NaN.

// Interpolation linéaire des trous de longueur <= maxGap ; les trous plus longs restent NaN.
export function fillGaps(series, maxGap) {
  const n = series.length;
  const out = Float64Array.from(series);
  let i = 0;
  while (i < n) {
    if (!Number.isNaN(out[i])) { i++; continue; }
    let j = i;
    while (j < n && Number.isNaN(out[j])) j++;
    const gap = j - i;
    if (i > 0 && j < n && gap <= maxGap) {
      const a = out[i - 1], b = out[j];
      for (let k = i; k < j; k++) out[k] = a + (b - a) * (k - i + 1) / (gap + 1);
    }
    i = j;
  }
  return out;
}

// Comblement des trous de longueur <= maxGap par une cubique d'Hermite : aux deux bords du trou, la
// courbe garde la vitesse mesurée (moyenne sur 3 images). Pour qu'une vitesse prolongée sur un long trou
// n'envoie pas la courbe au loin, chaque tangente est bornée à max(2 × écart entre les bords,
// vMax × durée du trou). Séries en mètres ; vMax en m/s, dt en s.
export function fillGapsHermite(series, maxGap, dt = 1 / 30, vMax = 1.5) {
  const n = series.length;
  const src = Float64Array.from(series);
  const out = Float64Array.from(series);
  const velocity = (i, dir) => { // dir = −1 : données du passé, +1 : données du futur ; unités / image
    let acc = 0, m = 0;
    for (let k = 1; k <= 3; k++) {
      const j = i + dir * k;
      if (j < 0 || j >= n || Number.isNaN(src[j])) break;
      acc += dir * (src[j] - src[i]) / k;
      m++;
    }
    return m ? acc / m : 0;
  };
  let i = 0;
  while (i < n) {
    if (!Number.isNaN(src[i])) { i++; continue; }
    let j = i;
    while (j < n && Number.isNaN(src[j])) j++;
    const gap = j - i;
    if (i > 0 && j < n && gap <= maxGap) {
      const a = src[i - 1], b = src[j], L = gap + 1;
      const lim = Math.max(2 * Math.abs(b - a), vMax * L * dt);
      const clamp = (x) => Math.max(-lim, Math.min(lim, x));
      const ma = clamp(velocity(i - 1, -1) * L), mb = clamp(velocity(j, 1) * L);
      for (let k = i; k < j; k++) {
        const u = (k - i + 1) / L, u2 = u * u, u3 = u2 * u;
        out[k] = (2 * u3 - 3 * u2 + 1) * a + (u3 - 2 * u2 + u) * ma + (-2 * u3 + 3 * u2) * b + (u3 - u2) * mb;
      }
    }
    i = j;
  }
  return out;
}

// Lissage gaussien normalisé : ignore les NaN, conserve NaN là où il n'y a pas de donnée.
export function gaussianSmooth(series, sigma, weights = null) {
  const n = series.length;
  if (!(sigma > 0)) return Float64Array.from(series);
  const r = Math.ceil(3 * sigma);
  const kernel = new Float64Array(2 * r + 1);
  for (let k = -r; k <= r; k++) kernel[k + r] = Math.exp(-(k * k) / (2 * sigma * sigma));
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    if (Number.isNaN(series[i])) { out[i] = NaN; continue; }
    let s = 0, w = 0;
    for (let k = -r; k <= r; k++) {
      const j = i + k;
      if (j < 0 || j >= n) continue;
      const v = series[j];
      if (Number.isNaN(v)) continue;
      const wk = kernel[k + r] * (weights ? weights[j] : 1);
      s += wk * v; w += wk;
    }
    out[i] = w > 0 ? s / w : series[i];
  }
  return out;
}

// Dérivée centrée (unités / s).
export function derivative(series, dt) {
  const n = series.length;
  const out = new Float64Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    const a = i > 0 ? series[i - 1] : NaN;
    const b = i < n - 1 ? series[i + 1] : NaN;
    if (!Number.isNaN(a) && !Number.isNaN(b)) out[i] = (b - a) / (2 * dt);
    else if (!Number.isNaN(b) && !Number.isNaN(series[i])) out[i] = (b - series[i]) / dt;
    else if (!Number.isNaN(a) && !Number.isNaN(series[i])) out[i] = (series[i] - a) / dt;
  }
  return out;
}
