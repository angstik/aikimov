// Figures schématiques pour les maquettes : silhouettes filaires (vidéo) et volumes simples (3D).
// Pas de vraies images : les maquettes sont publiées avec l'application.

const POSES = {
  // [tête x,y], cou, épaules G/D, coudes, poignets, hanches, genoux, chevilles (unités ~ 1 = 1 m, y vers le haut)
  stand: { h: [0, 1.62], n: [0, 1.45], s: [[-0.18, 1.42], [0.18, 1.42]], e: [[-0.24, 1.15], [0.3, 1.18]], w: [[-0.22, 0.92], [0.5, 1.1]], p: [[-0.1, 0.95], [0.1, 0.95]], k: [[-0.16, 0.5], [0.18, 0.52]], a: [[-0.22, 0.06], [0.28, 0.06]] },
  strike: { h: [0, 1.6], n: [0, 1.43], s: [[-0.16, 1.4], [0.16, 1.42]], e: [[-0.25, 1.15], [0.26, 1.7]], w: [[-0.2, 0.95], [0.42, 1.95]], p: [[-0.1, 0.93], [0.1, 0.93]], k: [[-0.2, 0.5], [0.22, 0.5]], a: [[-0.3, 0.06], [0.34, 0.06]] },
  kneel: { h: [0.15, 1.05], n: [0.1, 0.9], s: [[-0.05, 0.88], [0.25, 0.86]], e: [[0.1, 0.62], [0.45, 0.62]], w: [[0.35, 0.45], [0.6, 0.42]], p: [[-0.05, 0.55], [0.12, 0.55]], k: [[0.05, 0.1], [0.28, 0.12]], a: [[-0.35, 0.06], [-0.2, 0.06]] },
  prone: { h: [1.0, 0.12], n: [0.82, 0.13], s: [[0.78, 0.2], [0.78, 0.08]], e: [[0.95, 0.35], [0.6, 0.06]], w: [[1.1, 0.5], [0.45, 0.05]], p: [[0.2, 0.15], [0.2, 0.08]], k: [[-0.25, 0.1], [-0.25, 0.06]], a: [[-0.7, 0.08], [-0.7, 0.05]] },
};

function lines(P) {
  const L = [];
  const seg = (a, b, side) => L.push([a, b, side]);
  seg(P.h, P.n, 'c');
  for (let i = 0; i < 2; i++) {
    const side = i ? 'r' : 'l';
    seg(P.n, P.s[i], 'c'); seg(P.s[i], P.e[i], side); seg(P.e[i], P.w[i], side);
    seg(P.s[i], P.p[i], 'c'); seg(P.p[i], P.k[i], side); seg(P.k[i], P.a[i], side);
  }
  seg(P.p[0], P.p[1], 'c');
  return L;
}

/** Silhouette filaire SVG. ox, oy : position du sol (px) ; sc : px par mètre ; flip : regarde à gauche. */
export function wire(pose, { ox, oy, sc, color, flip = false, dash = false, width = 3 }) {
  const P = POSES[pose];
  const X = (p) => ox + (flip ? -p[0] : p[0]) * sc, Y = (p) => oy - p[1] * sc;
  let s = '';
  for (const [a, b, side] of lines(P)) {
    s += `<line x1="${X(a)}" y1="${Y(a)}" x2="${X(b)}" y2="${Y(b)}" stroke="${color}" stroke-width="${width}" stroke-linecap="round" ${side === 'r' ? 'stroke-opacity=".55"' : ''} ${dash ? 'stroke-dasharray="5 5"' : ''}/>`;
  }
  s += `<circle cx="${X(P.h)}" cy="${Y(P.h)}" r="${0.1 * sc}" fill="none" stroke="${color}" stroke-width="${width}" ${dash ? 'stroke-dasharray="5 5"' : ''}/>`;
  return s;
}

/** Volumes simples (vue 3D) : capsules épaisses + ombre au sol. */
export function vol(pose, { ox, oy, sc, color, flip = false, alpha = 1 }) {
  const P = POSES[pose];
  const X = (p) => ox + (flip ? -p[0] : p[0]) * sc, Y = (p) => oy - p[1] * sc;
  let s = `<ellipse cx="${ox + (flip ? -1 : 1) * (pose === 'prone' ? 0.2 : 0) * sc}" cy="${oy + 4}" rx="${(pose === 'prone' ? 0.9 : 0.35) * sc}" ry="${0.06 * sc}" fill="#0002"/>`;
  const R = { c: 0.11, l: 0.07, r: 0.07 };
  for (const [a, b, side] of lines(P)) {
    s += `<line x1="${X(a)}" y1="${Y(a)}" x2="${X(b)}" y2="${Y(b)}" stroke="${color}" stroke-width="${R[side] * sc}" stroke-linecap="round" opacity="${alpha * (side === 'r' ? 0.7 : 1)}"/>`;
  }
  s += `<circle cx="${X(P.h)}" cy="${Y(P.h)}" r="${0.11 * sc}" fill="#e3bd9a" opacity="${alpha}"/>`;
  return s;
}

// Insère le dessin sous les annotations déjà présentes dans le panneau.
function put(el, svg) {
  el.querySelector(':scope > svg')?.remove();
  if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
  el.insertAdjacentHTML('afterbegin', svg);
}

/** Scène « vidéo » : fond sombre, deux silhouettes, superposition filaire. */
export function videoScene(el, { a = 'strike', b = 'stand', wires = true, dashB = false, w = 390, h = 220, extra = '' } = {}) {
  const sc = h / 2.2;
  put(el, `<svg viewBox="0 0 ${w} ${h}" width="100%" height="100%" preserveAspectRatio="xMidYMid slice" style="position:absolute;inset:0">
    <rect width="${w}" height="${h}" fill="#2a2d33"/><rect y="${h * 0.78}" width="${w}" height="${h * 0.22}" fill="#3a3528"/>
    ${vol(a, { ox: w * 0.4, oy: h * 0.9, sc, color: '#cfd3da', alpha: 0.35 })}${vol(b, { ox: w * 0.6, oy: h * 0.9, sc, color: '#cfd3da', alpha: 0.35, flip: true })}
    ${wires ? wire(a, { ox: w * 0.4, oy: h * 0.9, sc, color: '#3987e5' }) + wire(b, { ox: w * 0.6, oy: h * 0.9, sc, color: '#eb6834', flip: true, dash: dashB }) : ''}
    ${extra}</svg>`);
}

/** Scène 3D : sol quadrillé en perspective, deux pratiquants en volumes. */
export function scene3d(el, { a = 'strike', b = 'stand', w = 390, h = 220, alphaB = 1, grip = null } = {}) {
  const sc = h / 2.4;
  let grid = '';
  for (let i = -6; i <= 6; i++) grid += `<line x1="${w / 2 + i * w * 0.06}" y1="${h * 0.62}" x2="${w / 2 + i * w * 0.16}" y2="${h}" stroke="#0001"/>`;
  for (let j = 0; j < 6; j++) { const y = h * 0.62 + (h * 0.38) * (j / 5) ** 1.4; grid += `<line x1="0" y1="${y}" x2="${w}" y2="${y}" stroke="#0001"/>`; }
  put(el, `<svg viewBox="0 0 ${w} ${h}" width="100%" height="100%" preserveAspectRatio="xMidYMid meet" style="position:absolute;inset:0">
    <rect width="${w}" height="${h}" fill="#e9e8e3"/>${grid}
    ${vol(a, { ox: w * 0.42, oy: h * 0.88, sc, color: '#2a78d6' })}${vol(b, { ox: w * 0.6, oy: h * 0.84, sc: sc * 0.92, color: '#eb6834', flip: true, alpha: alphaB })}
    ${grip ? `<circle cx="${grip[0] * w}" cy="${grip[1] * h}" r="7" fill="#f2c200" stroke="#000" stroke-width="1"/>` : ''}
  </svg>`);
}

/** Frise du déroulé : phases, saisies, alertes, curseur. */
export function timeline(el, { phases = [[0, 0.12, 'approche', 'Approche'], [0.12, 0.5, 'technique', 'Technique'], [0.5, 1, 'osae', 'Immobilisation']], marks = [], cur = 0.35 } = {}) {
  el.className = 'timeline';
  el.innerHTML = phases.map(([a, b, t, l]) => `<div class="ph ${t}" style="left:${a * 100}%;width:calc(${(b - a) * 100}% - 2px)">${l}</div>`).join('') +
    '<div class="track"></div>' +
    marks.map(([x, c]) => `<div class="mk" style="left:${x * 100}%;background:${c}"></div>`).join('') +
    `<div class="cur" style="left:${cur * 100}%"></div>`;
}

// Onglets et sélecteurs de démonstration : un clic change l'élément actif du groupe.
document.addEventListener('click', (e) => {
  const t = e.target.closest('.tabs span, .modes span, [data-group] .chip');
  if (!t) return;
  [...t.parentElement.children].forEach((c) => c.classList.toggle('on', c === t));
  const target = t.dataset.show;
  if (target) {
    const root = t.closest('.phone, .desktop');
    root.querySelectorAll('[data-pane]').forEach((p) => { p.hidden = p.dataset.pane !== target; });
  }
});
