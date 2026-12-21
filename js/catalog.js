// Catalogue (Aikikai) et connaissances par attaque et par technique, rédigées d'après les descriptions
// usuelles de l'Aikikai, au statut « à valider » : elles servent à contrôler une analyse (rôles,
// première saisie, saisies de la technique, issue pour uke) et à guider le comblement des occultations,
// pas à remplacer ce qui est mesuré. Codes conformes au modèle de données (docs/modele-de-donnees.md).
//
// Saisie attendue : { by: 'uke'|'tori', hand: 'G'|'D'|'any', target: zone de grips.js, side: 'same'|'opposite'|'any' }
//   side = côté de la zone saisie par rapport à la main qui saisit (main droite → poignet droit : 'same').

export const POSITIONS = [
  { id: 'tachi_waza', label: 'Tachi waza' },
  { id: 'hanmi_handachi', label: 'Hanmi handachi' },
  { id: 'suwari_waza', label: 'Suwari waza' },
];

export const ATTACKS = [
  { id: 'katate_dori', label: 'Katate dori', note: 'gyaku hanmi : main d’uke sur le poignet opposé de tori',
    first: [{ by: 'uke', hand: 'any', target: 'poignet', side: 'opposite' }] },
  { id: 'katate_dori_ai_hanmi', label: 'Katate dori (ai hanmi)', note: 'saisie croisée : main droite sur poignet droit',
    first: [{ by: 'uke', hand: 'any', target: 'poignet', side: 'same' }] },
  { id: 'ryote_dori', label: 'Ryōte dori', note: 'les deux mains d’uke sur les deux poignets de tori',
    first: [{ by: 'uke', hand: 'G', target: 'poignet', side: 'opposite' }, { by: 'uke', hand: 'D', target: 'poignet', side: 'opposite' }] },
  { id: 'morote_dori', label: 'Morote dori', note: 'les deux mains d’uke sur un même avant-bras de tori',
    first: [{ by: 'uke', hand: 'G', target: 'poignet|avant-bras', side: 'any' }, { by: 'uke', hand: 'D', target: 'poignet|avant-bras', side: 'any' }] },
  { id: 'kata_dori', label: 'Kata dori', note: 'main d’uke à l’épaule (keikogi) de tori',
    first: [{ by: 'uke', hand: 'any', target: 'épaule|bras', side: 'any' }] },
  { id: 'kata_dori_men_uchi', label: 'Kata dori men uchi', note: 'saisie de l’épaule puis frappe shōmen',
    first: [{ by: 'uke', hand: 'any', target: 'épaule|bras', side: 'any' }] },
  { id: 'mune_dori', label: 'Mune dori', note: 'main d’uke au revers de tori',
    first: [{ by: 'uke', hand: 'any', target: 'revers', side: 'any' }] },
  { id: 'ushiro_ryote_dori', label: 'Ushiro ryōte dori', note: 'par derrière, les deux poignets',
    first: [{ by: 'uke', hand: 'G', target: 'poignet', side: 'same' }, { by: 'uke', hand: 'D', target: 'poignet', side: 'same' }] },
  { id: 'ushiro_ryo_kata_dori', label: 'Ushiro ryō kata dori', note: 'par derrière, les deux épaules',
    first: [{ by: 'uke', hand: 'G', target: 'épaule', side: 'same' }, { by: 'uke', hand: 'D', target: 'épaule', side: 'same' }] },
  { id: 'shomen_uchi', label: 'Shōmen uchi', note: 'frappe verticale ; tori reçoit le bras d’uke',
    first: [{ by: 'tori', hand: 'any', target: 'poignet|avant-bras|coude', side: 'any' }] },
  { id: 'yokomen_uchi', label: 'Yokomen uchi', note: 'frappe oblique à la tempe ; tori reçoit le bras',
    first: [{ by: 'tori', hand: 'any', target: 'poignet|avant-bras|coude', side: 'any' }] },
  { id: 'tsuki_chudan', label: 'Chūdan tsuki', note: 'coup de poing au ventre ; tori dévie le bras',
    first: [{ by: 'tori', hand: 'any', target: 'poignet|avant-bras', side: 'any' }] },
];

// family : 'osae' (uke finit au sol, face contre terre) ou 'nage' (uke chute) ;
// grips : saisies de tori attendues pendant la technique ; orbit : uke tourne autour de tori
// en ura (tenkan) ou par construction de la technique.
export const TECHNIQUES = [
  { id: 'ikkyo', label: 'Ikkyō', family: 'osae', grips: [['poignet|avant-bras'], ['coude']], note: 'poignet et coude du même bras d’uke ; uke au sol sur le ventre, bras tendu' },
  { id: 'nikyo', label: 'Nikyō', family: 'osae', grips: [['poignet|avant-bras'], ['coude|bras']], note: 'poignet fléchi et coude ; uke au sol sur le ventre, bras contre l’épaule de tori' },
  { id: 'sankyo', label: 'Sankyō', family: 'osae', grips: [['poignet|avant-bras'], ['coude|bras']], note: 'main d’uke vrillée vers le haut ; uke au sol sur le ventre' },
  { id: 'yonkyo', label: 'Yonkyō', family: 'osae', grips: [['avant-bras|poignet'], ['avant-bras|poignet']], note: 'pression sur l’avant-bras ; uke au sol sur le ventre' },
  { id: 'gokyo', label: 'Gokyō', family: 'osae', grips: [['poignet|avant-bras'], ['coude']], note: 'saisie inversée du poignet ; uke au sol sur le ventre' },
  { id: 'shiho_nage', label: 'Shihō nage', family: 'nage', orbit: true, grips: [['poignet|avant-bras'], ['poignet|avant-bras']], note: 'les deux mains sur un poignet d’uke ; uke chute en arrière' },
  { id: 'irimi_nage', label: 'Irimi nage', family: 'nage', orbit: true, grips: [['nuque|épaule|tête'], ['tête|revers|avant-bras|bras']], note: 'main à la nuque d’uke, bras devant son visage ; uke chute en arrière' },
  { id: 'kote_gaeshi', label: 'Kote gaeshi', family: 'nage', grips: [['poignet|avant-bras'], ['poignet|avant-bras']], note: 'poignet retourné vers l’extérieur ; uke chute sur le dos, souvent retourné ensuite' },
  { id: 'kaiten_nage', label: 'Kaiten nage', family: 'nage', grips: [['nuque|tête|épaule'], ['poignet|avant-bras']], note: 'main sur la nuque, bras d’uke tourné vers l’avant ; chute avant roulée' },
  { id: 'tenchi_nage', label: 'Tenchi nage', family: 'nage', grips: [], note: 'les mains de tori vont au ciel et à la terre ; chute arrière' },
  { id: 'kokyu_nage', label: 'Kokyū nage', family: 'nage', grips: [], note: 'projection par le mouvement, sans clé articulaire' },
  { id: 'juji_garami', label: 'Jūji garami', family: 'nage', grips: [['poignet|avant-bras'], ['poignet|avant-bras']], note: 'bras d’uke croisés ; chute avant roulée' },
  { id: 'koshi_nage', label: 'Koshi nage', family: 'nage', grips: [['poignet|avant-bras|bras']], note: 'uke passe par-dessus les hanches de tori' },
  { id: 'ude_kime_nage', label: 'Ude kime nage', family: 'nage', grips: [['poignet|avant-bras'], ['coude|bras']], note: 'coude d’uke contrôlé en extension ; chute avant' },
  { id: 'sumi_otoshi', label: 'Sumi otoshi', family: 'nage', grips: [['coude|bras|poignet']], note: 'uke projeté vers l’angle ; chute arrière' },
  { id: 'aiki_otoshi', label: 'Aiki otoshi', family: 'nage', grips: [], note: 'tori soulève les jambes d’uke par derrière ; chute arrière' },
];

export const FORMS = [
  { id: 'omote', label: 'Omote (irimi)' },
  { id: 'ura', label: 'Ura (tenkan)', orbit: true },
];

export const byId = (list, id) => list.find((x) => x.id === id) || null;
const oppositeSide = (s) => (s === 'G' ? 'D' : 'G');
const matchTarget = (pattern, target) => pattern.split('|').some((p) => target.startsWith(p));

/** L'événement de saisie `e` (grips.js) correspond-il à l'attendu `x` ? roles[k] = 'tori'|'uke'. */
export function gripMatches(x, e, roles) {
  if (roles[e.k] !== x.by) return false;
  if (x.hand !== 'any' && x.hand !== e.hand) return false;
  if (!matchTarget(x.target, e.target)) return false;
  const side = e.target.slice(-1);
  if (x.side === 'same' && side !== e.hand) return false;
  if (x.side === 'opposite' && side !== oppositeSide(e.hand)) return false;
  return true;
}
