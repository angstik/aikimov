// Analyse d'une vidéo YouTube sur ordinateur.
//
// La vidéo est lue dans le lecteur officiel intégré (API IFrame). Pour l'analyser, on capture
// l'onglet d'Aïkido lui-même (getDisplayMedia, « cet onglet »), restreint à la zone du lecteur
// (Region Capture si le navigateur la connaît, sinon découpe calculée). Chaque image est analysée
// puis aussitôt oubliée : rien de la vidéo n'est conservé, seulement l'interprétation (squelettes)
// et la référence de la source (adresse, instants, auteur).

import { getLandmarker, detectRegion } from './pose.js';

let apiPromise = null;
function loadApi() {
  apiPromise ||= new Promise((resolve, reject) => {
    if (window.YT?.Player) { resolve(window.YT); return; }
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { prev?.(); resolve(window.YT); };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => { apiPromise = null; reject(new Error('lecteur YouTube injoignable (connexion ?)')); };
    document.head.appendChild(s);
  });
  return apiPromise;
}

export function parseVideoId(text) {
  const raw = (text || '').trim();
  if (/^[\w-]{11}$/.test(raw)) return raw;
  try {
    const u = new URL(raw);
    if (/(^|\.)youtu\.be$/.test(u.hostname)) return u.pathname.slice(1).split('/')[0] || null;
    if (u.searchParams.get('v')) return u.searchParams.get('v');
    const m = u.pathname.match(/\/(embed|shorts|live|v)\/([\w-]{11})/);
    if (m) return m[2];
  } catch { /* pas une adresse */ }
  return null;
}

export function captureSupported() {
  return !!navigator.mediaDevices?.getDisplayMedia && !matchMedia('(pointer: coarse)').matches;
}

// Lecteur YouTube présenté comme un élément vidéo (currentTime, duration, play, pause, événements).
export class YouTubeMedia extends EventTarget {
  constructor(box, videoId) {
    super();
    this.box = box;
    this.videoId = videoId;
    this.isYouTube = true;
    this.src = `youtube:${videoId}`;
    this._rate = 1;
  }

  async load() {
    const YT = await loadApi();
    const host = document.createElement('div');
    this.box.replaceChildren(host);
    await new Promise((resolve, reject) => {
      this.player = new YT.Player(host, {
        videoId: this.videoId,
        host: 'https://www.youtube-nocookie.com',
        width: '100%', height: '100%',
        playerVars: { playsinline: 1, rel: 0, controls: 1 },
        events: {
          onReady: () => resolve(),
          onError: (e) => reject(new Error(e.data === 101 || e.data === 150
            ? 'l’auteur n’autorise pas la lecture de cette vidéo hors de YouTube'
            : `lecteur YouTube, erreur ${e.data}`)),
          onStateChange: (e) => this._onState(e.data),
        },
      });
    });
    return this;
  }

  _onState(s) {
    if (s === 1) this.dispatchEvent(new Event('play'));
    if (s === 2 || s === 0) this.dispatchEvent(new Event('pause'));
    this.dispatchEvent(new CustomEvent('ytstate', { detail: s }));
  }

  get currentTime() { return this.player?.getCurrentTime?.() || 0; }
  set currentTime(t) {
    this.player?.seekTo(Math.max(0, t), true);
    setTimeout(() => this.dispatchEvent(new Event('seeked')), 250);
  }
  get duration() { return this.player?.getDuration?.() || 0; }
  get state() { return this.player?.getPlayerState?.(); }
  get paused() { const s = this.state; return s !== 1 && s !== 3; }
  play() { this.player?.playVideo(); return Promise.resolve(); }
  pause() { this.player?.pauseVideo(); }
  get playbackRate() { return this._rate; }
  set playbackRate(r) { this._rate = r; this.player?.setPlaybackRate(r); }
  destroy() { try { this.player?.destroy(); } catch { /* déjà détruit */ } this.box.replaceChildren(); }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Capture et analyse la lecture de `start` à `end` (secondes de la vidéo).
 * @returns {width, height, fps, frames:[{t, detections}], stats}
 */
export async function captureYouTube(media, { start, end, fps, rate = 0.5, modelOptions, onProgress, isCancelled, beforeCapture, log }) {
  if (!navigator.mediaDevices?.getDisplayMedia) throw new Error('capture d’écran non disponible dans ce navigateur (utilisez Chrome ou Edge sur ordinateur)');
  const lm = await getLandmarker(modelOptions, log);
  log?.('Dans la fenêtre de partage, choisissez « cet onglet » (Aïkido), puis Partager.');
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: { ideal: 60 } }, audio: false,
    preferCurrentTab: true, selfBrowserSurface: 'include', surfaceSwitching: 'exclude',
  });
  const track = stream.getVideoTracks()[0];
  const surface = track.getSettings?.().displaySurface;
  let cropped = false;
  try {
    if (window.CropTarget && track.cropTo) { await track.cropTo(await window.CropTarget.fromElement(media.box)); cropped = true; }
  } catch { /* découpe calculée ci-dessous */ }
  const cap = document.createElement('video');
  cap.muted = true; cap.playsInline = true; cap.srcObject = stream;
  await cap.play();
  await sleep(300);

  const region = () => {
    if (cropped) return [0, 0, cap.videoWidth, cap.videoHeight];
    const r = media.box.getBoundingClientRect();
    const kx = cap.videoWidth / window.innerWidth, ky = cap.videoHeight / window.innerHeight;
    return [r.left * kx, r.top * ky, r.width * kx, r.height * ky];
  };

  media.box.scrollIntoView({ block: 'center' }); // la zone capturée doit être entièrement visible
  beforeCapture?.();
  const frames = [];
  let anchor = null;
  const onState = (e) => { anchor = e.detail === 1 ? { v: media.currentTime, t: performance.now() } : null; };
  media.addEventListener('ytstate', onState);
  media.playbackRate = rate;
  media.currentTime = start;
  await sleep(500);
  media.play();
  const t0 = performance.now();

  try {
    await new Promise((resolve) => {
      let stop = false;
      const finish = () => { if (!stop) { stop = true; resolve(); } };
      track.addEventListener('ended', finish, { once: true });
      const step = () => {
        if (stop) return;
        if (isCancelled?.()) { finish(); return; }
        if (anchor && cap.videoWidth) {
          const vt = anchor.v + ((performance.now() - anchor.t) / 1000) * rate;
          if (vt >= end) { finish(); return; }
          const [sx, sy, sw, sh] = region();
          if (sw > 16 && sh > 16) {
            const detections = detectRegion(lm, cap, sx, sy, sw, sh);
            frames.push({ t: vt, detections, w: sw, h: sh });
            onProgress?.(Math.max(0, Math.min(1, (vt - start) / (end - start))), frames.length / ((performance.now() - t0) / 1000));
          }
        }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  } finally {
    media.removeEventListener('ytstate', onState);
    media.pause();
    stream.getTracks().forEach((t) => t.stop());
    cap.srcObject = null;
  }
  if (!frames.length) return { width: 0, height: 0, fps, frames: [], stats: { captured: 0 } };

  // Grille régulière à la fréquence choisie : image capturée la plus proche, sinon trou (interpolé plus loin).
  frames.sort((a, b) => a.t - b.t);
  const W = Math.round(frames[0].w), H = Math.round(frames[0].h);
  for (const f of frames) {
    if (Math.abs(f.w - W) < 1 && Math.abs(f.h - H) < 1) continue;
    const kx = W / f.w, ky = H / f.h;
    for (const d of f.detections) for (let j = 0; j < d.img.length; j += 3) { d.img[j] *= kx; d.img[j + 1] *= ky; }
  }
  const step = 1 / fps, last = Math.min(end, frames.at(-1).t);
  const grid = [];
  let j = 0, holes = 0;
  for (let n = 0; start + n * step <= last + 1e-9; n++) {
    const t = start + n * step;
    while (j + 1 < frames.length && Math.abs(frames[j + 1].t - t) <= Math.abs(frames[j].t - t)) j++;
    const ok = Math.abs(frames[j].t - t) <= 0.75 * step;
    if (!ok) holes++;
    grid.push({ t: +t.toFixed(4), detections: ok ? frames[j].detections : [] });
  }
  return {
    width: W, height: H, fps, frames: grid,
    stats: { captured: frames.length, holes, cropped, surface, videoHz: frames.length / Math.max(1e-6, last - start) },
  };
}
