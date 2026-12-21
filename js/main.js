import { extractPoses } from './pose.js';
import { assignIdentities, swapFrom, identityRisks } from './tracker.js';
import { reconstruct } from './reconstruct.js';
import { computeMetrics, METRICS, PAIR_METRICS } from './biomech.js';
import { drawOverlay } from './overlay.js';
import { Scene3D } from './scene3d.js';
import { ChartPanel } from './charts.js';
import * as library from './library.js';
import { initShell } from './shell.js';
import { solveSequence } from './solver.js';
import { YouTubeMedia, parseVideoId, captureYouTube, captureSupported } from './youtube.js';
import { scanShots, estimateFps } from './shots.js';
import { estimateHfov } from './camera.js';
import { computeGrips } from './grips.js';
import { readMp4Tags } from './mp4meta.js';
import { POSITIONS, ATTACKS, TECHNIQUES, FORMS } from './catalog.js';
import { phases, checks, orbitFill, wantsOrbit } from './guide.js';

const $ = (id) => document.getElementById(id);
const video = $('video');
// Source de lecture courante : l'élément vidéo, ou le lecteur YouTube intégré (même interface).
let media = video;
const overlay = $('overlay');
const octx = overlay.getContext('2d');

const state = {
  fileName: '',
  extraction: null, // {width, height, fps, frames:[{t, detections}]}
  assigned: null,   // [[A|null, B|null]]
  recon: null,
  metrics: null,
  times: null,
  current: 0,
  cancel: false,
  busy: false,
  libraryId: null,      // entrée de bibliothèque de la vidéo courante
  pendingKeep: null,    // fichier à ajouter à la bibliothèque une fois les métadonnées lues
  pendingAnalysis: null, // analyse à restaurer une fois la vidéo chargée
};
const isTouch = matchMedia('(pointer: coarse)').matches;

const DEFAULT_METRICS = ['comY', 'margin', 'comDist', 'bearingBA', 'trunkTilt', 'kneeL', 'kneeR', 'pelvisYawRate'];
let selectedMetrics = new Set(DEFAULT_METRICS);
try {
  const saved = JSON.parse(localStorage.getItem('aiki.metrics') || 'null');
  if (Array.isArray(saved) && saved.length) selectedMetrics = new Set(saved);
} catch { /* stockage indisponible */ }

// ---------- thème ----------
function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
function colors() { return [cssVar('--series-a'), cssVar('--series-b')]; }
function applyTheme() {
  scene.setColors(colors(), cssVar('--text-primary'));
  scene.setTheme({ grid: cssVar('--grid-3d'), gridMinor: cssVar('--grid-3d-minor') });
  if (state.metrics) buildCharts();
  render();
}
$('themeBtn').addEventListener('click', () => {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  try { localStorage.setItem('aiki.theme', root.dataset.theme); } catch { /* ignore */ }
  applyTheme();
});
try {
  const t = localStorage.getItem('aiki.theme');
  if (t) document.documentElement.dataset.theme = t;
} catch { /* ignore */ }
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

// ---------- vues ----------
const scene = new Scene3D($('view3d'));
const charts = new ChartPanel($('charts'), { onSeek: (t) => { media.currentTime = t; } });

document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
  scene.setView(b.dataset.view);
  $('follow').checked = scene.follow;
  document.querySelectorAll('[data-view]').forEach((x) => x.classList.toggle('active', x === b));
}));
$('follow').addEventListener('change', (e) => { scene.follow = e.target.checked; });

// ---------- rôles et technique ----------
function fillSelect(id, list, none) {
  const el = $(id);
  el.innerHTML = '';
  if (none) el.append(new Option(none, ''));
  for (const x of list) el.append(new Option(x.label, x.id));
}
fillSelect('position', POSITIONS);
fillSelect('attack', ATTACKS, 'Non précisée');
fillSelect('technique', TECHNIQUES, 'Non précisée');
fillSelect('form', FORMS, 'Non précisée');
function roles() { return $('roleLeft').value === 'uke' ? ['uke', 'tori'] : ['tori', 'uke']; }
const ROLE_NAME = { tori: 'Tori', uke: 'Uke' };
function setRoles(left, { rename = true } = {}) {
  $('roleLeft').value = left;
  document.querySelectorAll('[data-roles]').forEach((b) => b.classList.toggle('active', b.dataset.roles === left));
  if (rename) {
    // Les noms suivent les rôles tant qu'ils n'ont pas été personnalisés.
    const r = roles();
    ['nameA', 'nameB'].forEach((id, k) => { if (!$(id).value || /^(tori|uke)$/i.test($(id).value)) $(id).value = ROLE_NAME[r[k]]; });
    $('legendA').textContent = names()[0];
    $('legendB').textContent = names()[1];
  }
}
document.querySelectorAll('[data-roles]').forEach((b) => b.addEventListener('click', () => {
  setRoles(b.dataset.roles);
  if (state.assigned) { recompute(); persistAnalysis(); }
}));
setRoles('tori', { rename: false });

// Rendu 3D : filaire, cylindres, keikogi, hakama (mémorisé).
function setSkin(id) {
  scene.setSkin(id);
  document.querySelectorAll('[data-skin]').forEach((b) => b.classList.toggle('active', b.dataset.skin === id));
  try { localStorage.setItem('aiki.skin', id); } catch { /* stockage indisponible */ }
}
document.querySelectorAll('[data-skin]').forEach((b) => b.addEventListener('click', () => setSkin(b.dataset.skin)));
{
  let saved = 'cylindres';
  try { saved = localStorage.getItem('aiki.skin') || saved; } catch { /* idem */ }
  setSkin(saved);
}

function setStatus(msg) { $('status').textContent = msg; }
function names() { return [$('nameA').value || 'A', $('nameB').value || 'B']; }

// ---------- chargement vidéo ----------
const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|3gp)$/i;

// Certaines galeries mobiles ne renseignent pas le type MIME : on accepte aussi par extension.
function loadVideoFile(file, { libraryId = null, analysis = null } = {}) {
  if (!file || !((file.type || '').startsWith('video/') || VIDEO_EXT.test(file.name || ''))) {
    setStatus('Fichier non vidéo.');
    return;
  }
  leaveYouTube();
  state.source = null;
  state.fileName = file.name || 'video';
  state.libraryId = libraryId;
  state.pendingKeep = libraryId ? null : file;
  state.pendingAnalysis = analysis;
  if (video.src.startsWith('blob:')) URL.revokeObjectURL(video.src);
  video.src = URL.createObjectURL(file);
  video.load();
  // Adresse d'origine écrite dans les métadonnées MP4 (champs comment / description).
  $('videoSrcInfo').textContent = '';
  readMp4Tags(file).then((m) => {
    if (state.fileName !== (file.name || 'video')) return;
    state.videoMeta = m;
    if (m.url) {
      state.source = { ...(state.source || {}), type: 'file', fileName: file.name, url: m.url, youtubeId: m.youtubeId };
      const a = document.createElement('a');
      a.href = m.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = m.youtubeId ? `YouTube ${m.youtubeId}` : m.url;
      $('videoSrcInfo').replaceChildren('Origine : ', a);
    }
  });
}
for (const id of ['fileInput', 'captureInput']) {
  $(id).addEventListener('change', (e) => {
    loadVideoFile(e.target.files[0]);
    e.target.value = '';
  });
}

// Vidéo par adresse : téléchargée en mémoire (le serveur doit autoriser CORS).
$('urlBtn').addEventListener('click', async () => {
  const url = prompt('Adresse directe d\'un fichier vidéo (.mp4, .webm…) :');
  if (!url) return;
  if (/(^|\.)(youtube\.com|youtu\.be)\//i.test(url.replace(/^https?:\/\//, ''))) {
    setStatus('YouTube ne fournit pas de fichier vidéo lisible par une page web (flux protégé, pas de CORS). '
      + 'Téléchargez la vidéo à part (si vous en avez le droit), puis ouvrez le fichier ici.');
    return;
  }
  try {
    setStatus('Téléchargement de la vidéo…');
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'video.mp4');
    loadVideoFile(new File([blob], name, { type: blob.type || 'video/mp4' }));
  } catch (err) {
    setStatus(`Téléchargement impossible (${err.message}). Le serveur doit autoriser l'accès (CORS) ; sinon, téléchargez le fichier puis ouvrez-le.`);
  }
});
const stage = $('stage');
stage.addEventListener('dragover', (e) => { e.preventDefault(); stage.classList.add('dragover'); });
stage.addEventListener('dragleave', () => stage.classList.remove('dragover'));
stage.addEventListener('drop', (e) => {
  e.preventDefault();
  stage.classList.remove('dragover');
  loadVideoFile(e.dataTransfer.files[0]);
});

// Certains WebM (MediaRecorder) n'indiquent pas leur durée : on la force en cherchant la fin.
async function ensureDuration() {
  if (Number.isFinite(video.duration)) return;
  await new Promise((resolve) => {
    video.addEventListener('durationchange', function onChange() {
      if (!Number.isFinite(video.duration)) return;
      video.removeEventListener('durationchange', onChange);
      resolve();
    });
    video.currentTime = 1e9;
  });
  video.currentTime = 0;
}

video.addEventListener('loadedmetadata', async () => {
  await ensureDuration();
  $('dropHint').hidden = true;
  stage.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
  overlay.width = video.videoWidth;
  overlay.height = video.videoHeight;
  $('seek').max = video.duration;
  $('tStart').value = 0;
  $('tEnd').value = video.duration.toFixed(2);
  $('analyzeBtn').disabled = false;
  $('shotsBtn').disabled = false;
  setShots(null);
  state.videoFps = null;
  $('videoFpsInfo').textContent = '';
  estimateFps(video).then((f) => {
    state.videoFps = f;
    $('videoFpsInfo').textContent = f ? `Cadence de la vidéo : ≈ ${f} images/s.` : 'Cadence de la vidéo non mesurable dans ce navigateur.';
  });
  const sameVideo = state.extraction && state.extraction.width === video.videoWidth && state.extraction.height === video.videoHeight;
  if (!sameVideo) resetAnalysis();
  setStatus(`${state.fileName} — ${video.videoWidth}×${video.videoHeight}, ${video.duration.toFixed(2)} s.${sameVideo ? ' Analyse chargée conservée.' : ''}`);
  if (state.pendingAnalysis) {
    const data = state.pendingAnalysis;
    state.pendingAnalysis = null;
    applyAnalysisData(data);
    setStatus(`${state.fileName} — analyse restaurée depuis la bibliothèque (${data.frames.length} images).`);
  }
  if (state.pendingKeep && $('autoKeep').checked) await keepInLibrary(state.pendingKeep);
  state.pendingKeep = null;
  render();
});

async function keepInLibrary(file) {
  try {
    // Vignette prise à 1 s (la première image est souvent noire).
    const t = Math.min(1, video.duration / 2);
    video.currentTime = t;
    await new Promise((r) => video.addEventListener('seeked', r, { once: true }));
    const thumb = library.makeThumbnail(video);
    video.currentTime = 0;
    state.libraryId = await library.addVideo({
      name: state.fileName, blob: file, duration: video.duration,
      width: video.videoWidth, height: video.videoHeight, thumb,
    });
    library.requestPersistence();
  } catch (err) {
    console.warn(err);
    setStatus(`Vidéo non ajoutée à la bibliothèque (${err.name === 'QuotaExceededError' ? 'espace de stockage insuffisant' : err.message}).`);
  }
}
video.addEventListener('error', () => setStatus('Lecture impossible : format ou codec non pris en charge par ce navigateur (essayez H.264/MP4).'));

function resetAnalysis() {
  state.extraction = state.assigned = state.recon = state.metrics = state.times = null;
  $('exportJson').disabled = $('exportCsv').disabled = $('swapBtn').disabled = $('hfovEst').disabled = true;
  $('idRisks').hidden = true;
  $('gripsBox').hidden = true;
  $('phaseBar').hidden = true;
  $('checksList').hidden = true;
  state.grips = null;
  $('charts').innerHTML = '';
  $('valuesTable').innerHTML = '';
}

// ---------- transport ----------
function frameIndexAt(t) {
  if (!state.times?.length) return -1;
  const { fps } = state.extraction;
  const i = Math.round((t - state.times[0]) * fps);
  return Math.max(0, Math.min(state.times.length - 1, i));
}
function stepFrame(dir) {
  media.pause();
  const fps = state.extraction?.fps || 30;
  media.currentTime = Math.max(0, Math.min(media.duration, media.currentTime + dir / fps));
}
$('playBtn').addEventListener('click', () => (media.paused ? media.play() : media.pause()));
$('prevBtn').addEventListener('click', () => stepFrame(-1));
$('nextBtn').addEventListener('click', () => stepFrame(1));
$('rate').addEventListener('change', (e) => { media.playbackRate = +e.target.value; });
$('seek').addEventListener('input', (e) => { media.currentTime = +e.target.value; });
const onPlay = () => { $('playBtn').textContent = '⏸'; };
const onPause = () => { $('playBtn').textContent = '▶'; };
const onSeeked = () => { if (!state.busy) render(); };
function bindMedia(m) {
  m.addEventListener('play', onPlay);
  m.addEventListener('pause', onPause);
  m.addEventListener('seeked', onSeeked);
}
bindMedia(video);
document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, select, textarea') || !media.src) return;
  if (e.code === 'Space') { e.preventDefault(); media.paused ? media.play() : media.pause(); }
  if (e.code === 'ArrowLeft') { e.preventDefault(); stepFrame(-1); }
  if (e.code === 'ArrowRight') { e.preventDefault(); stepFrame(1); }
});
['showSkel', 'showCom', 'showRaw'].forEach((id) => $(id).addEventListener('change', render));
$('dimVideo').addEventListener('change', (e) => { video.classList.toggle('dim', e.target.checked); $('ytBox').classList.toggle('dim', e.target.checked); });

(function tick() {
  if (!media.paused && !state.busy) render();
  requestAnimationFrame(tick);
})();

// ---------- rendu synchronisé ----------
function render() {
  const t = media.currentTime || 0;
  $('seek').value = t;
  $('timeLabel').textContent = `${t.toFixed(2)} / ${(media.duration || 0).toFixed(2)} s`;
  const i = frameIndexAt(t);
  octx.clearRect(0, 0, overlay.width, overlay.height);
  if (i < 0 || !state.recon) return;
  state.current = i;
  // Hors de la plage analysée : pas d'affichage.
  const inRange = t >= state.times[0] - 0.5 / state.extraction.fps && t <= state.times[state.times.length - 1] + 0.5 / state.extraction.fps;
  const lbl = names();
  const persons = state.recon.frames[i].map((p, k) => {
    if (!p || !inRange) return null;
    const pf = state.metrics.persons[k].perFrame[i];
    return { img: p.img, com2d: pf?.com2d, label: p.detected === false ? `${lbl[k]} (estimé)` : lbl[k], estimated: p.detected === false };
  });
  const gripsNow = inRange && state.grips ? state.grips.perFrame[i] : [[], []];
  const grips2d = [];
  gripsNow.forEach((list, k) => {
    const p = state.recon.frames[i][k];
    if (!p) return;
    for (const g of list) {
      const js = g.hand === 'G' ? [15, 17, 19] : [16, 18, 20];
      grips2d.push({ x: js.reduce((a, j) => a + p.img[j * 3], 0) / 3, y: js.reduce((a, j) => a + p.img[j * 3 + 1], 0) / 3, estimated: g.estimated });
    }
  });
  if ($('showSkel').checked) {
    drawOverlay(octx, {
      persons,
      colors: colors(),
      grips: grips2d,
      showCom: $('showCom').checked,
      raw: $('showRaw').checked && inRange ? state.extraction.frames[i].detections : null,
    });
  }
  const frame3d = inRange ? state.recon.frames[i] : [null, null];
  const mf = [0, 1].map((k) => state.metrics.persons[k].perFrame[i]);
  const trails = [0, 1].map((k) => {
    const out = [];
    for (let j = Math.max(0, i - 45); j <= i; j++) { const pf = state.metrics.persons[k].perFrame[j]; if (pf) out.push(pf.com); }
    return out;
  });
  scene.update(frame3d, mf, trails, gripsNow);
  charts.setCursor(i);
  updateValuesTable(i);
}

// ---------- plans (changements de plan) ----------
function setShots(scan) {
  state.shots = scan;
  const bar = $('shotsBar');
  bar.innerHTML = '';
  $('cutMarks').innerHTML = '';
  bar.hidden = !scan;
  if (!scan) return;
  const d = media.duration || 1;
  for (const c of scan.cuts) {
    const m = document.createElement('i');
    m.style.left = `${(100 * c / d).toFixed(3)}%`;
    m.title = `Coupure à ${c.toFixed(2)} s`;
    $('cutMarks').append(m);
  }
  scan.shots.forEach((sh) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = sh.moving ? 'moving' : '';
    b.textContent = `${sh.start.toFixed(1)}–${sh.end.toFixed(1)} s${sh.moving ? ' · caméra mobile' : ''}`;
    b.title = 'Analyser ce plan';
    b.addEventListener('click', () => {
      $('tStart').value = sh.start.toFixed(2);
      $('tEnd').value = sh.end.toFixed(2);
      media.currentTime = sh.start;
      markCurrentShot();
    });
    bar.append(b);
  });
  markCurrentShot();
}
function markCurrentShot() {
  if (!state.shots) return;
  const a = +$('tStart').value, b = +$('tEnd').value;
  [...$('shotsBar').children].forEach((el, i) => {
    const sh = state.shots.shots[i];
    el.classList.toggle('current', Math.abs(sh.start - a) < 0.05 && Math.abs(sh.end - b) < 0.05);
  });
}
['tStart', 'tEnd'].forEach((id) => $(id).addEventListener('change', markCurrentShot));

async function runShotScan(start, end) {
  const was = state.busy;
  state.busy = true;
  $('progress').hidden = false;
  $('cancelBtn').hidden = false;
  try {
    const scan = await scanShots(video, {
      start, end, step: 0.1,
      onProgress: (p) => { $('progress').value = p; setStatus(`Recherche des changements de plan… ${(p * 100).toFixed(0)} %`); },
      isCancelled: () => state.cancel,
    });
    return scan;
  } finally {
    state.busy = was;
    $('progress').hidden = true;
    $('cancelBtn').hidden = true;
  }
}

$('shotsBtn').addEventListener('click', async () => {
  if (media.isYouTube || !video.duration) return;
  $('shotsBtn').disabled = true;
  state.cancel = false;
  try {
    const scan = await runShotScan(0, video.duration);
    setShots(scan);
    const moving = scan.shots.filter((s) => s.moving).length;
    setStatus(`${scan.shots.length} plan(s), ${scan.cuts.length} coupure(s)${moving ? `, dont ${moving} avec caméra mobile (pointillés)` : ''}. Cliquez un plan pour l'analyser.`);
  } finally {
    $('shotsBtn').disabled = false;
  }
});

// ---------- extraction ----------
$('setStart').addEventListener('click', () => { $('tStart').value = media.currentTime.toFixed(2); });
$('setEnd').addEventListener('click', () => { $('tEnd').value = media.currentTime.toFixed(2); });
$('cancelBtn').addEventListener('click', () => { state.cancel = true; });

$('analyzeBtn').addEventListener('click', async () => {
  const start = Math.max(0, +$('tStart').value);
  const end = Math.min(media.duration, +$('tEnd').value || media.duration);
  if (!(end > start)) { setStatus('Plage invalide.'); return; }
  let fps = +$('fps').value;
  let fpsNote = '';
  if (!media.isYouTube && state.videoFps && fps > state.videoFps * 1.02) {
    fpsNote = ` Fréquence ramenée de ${fps} à ${state.videoFps} Hz : au-delà, la vidéo ne contient pas d'images supplémentaires (doublons).`;
    fps = state.videoFps;
  }
  if (!media.isYouTube && $('checkShots').checked) {
    state.cancel = false;
    $('analyzeBtn').disabled = true;
    let scan;
    try { scan = await runShotScan(start, end); } finally { $('analyzeBtn').disabled = false; }
    if (state.cancel) { setStatus('Analyse annulée.'); return; }
    if (scan.cuts.length) {
      setShots(scan);
      const best = scan.shots.reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a));
      $('tStart').value = best.start.toFixed(2);
      $('tEnd').value = best.end.toFixed(2);
      markCurrentShot();
      setStatus(`La plage contient ${scan.cuts.length} changement(s) de plan (${scan.cuts.map((c) => `${c.toFixed(2)} s`).join(', ')}) : une reconstruction 3D ne peut pas traverser une coupure. Plage ramenée au plus long plan (${best.start.toFixed(2)}–${best.end.toFixed(2)} s)${best.moving ? ', où la caméra bouge' : ''} ; relancez « Analyser » ou choisissez un autre plan.`);
      return;
    }
    if (scan.shots[0]?.moving) fpsNote += ' Attention : la caméra bouge dans cette plage (panoramique ou zoom), les déplacements reconstruits incluent ce mouvement.';
  }
  state.busy = true;
  state.cancel = false;
  $('analyzeBtn').disabled = true;
  $('cancelBtn').hidden = false;
  $('progress').hidden = false;
  $('progress').value = 0;
  // Empêche la mise en veille de l'écran pendant l'analyse (téléphone).
  let wakeLock = null;
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* non supporté */ }
  try {
    const modelOptions = { model: $('model').value, minDetection: +$('minDet').value, minPresence: +$('minPres').value, minTracking: 0.5 };
    let extraction;
    if (media.isYouTube) {
      const rate = +$('ytRate').value;
      extraction = await captureYouTube(media, {
        start, end, fps, rate, modelOptions,
        beforeCapture: () => { octx.clearRect(0, 0, overlay.width, overlay.height); overlay.hidden = true; },
        onProgress: (p, r) => { $('progress').value = p; setStatus(`Capture et analyse… ${(p * 100).toFixed(0)} % (${r.toFixed(1)} images analysées par seconde, lecture ×${rate})`); },
        isCancelled: () => state.cancel,
        log: setStatus,
      });
      overlay.hidden = false;
      if (extraction.frames.length) {
        overlay.width = extraction.width;
        overlay.height = extraction.height;
        state.source = { ...state.source, start, end, capturedAt: new Date().toISOString(), captureRate: rate, analysedHz: +extraction.stats.videoHz.toFixed(1) };
      }
    } else {
      extraction = await extractPoses(video, {
        start, end, fps, ...modelOptions, redetect: $('redetect').checked,
        onProgress: (p, rate) => { $('progress').value = p; setStatus(`Extraction… ${(p * 100).toFixed(0)} % (${rate.toFixed(1)} im/s)`); },
        isCancelled: () => state.cancel,
      }, setStatus);
    }
    if (!extraction.frames.length) { setStatus('Analyse annulée.'); return; }
    state.extraction = extraction;
    state.assigned = assignIdentities(extraction.frames);
    const est = autoHfov();
    recompute();
    const two = extraction.frames.filter((f) => f.detections.length >= 2).length;
    const yt = extraction.stats ? ` Capture : ${extraction.stats.videoHz.toFixed(0)} images réellement analysées par seconde de vidéo, ${extraction.stats.holes} trous comblés par interpolation.` : '';
    const rd = extraction.redetect ? ` Reprise au contact : ${extraction.redetect.recovered} pratiquant(s) retrouvé(s) sur ${extraction.redetect.attempts} recherches, dont ${extraction.redetect.rotated ?? 0} au sol (recadrage tourné).` : '';
    const hf = est.ok ? ` Champ caméra estimé : ${est.hfov.toFixed(0)}°.` : ` Champ caméra : ${$('hfov').value}° conservé (${est.reason}).`;
    setStatus(`${extraction.frames.length} images analysées à ${extraction.fps} Hz${state.cancel ? ' (interrompu)' : ''} — 2 personnes détectées sur ${(100 * two / extraction.frames.length).toFixed(0)} % des images.${rd}${yt}${hf}${fpsNote}`);
    media.currentTime = start;
    if (media.isYouTube) await keepCaptureInLibrary(extraction);
    persistAnalysis();
  } catch (err) {
    console.error(err);
    setStatus(err.name === 'NotAllowedError' ? 'Capture refusée ou annulée.' : `Erreur : ${err.message}`);
  } finally {
    overlay.hidden = false;
    state.busy = false;
    $('analyzeBtn').disabled = false;
    $('cancelBtn').hidden = true;
    $('progress').hidden = true;
    wakeLock?.release().catch(() => {});
  }
});

// ---------- champ de la caméra ----------
function autoHfov() {
  const { width, height } = state.extraction;
  const r = estimateHfov(state.assigned, { width, height });
  if (r.ok) {
    $('hfov').value = Math.round(r.hfov);
    $('hfovInfo').textContent = `Champ horizontal estimé : ${r.hfov.toFixed(1)}° (${r.reason}).`;
  } else {
    $('hfovInfo').textContent = `Champ horizontal : estimation impossible, ${r.reason}. Valeur saisie conservée (${$('hfov').value}°) ; elle n'agit que sur l'échelle des profondeurs.`;
  }
  return r;
}
$('hfovEst').addEventListener('click', () => {
  if (!state.assigned) return;
  const r = autoHfov();
  if (r.ok) { recompute(); persistAnalysis(); }
});

// ---------- post-traitement (instantané) ----------
function recompute() {
  if (!state.assigned) return;
  const { width, height, fps } = state.extraction;
  let recon = reconstruct(state.assigned, {
    width, height, fps,
    hfov: +$('hfov').value,
    sigma: +$('sigma').value,
    maxGapS: +$('maxGapS').value,
    ground: $('ground').value,
  });
  // Comblement guidé par la technique : uke qui tourne autour de tori pendant une occultation.
  state.guided = 0;
  if (wantsOrbit($('technique').value, $('form').value)) state.guided = orbitFill(recon.frames, roles().indexOf('uke'), fps);
  state.solverStats = null;
  if ($('solver').checked) {
    const solved = solveSequence(recon.frames);
    recon = { ...recon, frames: solved.frames };
    state.solverStats = solved.stats;
  }
  state.recon = recon;
  $('solverInfo').textContent = state.solverStats
    ? `Solveur : ${state.solverStats.ms.toFixed(0)} ms · enfoncement max entre partenaires ${state.solverStats.before.interMaxCm.toFixed(1)} → ${state.solverStats.after.interMaxCm.toFixed(1)} cm, sur soi ${state.solverStats.before.selfMaxCm.toFixed(1)} → ${state.solverStats.after.selfMaxCm.toFixed(1)} cm · ${state.solverStats.swaps} inversions gauche/droite corrigées.`
    : 'Solveur désactivé : points bruts de la reconstruction.';
  state.metrics = computeMetrics(state.recon.frames, fps, { contactTol: +$('contactTol').value, sex: [$('sexA').value, $('sexB').value] });
  state.grips = computeGrips(state.recon.frames, fps);
  state.times = Float64Array.from(state.extraction.frames.map((f) => f.t));
  showGrips();
  showGuide(fps);
  scene.setCameraPose(state.recon.camera);
  $('groundInfo').textContent = `Sol : ${state.recon.groundInfo}. Traits pleins = côté gauche du pratiquant, clairs = côté droit (ceinture à sa couleur en keikogi et hakama). Anneau au sol = CoM extrapolé (XCoM). Boule jaune = point saisi.`;
  $('exportJson').disabled = $('exportCsv').disabled = $('swapBtn').disabled = $('hfovEst').disabled = false;
  showIdentityRisks();
  buildCharts();
  render();
}
['hfov', 'sigma', 'maxGapS', 'ground', 'contactTol', 'solver', 'sexA', 'sexB', 'position', 'attack', 'technique', 'form'].forEach((id) => $(id).addEventListener('change', () => {
  recompute();
  persistAnalysis();
}));

// Enregistre l'analyse courante dans la bibliothèque (regroupe les appels rapprochés).
let persistTimer = 0;
function persistAnalysis() {
  if (!state.libraryId || !state.extraction) return;
  clearTimeout(persistTimer);
  const id = state.libraryId;
  persistTimer = setTimeout(() => {
    library.saveAnalysis(id, serializeAnalysis()).catch((err) => console.warn('Sauvegarde bibliothèque', err));
  }, 800);
}
['nameA', 'nameB'].forEach((id) => $(id).addEventListener('input', () => {
  $('legendA').textContent = names()[0];
  $('legendB').textContent = names()[1];
  if (state.metrics) buildCharts();
  render();
}));
// Déroulé (phases) et contrôles d'après l'attaque et la technique annoncées.
function showGuide(fps) {
  const bar = $('phaseBar'), list = $('checksList');
  bar.innerHTML = ''; list.innerHTML = '';
  const r = roles(), n = names();
  const segs = phases({ metrics: state.metrics, grips: state.grips, roles: r, technique: $('technique').value, fps });
  state.phases = segs;
  bar.hidden = !segs.length;
  const total = state.times.length;
  for (const sg of segs) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = sg.type;
    b.style.flex = `${Math.max(1, sg.i1 - sg.i0 + 1)} 1 0`;
    const t0 = state.times[sg.i0], t1 = state.times[sg.i1];
    b.textContent = sg.label;
    b.title = `${sg.label} : ${t0.toFixed(2)}–${t1.toFixed(2)} s`;
    b.addEventListener('click', () => { media.pause?.(); media.currentTime = t0; });
    bar.append(b);
  }
  void total;
  const cs = checks({ frames: state.recon.frames, metrics: state.metrics, grips: state.grips, roles: r, names: n, attack: $('attack').value, technique: $('technique').value, segs, fps });
  if (state.guided) cs.push({ status: 'ok', text: `Occultation d’uke comblée en suivant sa rotation autour de tori (${state.guided} images).` });
  list.hidden = !cs.length;
  for (const c of cs) {
    const li = document.createElement('li');
    li.className = c.status;
    li.textContent = c.text;
    if (c.fix === 'roles') {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = 'Inverser les rôles';
      b.addEventListener('click', () => { setRoles($('roleLeft').value === 'uke' ? 'tori' : 'uke'); recompute(); persistAnalysis(); });
      li.append(b);
    }
    list.append(li);
  }
}

// Saisies détectées : liste cliquable sous la vue 3D.
const HAND_NAME = { G: 'gauche', D: 'droite' };
function showGrips() {
  const list = $('gripsList');
  list.innerHTML = '';
  const ev = state.grips?.events || [];
  $('gripsBox').hidden = !ev.length;
  const n = names();
  for (const e of ev) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = e.estimated ? 'est' : '';
    const t0 = state.times[e.i0], t1 = state.times[e.i1];
    b.textContent = `${n[e.k]}, main ${HAND_NAME[e.hand]} → ${e.target} de ${n[1 - e.k]} · ${t0.toFixed(1).replace('.', ',')}–${t1.toFixed(1).replace('.', ',')} s${e.estimated ? ' (estimé)' : ''}`;
    b.addEventListener('click', () => { media.pause?.(); media.currentTime = t0; });
    list.append(b);
  }
}

// Occultations au contact où la seule détection restante a pu passer d'un pratiquant à l'autre.
function showIdentityRisks() {
  const box = $('idRisks');
  box.innerHTML = '';
  const risks = state.assigned ? identityRisks(state.assigned, state.extraction.fps) : [];
  box.hidden = !risks.length;
  const n = names();
  const fmt = (i) => `${state.times[i].toFixed(2).replace('.', ',')} s`;
  for (const r of risks) {
    const div = document.createElement('div');
    div.className = 'risk';
    div.innerHTML = `⚠ <b>${fmt(r.i0)} → ${fmt(r.i1)}</b> : ${n[r.k]} perdu au contact de ${n[1 - r.k]}. La détection restante a pu passer d'un corps à l'autre : vérifiez image par image et, si besoin, « Inverser A ↔ B à partir d'ici ».<br>`;
    const go = (i, label) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.addEventListener('click', () => { media.pause?.(); media.currentTime = state.times[i]; });
      div.append(b);
    };
    go(r.i0, 'Début');
    if (r.candidates.length) div.append(' sauts de pose : ');
    r.candidates.forEach((i) => go(i, fmt(i)));
    go(r.i1, r.i1 === state.times.length - 1 ? 'Fin' : 'Réapparition');
    box.append(div);
  }
}

$('swapBtn').addEventListener('click', () => {
  if (!state.assigned) return;
  swapFrom(state.assigned, state.current);
  recompute();
  persistAnalysis();
  setStatus(`Identités A/B inversées à partir de t = ${state.times[state.current].toFixed(2)} s.`);
});

// ---------- graphiques ----------
function metricDefs() {
  return [
    ...METRICS.map((m) => ({ ...m, pair: false })),
    ...PAIR_METRICS.map((m) => ({ ...m, pair: true })),
  ];
}
function buildMetricPicker() {
  const list = $('metricList');
  list.innerHTML = '';
  let group = '';
  for (const m of metricDefs()) {
    if (m.group !== group) {
      group = m.group;
      const h = document.createElement('h3');
      h.textContent = group;
      list.appendChild(h);
    }
    const label = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = selectedMetrics.has(m.key);
    cb.addEventListener('change', () => {
      if (cb.checked) selectedMetrics.add(m.key); else selectedMetrics.delete(m.key);
      try { localStorage.setItem('aiki.metrics', JSON.stringify([...selectedMetrics])); } catch { /* ignore */ }
      if (state.metrics) buildCharts();
    });
    label.append(cb, document.createTextNode(`${m.label} (${m.unit})`));
    list.appendChild(label);
  }
}
buildMetricPicker();

// Images où le pratiquant n'est pas détecté mais où sa position a été comblée (tracé en pointillés).
function estimatedMask(k) {
  return Uint8Array.from(state.recon.frames, (pp) => (pp[k] && pp[k].detected === false ? 1 : 0));
}

function buildCharts() {
  if (!state.metrics) return;
  const [ca, cb] = colors();
  const [na, nb] = names();
  const defs = metricDefs().filter((m) => selectedMetrics.has(m.key)).map((m) => ({
    label: m.label,
    unit: m.unit,
    series: m.pair
      ? [{ name: 'Couple', color: cssVar('--series-pair'), data: state.metrics.pair[m.key] }]
      : [
        { name: na, color: ca, data: state.metrics.persons[0].series[m.key], est: estimatedMask(0) },
        { name: nb, color: cb, data: state.metrics.persons[1].series[m.key], est: estimatedMask(1) },
      ],
  }));
  charts.setData(state.times, defs);
  charts.setCursor(state.current);
}

function updateValuesTable(i) {
  const [na, nb] = names();
  const f = (v, unit) => (Number.isNaN(v) ? '—' : v.toFixed(unit.startsWith('°') ? 0 : 2));
  let html = `<tr><th>Indicateur</th><th>Unité</th><th>${na}</th><th>${nb}</th></tr>`;
  for (const m of metricDefs()) {
    if (m.pair) {
      html += `<tr><td>${m.label}</td><td>${m.unit}</td><td class="num" colspan="2">${f(state.metrics.pair[m.key][i], m.unit)}</td></tr>`;
    } else {
      html += `<tr><td>${m.label}</td><td>${m.unit}</td><td class="num">${f(state.metrics.persons[0].series[m.key][i], m.unit)}</td><td class="num">${f(state.metrics.persons[1].series[m.key][i], m.unit)}</td></tr>`;
    }
  }
  $('valuesTable').innerHTML = html;
}

// ---------- export / import ----------
function download(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const round = (arr, d = 4) => Array.from(arr, (v) => +v.toFixed(d));
const baseName = () => (state.fileName || 'analyse').replace(/\.[^.]+$/, '');

function serializeAnalysis() {
  const { width, height, fps, frames } = state.extraction;
  return {
    format: 'aiki-filaire/1',
    source: state.source || null,
    video: state.fileName, width, height, fps, fpsUnit: 'Hz',
    names: names(),
    settings: Object.fromEntries(['hfov', 'sigma', 'maxGapS', 'ground', 'contactTol', 'solver', 'sexA', 'sexB', 'roleLeft', 'position', 'attack', 'technique', 'form'].map((id) => [id, $(id).type === 'checkbox' ? String($(id).checked) : $(id).value])),
    // Détections brutes + identités : permet de recharger l'analyse sans ré-extraction.
    frames: frames.map((f, i) => ({
      t: +f.t.toFixed(4),
      persons: state.assigned[i].map((p) => (p ? { img: round(p.img, 2), world: round(p.world, 4) } : null)),
    })),
    // Scène reconstruite (m, Y vertical, sol Y = 0).
    scene: state.recon.frames.map((pp) => pp.map((p) => (p ? round(p.joints, 4) : null))),
    camera: state.recon.camera,
    videoFps: state.videoFps || null,
    shots: state.shots ? { cuts: state.shots.cuts, shots: state.shots.shots } : null,
  };
}
$('exportJson').addEventListener('click', () => {
  download(`${baseName()}.aiki.json`, JSON.stringify(serializeAnalysis()), 'application/json');
});

$('exportCsv').addEventListener('click', () => {
  const [na, nb] = names();
  const cols = ['t_s'];
  const getters = [(i) => state.times[i].toFixed(4)];
  for (const m of METRICS) {
    [0, 1].forEach((k) => {
      cols.push(`${k ? nb : na}_${m.key}_${m.unit}`);
      getters.push((i) => { const v = state.metrics.persons[k].series[m.key][i]; return Number.isNaN(v) ? '' : v.toFixed(4); });
    });
  }
  [0, 1].forEach((k) => ['x', 'y', 'z'].forEach((ax, d) => {
    cols.push(`${k ? nb : na}_com_${ax}_m`);
    getters.push((i) => { const v = state.metrics.persons[k].com[d][i]; return Number.isNaN(v) ? '' : v.toFixed(4); });
  }));
  for (const m of PAIR_METRICS) {
    cols.push(`pair_${m.key}_${m.unit}`);
    getters.push((i) => { const v = state.metrics.pair[m.key][i]; return Number.isNaN(v) ? '' : v.toFixed(4); });
  }
  const lines = [cols.join(';')];
  for (let i = 0; i < state.times.length; i++) lines.push(getters.map((g) => g(i)).join(';'));
  download(`${baseName()}.metrics.csv`, lines.join('\n'), 'text/csv');
});

$('jsonInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    applyAnalysisData(data);
    setStatus(`Analyse chargée (${data.frames.length} images). Ouvrez la vidéo « ${data.video} » pour la superposition.`);
  } catch (err) {
    setStatus(`Fichier d'analyse invalide : ${err.message}`);
  }
  e.target.value = '';
});

function applyAnalysisData(data) {
  if (data.format !== 'aiki-filaire/1') throw new Error('format inconnu');
  const toDet = (p) => (p ? { img: Float32Array.from(p.img), world: Float32Array.from(p.world) } : null);
  state.extraction = {
    width: data.width, height: data.height, fps: data.fps,
    frames: data.frames.map((f) => ({ t: f.t, detections: f.persons.filter(Boolean).map(toDet) })),
  };
  state.assigned = data.frames.map((f) => f.persons.map(toDet));
  state.source = data.source || null;
  if ([...$('fps').options].some((o) => +o.value === data.fps)) $('fps').value = String(data.fps);
  if (data.names) { $('nameA').value = data.names[0]; $('nameB').value = data.names[1]; }
  const settings = { ...(data.settings || {}) };
  // Analyses antérieures à 1.5.0 : trou max. exprimé en images.
  if (settings.maxGap != null && settings.maxGapS == null) settings.maxGapS = (+settings.maxGap / (data.fps || 30)).toFixed(1);
  delete settings.maxGap;
  for (const [id, v] of Object.entries(settings)) {
    const el = $(id);
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = v === true || v === 'true';
    else el.value = v;
  }
  // Analyses antérieures à 1.7.0 : rôle déduit du nom donné à A.
  if (!settings.roleLeft) $('roleLeft').value = /^uke$/i.test(data.names?.[0] || '') ? 'uke' : 'tori';
  setRoles($('roleLeft').value, { rename: false });
  $('legendA').textContent = names()[0];
  $('legendB').textContent = names()[1];
  if (data.videoFps) state.videoFps = data.videoFps;
  setShots(data.shots || null);
  recompute();
}

// ---------- bibliothèque ----------
const fmtSize = (b) => (b > 1e9 ? `${(b / 1e9).toFixed(1)} Go` : `${(b / 1e6).toFixed(0)} Mo`);
const fmtDate = (d) => new Date(d).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

async function renderLibrary() {
  const list = $('libraryList');
  list.innerHTML = '';
  let entries = [];
  try {
    entries = await library.listEntries();
  } catch (err) {
    list.innerHTML = `<li class="library-empty">Bibliothèque indisponible dans ce navigateur (${err.message}).</li>`;
    return;
  }
  const est = await library.storageEstimate();
  $('libraryInfo').textContent = 'Les vidéos et analyses restent dans ce navigateur, sur cet appareil.'
    + (est?.quota ? ` Espace utilisé : ${fmtSize(est.usage)} sur ${fmtSize(est.quota)} disponibles.` : '');
  if (!entries.length) {
    list.innerHTML = '<li class="library-empty">Aucune vidéo. Ouvrez ou filmez une vidéo : elle sera ajoutée ici.</li>';
    return;
  }
  for (const e of entries) {
    const li = document.createElement('li');
    const img = e.thumb ? document.createElement('img') : document.createElement('div');
    if (e.thumb) { img.src = e.thumb; img.alt = ''; } else img.className = 'nothumb';
    const info = document.createElement('div');
    const name = document.createElement('div');
    name.className = 'lib-name';
    name.textContent = e.name;
    if (e.hasAnalysis) {
      const b = document.createElement('span');
      b.className = 'badge';
      b.textContent = 'analysée';
      name.appendChild(b);
    }
    const meta = document.createElement('div');
    meta.className = 'lib-meta';
    meta.textContent = e.type === 'capture'
      ? `${fmtDate(e.date)} · capture YouTube, aucune vidéo conservée · ${e.duration ? e.duration.toFixed(1) : '?'} s${e.fps ? ` · analysée à ${e.fps} Hz` : ''}`
      : `${fmtDate(e.date)} · ${e.duration ? e.duration.toFixed(1) : '?'} s · ${e.width}×${e.height} · ${fmtSize(e.size)}${e.fps ? ` · analysée à ${e.fps} Hz` : ''}`;
    info.append(name, meta);
    const actions = document.createElement('div');
    actions.className = 'lib-actions';
    const open = document.createElement('button');
    open.className = 'btn small primary';
    open.textContent = 'Ouvrir';
    open.addEventListener('click', async () => {
      const entry = await library.getEntry(e.id);
      if (!entry) return;
      $('libraryDlg').close();
      resetAnalysis();
      if (!entry.blob && entry.analysis?.source?.type === 'youtube') {
        await openYouTube(entry.analysis.source.videoId, { source: entry.analysis.source, libraryId: entry.id, analysis: entry.analysis });
        return;
      }
      loadVideoFile(new File([entry.blob], entry.name, { type: entry.type || 'video/mp4' }), { libraryId: entry.id, analysis: entry.analysis });
    });
    const del = document.createElement('button');
    del.className = 'btn small';
    del.textContent = 'Supprimer';
    del.addEventListener('click', async () => {
      if (!confirm(`Supprimer « ${e.name} » et son analyse de la bibliothèque ?`)) return;
      await library.deleteEntry(e.id);
      if (state.libraryId === e.id) state.libraryId = null;
      renderLibrary();
    });
    actions.append(open, del);
    li.append(img, info, actions);
    list.appendChild(li);
  }
}
$('libraryBtn').addEventListener('click', () => { renderLibrary(); $('libraryDlg').showModal(); });
$('libraryClose').addEventListener('click', () => $('libraryDlg').close());
$('libraryDlg').addEventListener('click', (e) => { if (e.target === $('libraryDlg')) $('libraryDlg').close(); });
try {
  $('autoKeep').checked = localStorage.getItem('aiki.autoKeep') !== '0';
} catch { /* ignore */ }
$('autoKeep').addEventListener('change', (e) => {
  try { localStorage.setItem('aiki.autoKeep', e.target.checked ? '1' : '0'); } catch { /* ignore */ }
});

// ---------- YouTube (ordinateur) ----------
function leaveYouTube() {
  if (!media.isYouTube) return;
  media.destroy();
  media = video;
  $('ytBox').hidden = true;
  video.hidden = false;
}

async function openYouTube(videoId, { source = null, libraryId = null, analysis = null } = {}) {
  video.pause();
  leaveYouTube();
  if (video.src.startsWith('blob:')) URL.revokeObjectURL(video.src);
  video.removeAttribute('src');
  video.load();
  video.hidden = true;
  $('dropHint').hidden = true;
  const box = $('ytBox');
  box.hidden = false;
  stage.style.aspectRatio = '16 / 9';
  setStatus('Chargement du lecteur YouTube…');
  const yt = new YouTubeMedia(box, videoId);
  try {
    await yt.load();
  } catch (err) {
    box.hidden = true;
    video.hidden = false;
    $('dropHint').hidden = false;
    setStatus(`Vidéo YouTube indisponible : ${err.message}.`);
    return;
  }
  media = yt;
  bindMedia(yt);
  state.fileName = `YouTube ${videoId}`;
  state.libraryId = libraryId;
  state.source = source || { type: 'youtube', videoId, url: `https://www.youtube.com/watch?v=${videoId}` };
  const d = yt.duration;
  $('seek').max = d;
  $('tStart').value = 0;
  $('tEnd').value = d.toFixed(2);
  $('analyzeBtn').disabled = !captureSupported();
  $('shotsBtn').disabled = true;
  setShots(null);
  if (analysis) {
    applyAnalysisData(analysis);
    overlay.width = analysis.width;
    overlay.height = analysis.height;
    setStatus(`Analyse restaurée (${analysis.frames.length} images). La vidéo est relue depuis YouTube ; rien n'en a été conservé.`);
  } else {
    overlay.width = 1280;
    overlay.height = 720;
    setStatus(captureSupported()
      ? `Vidéo YouTube chargée (${d.toFixed(1)} s). Réglez Début et Fin, puis Analyser : choisissez « cet onglet » dans la fenêtre de partage.`
      : 'Vidéo YouTube chargée. L’analyse par capture n’est possible que sur ordinateur, dans Chrome ou Edge.');
  }
  render();
}

async function keepCaptureInLibrary(extraction) {
  if (!$('autoKeep').checked || state.libraryId) return;
  try {
    state.libraryId = await library.addCapture({
      name: state.source?.title || state.fileName,
      duration: extraction.frames.at(-1).t - extraction.frames[0].t,
      width: extraction.width, height: extraction.height,
    });
    persistAnalysis();
  } catch (err) {
    console.warn(err);
  }
}

$('ytBtn').hidden = !captureSupported();
$('ytBtn').addEventListener('click', () => { $('ytError').textContent = ''; $('ytDlg').showModal(); });
$('ytClose').addEventListener('click', () => $('ytDlg').close());
$('ytUrl').addEventListener('input', () => { $('ytError').textContent = ''; });
$('ytForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = parseVideoId($('ytUrl').value);
  if (!id) { $('ytError').textContent = 'Adresse YouTube non reconnue.'; return; }
  $('ytDlg').close();
  resetAnalysis();
  await openYouTube(id, {
    source: {
      type: 'youtube', videoId: id, url: `https://www.youtube.com/watch?v=${id}`,
      author: $('ytAuthor').value.trim() || null, permission: $('ytPermission').checked,
    },
  });
});

// ---------- onglets (mobile) ----------
document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.classList.contains(tab.dataset.tab)));
  if (tab.dataset.tab === 'charts-panel') charts.redraw();
}));

initShell();

// Réglages par défaut plus légers sur téléphone.
if (isTouch) $('model').value = 'lite';

applyTheme();
scene.setView('front');
