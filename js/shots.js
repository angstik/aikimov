// Plans et cadence d'une vidéo locale.
//
// scanShots : parcourt une plage à pas fixe sur des vignettes 64×36, repère les changements de plan
// (saut de l'histogramme des couleurs et de la différence d'image) et signale les plans où la caméra
// bouge (le pourtour de l'image change alors que les pratiquants sont plutôt au centre).
// estimateFps : lit quelques images et mesure l'écart entre leurs horodatages.

const TW = 64, TH = 36;
let canvas = null, ctx = null;

function thumb(video) {
  if (!canvas) {
    canvas = document.createElement('canvas');
    canvas.width = TW; canvas.height = TH;
    ctx = canvas.getContext('2d', { willReadFrequently: true });
  }
  ctx.drawImage(video, 0, 0, TW, TH);
  return ctx.getImageData(0, 0, TW, TH).data.slice();
}

function compare(a, b) {
  const ha = new Float32Array(48), hb = new Float32Array(48);
  let diff = 0, border = 0, nb = 0;
  for (let y = 0; y < TH; y++) {
    for (let x = 0; x < TW; x++) {
      const i = (y * TW + x) * 4;
      for (let c = 0; c < 3; c++) { ha[c * 16 + (a[i + c] >> 4)]++; hb[c * 16 + (b[i + c] >> 4)]++; }
      const d = (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])) / 3;
      diff += d;
      if (x < TW * 0.12 || x >= TW * 0.88 || y < TH * 0.15) { border += d; nb++; }
    }
  }
  let hist = 0;
  for (let k = 0; k < 48; k++) hist += Math.abs(ha[k] - hb[k]);
  return { hist: hist / (3 * 2 * TW * TH), diff: diff / (TW * TH) / 255, border: border / nb / 255 };
}

function median(a) { const s = Float64Array.from(a).sort(); return s.length ? s[s.length >> 1] : 0; }

function seek(video, t) {
  return new Promise((resolve) => {
    const done = () => { video.removeEventListener('seeked', done); resolve(); };
    video.addEventListener('seeked', done);
    video.currentTime = t;
  });
}

export const CUT_SCORE = 0.2;      // seuil absolu du score de coupure
export const MOVING_BORDER = 0.02; // différence médiane du pourtour au-delà de laquelle la caméra est dite mobile

/** @returns {cuts:[s], shots:[{start, end, moving}], samples} */
export async function scanShots(video, { start, end, step = 0.1, onProgress, isCancelled } = {}) {
  const t0 = video.currentTime;
  video.pause();
  const samples = [];
  let prev = null;
  const n = Math.max(1, Math.round((end - start) / step));
  for (let i = 0; i <= n; i++) {
    if (isCancelled?.()) break;
    const t = Math.min(start + i * step, video.duration - 1e-3);
    await seek(video, t);
    const img = thumb(video);
    if (prev) samples.push({ t, ...compare(prev, img) });
    prev = img;
    if (i % 10 === 0) onProgress?.(i / n);
  }
  const score = samples.map((s) => 0.6 * s.hist + 1.2 * s.diff);
  const base = median(score);
  const found = [];
  samples.forEach((s, i) => {
    const sc = score[i];
    if (sc > Math.max(CUT_SCORE, 5 * base) && sc >= (score[i - 1] ?? 0) && sc >= (score[i + 1] ?? 0)) found.push(i);
  });
  // Affinage à l'image près par dichotomie entre le dernier échantillon de l'ancien plan et le premier du nouveau.
  const bounds = [{ end: start }];
  for (const i of found) {
    let ta = samples[i].t - step, tb = samples[i].t;
    await seek(video, ta); const ia = thumb(video);
    await seek(video, tb); const ib = thumb(video);
    for (let it = 0; it < 4; it++) {
      const tm = (ta + tb) / 2;
      await seek(video, tm);
      const im = thumb(video);
      if (compare(im, ia).diff < compare(im, ib).diff) ta = tm; else tb = tm;
    }
    bounds.push({ end: ta, next: tb });
  }
  const cuts = bounds.slice(1).map((b) => +((b.end + b.next) / 2).toFixed(3));
  const shots = [];
  for (let i = 0; i < bounds.length; i++) {
    const a = i === 0 ? start : bounds[i].next, b = i + 1 < bounds.length ? bounds[i + 1].end : end;
    const inside = samples.filter((s) => s.t > a + 1.5 * step && s.t < b);
    const moving = inside.length >= 3 && median(inside.map((s) => s.border)) > MOVING_BORDER;
    // Début arrondi au centième supérieur, fin au centième inférieur : la plage reste dans le plan.
    shots.push({ start: Math.ceil(a * 100) / 100, end: Math.floor(b * 100) / 100, moving });
  }
  await seek(video, t0);
  return { cuts, shots, samples };
}

const COMMON_FPS = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 90, 100, 119.88, 120, 240];

/** Cadence de la vidéo (images/s), ou null si le navigateur ne permet pas de la mesurer. */
export async function estimateFps(video) {
  if (!video.requestVideoFrameCallback) return null;
  const t0 = video.currentTime, muted = video.muted;
  video.muted = true;
  const times = [];
  await new Promise((resolve) => {
    let n = 0;
    const cb = (now, meta) => {
      times.push(meta.mediaTime);
      if (++n < 15) video.requestVideoFrameCallback(cb); else resolve();
    };
    video.requestVideoFrameCallback(cb);
    video.play().catch(resolve);
    setTimeout(resolve, 2000);
  });
  video.pause();
  video.muted = muted;
  await seek(video, t0);
  const d = [];
  for (let i = 1; i < times.length; i++) { const x = times[i] - times[i - 1]; if (x > 1e-3) d.push(x); }
  if (d.length < 5) return null;
  const fps = 1 / Math.min(...d.filter((x) => x <= 1.5 * median(d)));
  return COMMON_FPS.reduce((a, b) => (Math.abs(b - fps) < Math.abs(a - fps) ? b : a));
}
