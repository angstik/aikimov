// Coquille de l'application : version et mises à jour, réglages, service worker.
import { APP_VERSION } from './version.js';

const $ = (id) => document.getElementById(id);
const FREQS = [30, 60, 120];
const DEFAULT_FREQ = 30;

// ---------- comparaison de versions (x.y.z) ----------
function cmp(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

async function fetchChangelog() {
  const r = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const data = await r.json();
  if (!data || !Array.isArray(data.history)) throw new Error('journal des changements illisible');
  return data;
}

function renderEntries(list, entries) {
  list.replaceChildren();
  for (const e of entries) {
    const li = document.createElement('li');
    const h = document.createElement('div');
    h.className = 'cl-head';
    h.textContent = `Version ${e.version}`;
    const d = document.createElement('span');
    d.className = 'cl-date';
    d.textContent = e.date ? new Date(`${e.date}T12:00:00`).toLocaleDateString('fr-FR', { dateStyle: 'long' }) : '';
    h.appendChild(d);
    const ul = document.createElement('ul');
    for (const it of e.items || []) {
      const x = document.createElement('li');
      x.textContent = it;
      ul.appendChild(x);
    }
    li.append(h, ul);
    list.appendChild(li);
  }
}

let latest = null;
async function check({ silent = false } = {}) {
  const btn = $('versionBtn');
  const msg = $('versionMsg'), list = $('changelog'), upd = $('updateBtn');
  if (!silent) {
    msg.textContent = 'Recherche d’une mise à jour…';
    list.replaceChildren();
    upd.hidden = true;
  }
  try {
    const data = await fetchChangelog();
    latest = data.version;
    const newer = data.history.filter((e) => cmp(e.version, APP_VERSION) > 0);
    btn.classList.toggle('has-update', newer.length > 0);
    btn.title = newer.length ? `Mise à jour ${latest} disponible` : `Version ${APP_VERSION}, à jour`;
    if (silent) return;
    if (newer.length) {
      msg.textContent = `La version ${latest} est disponible (vous avez la ${APP_VERSION}). Nouveautés :`;
      renderEntries(list, newer);
      upd.hidden = false;
    } else {
      msg.textContent = `Vous avez la dernière version (${APP_VERSION}).`;
      renderEntries(list, data.history);
    }
  } catch (err) {
    if (!silent) msg.textContent = `Impossible de vérifier les mises à jour (${err.message}). Vérifiez la connexion et réessayez.`;
  }
}

async function applyUpdate() {
  const upd = $('updateBtn');
  upd.disabled = true;
  upd.textContent = 'Mise à jour…';
  const reload = () => location.reload();
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
    if (!reg) { reload(); return; }
    navigator.serviceWorker.addEventListener('controllerchange', reload, { once: true });
    await reg.update();
    const sw = reg.waiting || reg.installing;
    if (!sw) { reload(); return; }
    const activate = (w) => w.postMessage({ type: 'SKIP_WAITING' });
    if (sw.state === 'installed') activate(sw);
    else sw.addEventListener('statechange', () => { if (sw.state === 'installed') activate(sw); });
    setTimeout(reload, 8000); // filet de sécurité si l'activation n'arrive pas
  } catch {
    reload();
  }
}

// ---------- réglages ----------
export function defaultFreq() {
  try {
    const v = +localStorage.getItem('aiki.fps');
    return FREQS.includes(v) ? v : DEFAULT_FREQ;
  } catch { return DEFAULT_FREQ; }
}
function setDefaultFreq(v) {
  try { localStorage.setItem('aiki.fps', String(v)); } catch { /* stockage indisponible */ }
  const sel = $('fps');
  if (sel && !sel.dataset.locked) sel.value = String(v);
}

function initSettings() {
  const f = defaultFreq();
  for (const r of document.querySelectorAll('input[name="defFps"]')) {
    r.checked = +r.value === f;
    r.addEventListener('change', () => { if (r.checked) setDefaultFreq(+r.value); });
  }
  $('fps').value = String(f);
  $('settingsBtn').addEventListener('click', () => $('settingsDlg').showModal());
  $('settingsClose').addEventListener('click', () => $('settingsDlg').close());
  $('settingsDlg').addEventListener('click', (e) => { if (e.target === $('settingsDlg')) $('settingsDlg').close(); });
  $('settingsVersion').textContent = APP_VERSION;
}

// ---------- écran de démarrage ----------
function initSplash() {
  const el = $('splash');
  if (!el) return;
  $('splashVer').textContent = `version ${APP_VERSION}`;
  const t0 = performance.now();
  let done = false;
  const hide = () => {
    if (done) return;
    done = true;
    el.classList.add('out');
    setTimeout(() => el.remove(), 600);
  };
  el.addEventListener('click', hide);
  const later = () => setTimeout(hide, Math.max(0, 1200 - (performance.now() - t0)));
  if (document.readyState === 'complete') later(); else addEventListener('load', later, { once: true });
  setTimeout(hide, 4000); // jamais bloquant, même si un chargement traîne
}

// ---------- mobile : commandes de lecture toujours en haut de l'écran ----------
function initMobileControls() {
  const bar = $('mobileControls'), transport = $('transport');
  if (!bar || !transport) return;
  const home = transport.parentNode, next = transport.nextSibling;
  const mq = matchMedia('(max-width: 800px)');
  const place = () => {
    if (mq.matches) { if (transport.parentNode !== bar) bar.appendChild(transport); }
    else if (transport.parentNode !== home) home.insertBefore(transport, next);
    document.documentElement.style.setProperty('--ctl-h', `${mq.matches ? bar.offsetHeight : 0}px`);
  };
  mq.addEventListener('change', place);
  new ResizeObserver(place).observe(bar);
  place();
}

export function initShell() {
  initSplash();
  initMobileControls();
  $('versionBtn').textContent = `v${APP_VERSION}`;
  $('versionBtn').addEventListener('click', () => { $('versionDlg').showModal(); check(); });
  $('versionClose').addEventListener('click', () => $('versionDlg').close());
  $('versionDlg').addEventListener('click', (e) => { if (e.target === $('versionDlg')) $('versionDlg').close(); });
  $('updateBtn').addEventListener('click', applyUpdate);
  initSettings();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => { /* non disponible ici (aperçu, navigateur privé) */ });
  }
  // Vérification discrète au démarrage : un point s'affiche sur le bouton si une mise à jour existe.
  setTimeout(() => check({ silent: true }), 3000);
}
