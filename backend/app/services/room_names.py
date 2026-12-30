"""What rooms are called in the languages that drawings come in: English, Spanish, Italian, French, German, Portuguese,
Catalan, and the most usual names in Chinese.

The parser asks whether a text on a drawing names a room at all (`ROOM_WORDS`), and the checks before the 3D scene what
kind of room it is. The page translates the names (frontend/src/viewer/roomWords.ts); `tests/test_room_names.py` makes
sure that both know the same ones.
"""

import re


def _names(*languages: str) -> re.Pattern[str]:
    return re.compile("|".join(languages), re.IGNORECASE)


# Any of these in a text of a few words, on whatever layer, makes it a room's name. So words that notes use for other
# things are left out, such as "Scala" (stairs in Italian) and "Gang" (a hallway in German, but switches in English).
ROOM_WORDS = _names(
    r"bed|bath|kitchen|living|dining|office|reception|store|storage|(?<![a-z])hall|corridor|entrance|lobby|toilet",
    r"\bw\.?c\b|laundry|garage|terrace|balcon|patio|closet|call.?center|meeting|conference|study|lounge",
    r"\brooms?\b|family|foyer|\bentry\b|pantry|utility|nursery|powder|porch|\bdeck\b|\bden\b|\bloft\b|suite|studio",
    r"library|\bgym\b|basement|attic|cellar|workshop|vestibule",
    # Spanish
    r"sal[oó]n|comedor|cocina|dormitorio|habitaci|ba[ñn]o|aseo|estar|recibidor|pasillo|terraza|despacho|oficina|almac",
    r"vestidor|lavadero|garaje|entrada|distribuidor|\bsala\b|rec[aá]mara|alcoba|cuarto|cochera|trastero|despensa",
    r"balc[oó]|vest[ií]bulo|recepci[oó]|lavander|jard[ií]n",
    # Italian: a "camera" is a bedroom, but a "security camera" isn't.
    r"soggiorno|salotto|^\W*camer[ae]\b|cameretta|cucina|bagno|pranzo|ingresso|corridoio|disimpegno|ripostiglio",
    r"guardaroba|ufficio|terrazz[ae]\b|magazzino|giardino|\bstanz[ae]\b|\bletto\b|angolo cottura",
    # French
    r"s[ée]jour|chambre|cuisine|\bsalle\b|\bsdb\b|bureau|entr[ée]e|couloir|d[ée]gagement|cellier|buanderie",
    r"d[ée]barras|\brangement|terrasse|grenier|accueil",
    # German
    r"zimmer|k[üu]che|kueche|\bbad\b|\bflur\b|\bdiele\b|wohn|schlaf|b[üu]ro\b|buero|abstell|keller|eingang|windfang",
    r"ankleide|empfang|waschk|waschraum|balkon|garten\b",
    # Portuguese and Catalan
    r"quarto|cozinha|banheiro|varanda|corredor|escrit[óo]rio|su[íi]te|terra[çc]o\b",
    r"cuina|\bbany\b|menjador|passad[íi]s|rebedor|terrassa|safareig|despatx",
    # Chinese and Japanese
    r"[厅廳室卧臥厨廚卫衛厕廁浴]|书房|客房|阳台|陽台|玄[关関]|走廊|车库",
)

BATHROOM = _names(
    r"bath|\bwc\b|w\.c|toilet|restroom|lavatory|shower",
    r"ba[ñn]o|aseo|lavabo|ducha|servicio|sanitari|inodoro",
    r"bagn[oi]\b|\bsdb\b|salle d.? ?eau|\bbains?\b",
    r"\bbad\b|badezimmer|dusch|banheiro|\bbanho\b|\bbanys?\b",
    r"[卫衛厕廁浴]|洗手间",
)
OUTDOOR_ROOM = _names(
    r"balc|terra|veranda|porch|patio|yard|garden|deck|loggia",
    r"jard[ií]|galer[ií]a|porche|p[óo]rtico|tendedero|azotea|giardino|cortile|\bcour\b",
    r"balkon|(?<!kinder)garten\b|\bhof\b|innenhof|varanda|sacada|alpendre|porxo",
    r"[阳陽露]台",
)
# Rooms that others are reached from.
CIRCULATION = _names(
    r"hall|corridor|passage|lobby|foyer|entr|vest[ií]bul|living|lounge",
    r"pasillo|distrib|recib|zagu[aá]n|sal[oó]n|\bsala\b|estar",
    r"corridoio|disimpegno|ingresso|\batrio\b|soggiorno|couloir|d[ée]gagement|s[ée]jour",
    r"\bflur\b|\bgang\b|\bdiele\b|eingang|windfang|wohn|corredor|passad[íi]s|rebedor",
    r"[厅廳]|走廊|过道|玄[关関]",
)

# What a room is, from its name. A name can say several things (open plan: "Cocina-comedor", "Kitchen / Living").
ROOM_TYPES = {
    "bathroom": _names(BATHROOM.pattern, r"en.?suite"),
    "kitchen": _names(
        r"kitchen|pantry|cocin(?:a|eta)|despensa|cucina|cottura|dispensa\b|cuisine",
        r"(?<!wasch)k(?:[üu]|ue)che|\bkoch(?:en|nische)|cozinha|cuina|[厨廚]",
    ),
    "bedroom": _names(
        r"bed|nursery|guest|dormitor|\bdorm\b|habitaci|\bhab\b|alcoba|rec[aá]mara|\bni[ñn]os\b",
        r"^\W*camer[ae]\b|cameretta|\bletto\b|chambre|schlaf|kind(?:er)?(?:zimmer|\b)|\beltern|g[äa]ste?(?:zimmer|\b)",
        r"\bquartos?\b|[卧臥寝]",
    ),
    "living": _names(
        r"living|lounge|family|sitting|dining|sal[oó]n|estar|comedor|\bsala\b(?! de ba)",
        r"soggiorno|salotto|pranzo|s[ée]jour|salle [àa] manger|wohn|\bessen\b|ess(?:zimmer|platz|bereich)",
        r"\bjantar\b|menjador|[厅廳]",
    ),
    "office": _names(
        r"office|study|meeting|conference|despacho|oficina|r[ée]uni[oóõ]|\bjuntas\b|uffici|riunioni|bureau",
        r"b[üu]ros?\b|buero|arbeit(?:en\b|szimmer)|besprechung|escrit[óo]ri|despatx|书房|办公|会议",
    ),
    "studio": _names(r"studio|estudio|loft|monoambiente|monolocale"),
}
