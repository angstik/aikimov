// Extraction des poses image par image avec MediaPipe Pose Landmarker (100 % navigateur).

import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';
import { N_LANDMARKS } from './skeleton.js';
import { Redetector, rotatedCrop, unrotateDetection, quality, boxOf } from './redetect.js';

const WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.0.1/wasm';
const MODEL_URLS = {
  lite: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task',
  full: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task',
  heavy: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/latest/pose_landmarker_heavy.task',
};

const MAX_SIDE = 1280;

let fileset = null;
let landmarker = null;
let landmarkerKey = '';
// detectForVideo exige des horodatages strictement croissants, y compris entre deux analyses.
let lastTimestamp = 0;

export async function getLandmarker({ model = 'full', minDetection = 0.5, minPresence = 0.5, minTracking = 0.5 }, log) {
  const key = JSON.stringify([model, minDetection, minPresence, minTracking]);
  if (landmarker && landmarkerKey === key) return landmarker;
  if (landmarker) { landmarker.close(); landmarker = null; }
  if (!fileset) {
    log?.('Chargement du runtime MediaPipe (WASM)…');
    fileset = await FilesetResolver.forVisionTasks(WASM_URL);
  }
  const options = (delegate) => ({
    baseOptions: { modelAssetPath: MODEL_URLS[model], delegate },
    runningMode: 'VIDEO',
    numPoses: 2,
    minPoseDetectionConfidence: minDetection,
    minPosePresenceConfidence: minPresence,
    minTrackingConfidence: minTracking,
    outputSegmentationMasks: false,
  });
  log?.(`Chargement du modèle « ${model} »…`);
  try {
    landmarker = await PoseLandmarker.createFromOptions(fileset, options('GPU'));
    log?.('Modèle chargé (GPU).');
  } catch (err) {
    console.warn('Délégué GPU indisponible, repli CPU', err);
    landmarker = await PoseLandmarker.createFromOptions(fileset, options('CPU'));
    log?.('Modèle chargé (CPU).');
  }
  landmarkerKey = key;
  return landmarker;
}

// Second détecteur en mode IMAGE (sans suivi temporel) pour les recadrages de reprise.
let imageLm = null;
let imageKey = '';
async function getImageLandmarker({ model = 'full', minDetection = 0.5, minPresence = 0.5 }) {
  const key = JSON.stringify([model, minDetection, minPresence]);
  if (imageLm && imageKey === key) return imageLm;
  if (imageLm) { imageLm.close(); imageLm = null; }
  const options = (delegate) => ({
    baseOptions: { modelAssetPath: MODEL_URLS[model], delegate },
    runningMode: 'IMAGE',
    numPoses: 2,
    minPoseDetectionConfidence: Math.max(0.2, minDetection * 0.7),
    minPosePresenceConfidence: Math.max(0.2, minPresence * 0.7),
    outputSegmentationMasks: false,
  });
  try { imageLm = await PoseLandmarker.createFromOptions(fileset, options('GPU')); }
  catch { imageLm = await PoseLandmarker.createFromOptions(fileset, options('CPU')); }
  imageKey = key;
  return imageLm;
}

let cropCanvas = null;
// Détection dans un recadrage carré centré sur la zone attendue, tourné de θ (radians, sens horaire).
function detectCrop(lm, source, k, crop, theta) {
  const S = Math.max(128, Math.min(512, Math.round(crop.side * k)));
  cropCanvas ||= document.createElement('canvas');
  cropCanvas.width = cropCanvas.height = S;
  const ctx = cropCanvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, S, S);
  const q = S / crop.side;
  ctx.translate(S / 2, S / 2);
  ctx.rotate(theta);
  ctx.scale(q / k, q / k);
  ctx.translate(-k * crop.cx, -k * crop.cy);
  ctx.drawImage(source, 0, 0);
  const res = lm.detect(cropCanvas);
  return res.landmarks.map((n, p) => unrotateDetection(packDetection(n, res.worldLandmarks[p], S, S), crop, theta, S));
}

function seek(video, t) {
  return new Promise((resolve, reject) => {
    const onSeeked = () => { cleanup(); resolve(); };
    const onError = () => { cleanup(); reject(new Error('Erreur de lecture vidéo')); };
    const cleanup = () => {
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
    };
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('error', onError);
    video.currentTime = t;
  });
}

export function packDetection(norm, world, width, height) {
  // img : pixels (x, y) + visibilité ; world : mètres, origine au milieu des hanches, axes caméra (y vers le bas).
  const img = new Float32Array(N_LANDMARKS * 3);
  const w = new Float32Array(N_LANDMARKS * 3);
  for (let i = 0; i < N_LANDMARKS; i++) {
    img[i * 3] = norm[i].x * width;
    img[i * 3 + 1] = norm[i].y * height;
    img[i * 3 + 2] = norm[i].visibility ?? 1;
    w[i * 3] = world[i].x;
    w[i * 3 + 1] = world[i].y;
    w[i * 3 + 2] = world[i].z;
  }
  return { img, world: w };
}

/**
 * Parcourt la vidéo de `start` à `end` au pas 1/fps et renvoie les détections brutes
 * (0, 1 ou 2 par image, sans identité).
 */
export async function extractPoses(video, { start, end, fps, onProgress, isCancelled, redetect = true, ...modelOptions }, log) {
  const lm = await getLandmarker(modelOptions, log);
  const lmImg = redetect ? await getImageLandmarker(modelOptions) : null;
  const width = video.videoWidth;
  const height = video.videoHeight;
  // Copie de chaque image dans un canvas : garantit que l'image analysée est bien celle
  // qui suit le `seeked` (certains navigateurs ne rafraîchissent pas la texture d'une vidéo en pause)
  // et réduit les vidéos 4K (les coordonnées normalisées restent valides).
  const k = Math.min(1, MAX_SIDE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * k);
  canvas.height = Math.round(height * k);
  const ctx = canvas.getContext('2d', { willReadFrequently: false });
  const frames = [];
  const step = 1 / fps;
  const total = Math.max(1, Math.floor((end - start) / step) + 1);
  // Une personne perdue est recherchée pendant 1,5 s au plus.
  const redetector = lmImg ? new Redetector({ width, height, maxAge: Math.round(1.5 * fps) }) : null;
  video.pause();
  const t0 = performance.now();
  for (let n = 0; n < total; n++) {
    if (isCancelled?.()) break;
    const t = Math.min(start + n * step, video.duration - 1e-3);
    await seek(video, t);
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    lastTimestamp = Math.max(lastTimestamp + 1, Math.round(performance.now()));
    const res = lm.detectForVideo(canvas, lastTimestamp);
    const detections = [];
    for (let p = 0; p < res.landmarks.length; p++) {
      detections.push(packDetection(res.landmarks[p], res.worldLandmarks[p], width, height));
    }
    if (redetector) {
      for (const box of redetector.missing(detections)) {
        if (detections.length >= 2) break;
        redetector.stats.attempts++;
        const crop = rotatedCrop(box);
        // Droit d'abord ; si rien de net (visibilité < 0,75), essais tournés de ±90° (pratiquant au sol)
        // et choix du meilleur candidat parmi les trois orientations.
        const upright = detectCrop(lmImg, canvas, k, crop, 0);
        let found = redetector.accept(box, upright, detections);
        if (!found || quality(found) < 0.75) {
          const cands = [Math.PI / 2, -Math.PI / 2].flatMap((th) => detectCrop(lmImg, canvas, k, crop, th));
          const best = redetector.accept(box, [...upright, ...cands], detections);
          if (best && best.rotation) redetector.stats.rotated++;
          found = best;
        }
        if (found) { detections.push(found); redetector.stats.recovered++; }
      }
      // Un seul pratiquant visible : recherche du partenaire de part et d'autre (le détecteur, qui trouve
      // d'abord la personne la plus nette, ignore souvent celle qui est au sol à côté). Recadrages
      // décalés d'un côté puis de l'autre, droits puis tournés de ±90° si rien n'est trouvé.
      if (detections.length === 1) {
        const b = boxOf(detections[0]);
        if (b) {
          redetector.stats.attempts++;
          const h = b.y1 - b.y0, cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
          const crops = [1, -1].map((side) => ({ cx: cx + side * 0.6 * h, cy: cy + 0.3 * h, side: 1.8 * h }));
          let found = redetector.acceptFree(crops.flatMap((c) => detectCrop(lmImg, canvas, k, c, 0)), detections);
          if (!found) {
            const rot = crops.flatMap((c) => [Math.PI / 2, -Math.PI / 2].flatMap((th) => detectCrop(lmImg, canvas, k, c, th)));
            found = redetector.acceptFree(rot, detections);
          }
          if (found) {
            detections.push(found);
            redetector.stats.recovered++;
            if (found.rotation) redetector.stats.rotated++;
          }
        }
      }
      redetector.update(detections);
    }
    frames.push({ t, detections });
    if (n % 5 === 0 || n === total - 1) {
      const elapsed = (performance.now() - t0) / 1000;
      onProgress?.((n + 1) / total, (n + 1) / elapsed);
    }
  }
  return { width, height, fps, frames, redetect: redetector?.stats ?? null };
}

// Détection sur une zone d'une source vidéo en direct (capture du lecteur YouTube).
// Les coordonnées image renvoyées sont dans le repère de la zone (sw × sh pixels).
let liveCanvas = null;
export function detectRegion(lm, source, sx, sy, sw, sh) {
  const k = Math.min(1, MAX_SIDE / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
  liveCanvas ||= document.createElement('canvas');
  if (liveCanvas.width !== w) liveCanvas.width = w;
  if (liveCanvas.height !== h) liveCanvas.height = h;
  liveCanvas.getContext('2d').drawImage(source, sx, sy, sw, sh, 0, 0, w, h);
  lastTimestamp = Math.max(lastTimestamp + 1, Math.round(performance.now()));
  const res = lm.detectForVideo(liveCanvas, lastTimestamp);
  return res.landmarks.map((n, p) => packDetection(n, res.worldLandmarks[p], sw, sh));
}
