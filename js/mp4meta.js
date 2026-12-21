// Métadonnées d'un conteneur MP4 / MOV : champs « comment » (©cmt) et « description » (desc)
// de moov/udta/meta/ilst (et la forme QuickTime moov/udta/©cmt). L'outil de téléchargement y écrit
// l'adresse YouTube d'origine. Lecture par tranches : seul l'atome moov est chargé.

const td = new TextDecoder();

async function readBoxes(blob, start, end) {
  const boxes = [];
  let pos = start;
  while (pos + 8 <= end) {
    const h = new DataView(await blob.slice(pos, pos + 16).arrayBuffer());
    let size = h.getUint32(0);
    const type = td.decode(new Uint8Array(h.buffer, 4, 4));
    let hdr = 8;
    if (size === 1) { size = Number(h.getBigUint64(8)); hdr = 16; } else if (size === 0) size = end - pos;
    if (size < hdr) break;
    boxes.push({ type, start: pos, hdr, size });
    pos += size;
  }
  return boxes;
}

function parseChildren(view, start, end) {
  const out = [];
  let pos = start;
  while (pos + 8 <= end) {
    const size = view.getUint32(pos);
    if (size < 8 || pos + size > end) break;
    out.push({ type: String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + pos + 4, 4)), start: pos, size });
    pos += size;
  }
  return out;
}

// Valeur texte d'un élément ilst (atome « data » : type, langue, puis UTF-8).
function itemText(view, box) {
  for (const c of parseChildren(view, box.start + 8, box.start + box.size)) {
    if (c.type === 'data') return td.decode(new Uint8Array(view.buffer, view.byteOffset + c.start + 16, c.size - 16)).trim();
  }
  return null;
}

/** @returns {comment, description, url, youtubeId} (champs absents : null) */
export async function readMp4Tags(blob) {
  const res = { comment: null, description: null, url: null, youtubeId: null };
  try {
    const top = await readBoxes(blob, 0, blob.size);
    const moov = top.find((b) => b.type === 'moov');
    if (!moov || moov.size > 64 * 1024 * 1024) return res;
    const buf = await blob.slice(moov.start, moov.start + moov.size).arrayBuffer();
    const v = new DataView(buf);
    const walk = (start, end, path) => {
      for (const b of parseChildren(v, start, end)) {
        if (b.type === 'udta') walk(b.start + 8, b.start + b.size, [...path, 'udta']);
        else if (b.type === 'meta') walk(b.start + 12, b.start + b.size, [...path, 'meta']); // meta : boîte « pleine »
        else if (b.type === 'ilst') walk(b.start + 8, b.start + b.size, [...path, 'ilst']);
        else if (path.at(-1) === 'ilst' && (b.type === '©cmt' || b.type === 'desc')) {
          const t = itemText(v, b);
          if (t) res[b.type === 'desc' ? 'description' : 'comment'] = t;
        } else if (path.at(-1) === 'udta' && b.type === '©cmt' && !res.comment) {
          // Forme QuickTime : longueur (2 o), langue (2 o), texte.
          const len = v.getUint16(b.start + 8);
          res.comment = td.decode(new Uint8Array(buf, b.start + 12, Math.min(len, b.size - 12))).trim();
        }
      }
    };
    walk(8, buf.byteLength, ['moov']);
  } catch { /* fichier non MP4 ou illisible : pas de métadonnées */ }
  const txt = [res.comment, res.description].filter(Boolean).join(' ');
  const m = /https?:\/\/\S+/.exec(txt);
  res.url = m ? m[0] : null;
  const y = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/.exec(txt);
  res.youtubeId = y ? y[1] : null;
  return res;
}
