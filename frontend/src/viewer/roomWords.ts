/*
 * What rooms are called. Drawings come from everywhere and name their rooms in their own language, in capitals or without:
 * "SALÓN COMEDOR", "house entrance", "Küche 2". The page is in English, so the rooms are too.
 */

interface Word {
  english: string;
  /** `which`: "2" or "B", when there are several; `about`: goes before its room in English; `between`: stands between two rooms. */
  kind: "room" | "which" | "about" | "between" | "of";
  foreign: boolean;
}

/** Rooms, by what they are called in English: Spanish, Catalan, Italian, French, Portuguese and German, without their accents. */
const ROOMS: Readonly<Record<string, string>> = {
  "bedroom": "dormitorio, dorm, habitacion, hab, alcoba, recamara, habitacio, camera, camera da letto, stanza da letto, chambre, chambre a coucher, quarto, schlafzimmer, schlafen",
  "bathroom": "bano, cuarto de bano, sala de bano, bany, bagno, stanza da bagno, salle de bain, salle de bains, salle d eau, sdb, banheiro, casa de banho, badezimmer, bad",
  "toilet": "aseo, servicio, inodoro, lavabo, toilette, toilettes, lavabo de visitas, sanitario",
  "kitchen": "cocina, cuina, cucina, cuisine, cozinha, kuche, kueche, kochen",
  "kitchenette": "cocineta, office cocina, angolo cottura, coin cuisine, kochnische",
  "living room": "salon, sala, sala de estar, sala d estar, estar, cuarto de estar, soggiorno, salotto, sejour, salle de sejour, wohnzimmer, wohnen, wohn",
  "dining room": "comedor, menjador, sala da pranzo, pranzo, salle a manger, sala de jantar, jantar, esszimmer, essen, essplatz",
  "living and dining room": "wohn esszimmer, wohn essbereich",
  "children's room": "cameretta, cuarto de los ninos, cuarto de ninos, chambre d enfant, chambre enfant, chambre enfants, kinderzimmer, kind",
  "room": "cuarto, stanza, zimmer",
  "study": "estudio, sala de estudio, arbeitszimmer, arbeiten",
  "office": "oficina, despacho, despatx, ufficio, bureau, escritorio, escritoria, buro, buero",
  "offices": "oficinas, despachos, uffici, bureaux, buros, bueros",
  "meeting room": "sala de reuniones, sala reuniones, sala de juntas, sala riunioni, salle de reunion, sala de reunioes, besprechung, besprechungsraum",
  "waiting room": "sala de espera, sala d attesa, sala attesa, salle d attente, wartezimmer, wartebereich",
  "reception": "recepcion, recepcio, reception, accueil, recepcao, empfang, rezeption",
  "hallway": "pasillo, distribuidor, passadis, corridoio, disimpegno, couloir, degagement, corredor, flur, gang",
  "entrance hall": "hall de entrada, hall d entrada, hall d ingresso, hall d entree",
  "entrance": "entrada, recibidor, vestibulo, zaguan, rebedor, ingresso, atrio, entree, vestibule, eingang, eingangsbereich, diele, windfang",
  "stairs": "escalera, escaleras, escala, scala, scale, vano scala, escalier, escaliers, escada, escadas, treppe, treppenhaus",
  "elevator": "ascensor, ascensore, ascenseur, elevador, aufzug",
  "laundry": "lavadero, lavanderia, cuarto de lavado, safareig, buanderie, area de servico, waschkuche, waschraum, hauswirtschaftsraum, hwr",
  "pantry": "despensa, alacena, rebost, dispensa, cellier, garde manger, speisekammer, vorratsraum, vorrat",
  "storage": "trastero, almacen, bodega, deposito, cuarto trastero, traster, magatzem, ripostiglio, magazzino, cantina, debarras, rangement, arrumos, arrecadacao, abstellraum, abstellkammer, abstell, lager",
  "walk-in closet": "vestidor, vestier, cabina armadio, guardaroba, dressing, ankleide, ankleidezimmer, ankleideraum",
  "cloakroom": "guardarropa, garderobe, vestiaire",
  "closet": "armario, ropero, armadio, placard, roupeiro",
  "changing room": "vestuario, vestuarios, spogliatoio, spogliatoi, vestiaires, umkleide, umkleideraum",
  "terrace": "terraza, terrassa, terrazza, terrazzo, terrasse, terraco, dachterrasse",
  "balcony": "balcon, balco, balcone, varanda, sacada, balkon",
  "porch": "porche, portico, porxo, alpendre",
  "courtyard": "cortile, cour, innenhof, hof",
  "light well": "patio de luces, patio de luz, cavedio, chiostrina, lichtschacht, lichthof",
  "garden": "jardin, jardi, giardino, jardim, garten",
  "pool": "piscina, piscine, pileta, schwimmbad",
  "garage": "garaje, garatge, cochera, garagem, autorimessa",
  "basement": "sotano, soterrani, seminterrato, sous sol, porao, keller",
  "attic": "atico, buhardilla, desvan, golfes, mansarda, soffitta, sottotetto, grenier, combles, dachboden",
  "boiler room": "cuarto de calderas, sala de calderas, locale caldaia, centrale termica, chaufferie, heizraum, heizung, heizungsraum",
  "utility room": "sala tecnica, cuarto de instalaciones, cuarto tecnico, locale tecnico, local technique, technikraum, technik, haustechnik",
  "library": "biblioteca, bibliotheque, bibliothek",
  "workshop": "taller, laboratorio, atelier, oficina mecanica, werkstatt",
  "store": "tienda, negozio, magasin, boutique, loja, laden",
  "classroom": "aula, salle de classe, sala de aula, klassenzimmer",
  "gym": "gimnasio, gimnas, palestra, salle de sport, academia, fitnessraum",
};

/** What is said about a room: it goes before it in English. */
const ABOUT: Readonly<Record<string, string>> = {
  "main": "principal, ppal, principale, padronale, parental, parentale, eltern",
  "double": "doble, matrimonio, matrimonial, matrimoniale, doppia, double, casal",
  "single": "sencilla, singola, solteiro",
  "guest": "invitados, huespedes, visitas, visita, ospiti, ospite, amis, invites, visitantes, gaste, gast",
  "children's": "infantil, ninos, nino, ninas, nina, bambini, bambino, enfants, enfant, crianca, criancas, kinder",
  "service": "servicio, servizio, servico",
  "small": "pequeno, pequena, piccolo, piccola, petit, petite, klein, kleine, kleines",
  "large": "grande, gross, grosse, grosses",
  "covered": "cubierta, cubierto, coperto, coperta, couvert, couverte, coberta, coberto",
  "en-suite": "en suite, ensuite, suite",
};

/** English words that may stand beside the others ("Living comedor"). */
const ENGLISH = {
  room: `
    bedroom, bathroom, bath, toilet, restroom, powder room, shower, shower room, kitchen, kitchenette, living room, living, lounge, family room,
    dining room, dining, room, study, office, offices, meeting room, conference room, waiting room, reception, lobby, hall, hallway, corridor,
    entrance, entry, foyer, house entrance, stairs, laundry, pantry, store, storage, storeroom, closet, walk-in closet, terrace, balcony, porch, patio,
    garden, yard, garage, basement, attic, utility room, library, gym, studio, loft, nursery, playroom, call center, bar, wc, den, deck, light well, copy room`,
  about: "main, master, guest, double, single, small, large, front, back, open, twin, twins, kids, private, public",
};
const BETWEEN = "/, y, e, i, et, und, and, con, avec, com, mit, amb";
const OF = "de, del, de la, de las, de los, de l, d, di, della, dello, dei, da, do, dos, das, du, des, la, el, las, los, le, les, lo, il, l, a, en, fur, der, die, num, numero, nr, of, the, for";

const WORDS = new Map<string, Word>();
let longest = 1; // words in a phrase
const learn = (phrases: string, kind: Word["kind"], english: string | null) => {
  for (const phrase of phrases.split(",").map((one) => plain(one).join(" "))) {
    if (WORDS.has(phrase)) continue;
    WORDS.set(phrase, { english: english ?? phrase, kind, foreign: english !== null });
    longest = Math.max(longest, phrase.split(" ").length);
  }
};
// English first: what is a word in both stays what it is in English ("studio", "patio").
learn(ENGLISH.room, "room", null);
learn(ENGLISH.about, "about", null);
for (const [english, phrases] of Object.entries(ROOMS)) learn(phrases, "room", english);
for (const [english, phrases] of Object.entries(ABOUT)) learn(phrases, "about", english);
learn(BETWEEN, "between", null);
learn(OF, "of", null);
const IN_FULL = { living: "living room", dining: "dining room", "walk in closet": "walk-in closet", wc: "WC" };
for (const [phrase, english] of Object.entries(IN_FULL)) WORDS.get(phrase)!.english = english;

/** Which one of several a room is: "2", "2.1", "2A", "B", "IV". */
const WHICH = /^(\d+([.]\d+)?[a-z]?|[a-z]\d*|i{1,3}|iv|vi{0,3})$/i;
/** Stay as they are in a name that is otherwise written small. */
const CAPITALS = /^(wc|tv|ac|it|vip)$/i;

/** The words of a name in small letters without accents, and "/" for each sign that stands between two rooms. */
function plain(name: string): string[] {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replaceAll("ß", "ss")
    .toLowerCase()
    .replace(/\d+([.,]\d+)?\s*(m2|m²|mq|qm|sqm)(?![a-z0-9])/g, " ") // the floor area, which is measured here
    .replace(/[/+&,;]|\s[-–—]\s/g, " / ")
    .replace(/\.(?!\d)/g, " ") // "Dorm. 2", but "2.1"
    .split(/[\s'’´`()_:–—-]+/)
    .filter(Boolean);
}

/** Every word of a name, or null when there is one we don't know. */
function read(name: string): Word[] | null {
  const words = plain(name);
  const known: Word[] = [];
  for (let i = 0; i < words.length; ) {
    let n = Math.min(longest, words.length - i);
    let word: Word | undefined;
    for (; n; n--) {
      word = WORDS.get(words.slice(i, i + n).join(" "));
      // A letter at the end says which one it is: "Dormitorio A".
      const last = i > 0 && i + n === words.length;
      if (word && !(last && (word.kind === "between" || word.kind === "of"))) break;
      word = undefined;
    }
    if (!word && i > 0 && WHICH.test(words[i])) [word, n] = [{ english: words[i].toUpperCase(), kind: "which", foreign: false }, 1];
    if (!word) return null;
    known.push(word);
    i += n;
  }
  return known;
}

/** A room's name as the page writes it: in English when we know all of its words, or else as it is in the drawing. */
export function roomName(written: string): string {
  const name = written.replace(/\s+/g, " ").trim();
  const known = read(name);
  const isEnglish = known?.some(({ english, foreign }) => !foreign && english === "room"); // "Camera room"
  if (known && !isEnglish && known.some(({ kind }) => kind === "room") && known.some(({ foreign }) => foreign)) return capital(translated(known));
  // "SALA VIP" and "Living Room" become "Sala VIP" and "Living room", but "Anna's Room" is a name.
  if (!known && name !== name.toUpperCase()) return capital(name);
  const evenly = name.split(" ").map((word, i) => (CAPITALS.test(word) ? word.toUpperCase() : i > 0 && WHICH.test(word) ? word : word.toLowerCase()));
  return capital(evenly.join(" "));
}

function translated(known: readonly Word[]): string {
  // Each room with what is said about it before it, and which one it is behind it.
  const rooms: { about: string[]; room: string; which: string }[] = [];
  let about: string[] = [];
  for (const { kind, english } of known) {
    const last = rooms.at(-1);
    if (kind === "room") {
      rooms.push({ about, room: english, which: "" });
      about = [];
    } else if (kind === "which" && last) last.which = ` ${english}`;
    else if (kind === "about") (last?.about ?? about).push(english);
  }
  const names = [...new Set(rooms.map(({ about, room, which }) => [...about, room].join(" ") + which))];
  if (names.length > 2) return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  // "living room and dining room" is said shorter.
  return names.join(" and ").replace(/ room( and .* room)$/, "$1");
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
