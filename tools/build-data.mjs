// Build assets/data.js from local source snapshots in data-src/.
//
// Expected inputs (see README "データ更新"):
//   data-src/champions-md.json                 Regulation M-D roster snapshot
//   data-src/showdown/{pokedex,moves,abilities,items,natures}.ts
//   data-src/showdown/champions/{learnsets,moves,abilities,items}.ts
//   data-src/pokeapi/*.csv                     Japanese names
//
// The generated file contains factual game data only (names, numbers,
// learnsets). Battle behaviour is implemented in assets/app.js.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

async function loadTsTable(path) {
  // Node's built-in type stripping imports the Showdown .ts data tables
  // directly. Move/ability hook functions are never called; they are
  // dropped when we pick fields below.
  const mod = await import(pathToFileURL(join(root, path)).href);
  return Object.values(mod)[0];
}

function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows;
  return body.filter(r => r.length > 1).map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

const toId = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');

// --- Japanese names from PokeAPI CSVs (local_language_id 1 = Japanese kana) ---
function jaNames(file, idCol) {
  const map = new Map();
  for (const r of parseCsv(read(`data-src/pokeapi/${file}`))) {
    if (r.local_language_id === '1') map.set(r[idCol], r.name);
  }
  return map;
}
function identifierToJa(csvFile, namesFile, idCol) {
  const names = jaNames(namesFile, idCol);
  const map = new Map();
  for (const r of parseCsv(read(`data-src/pokeapi/${csvFile}`))) {
    const ja = names.get(r.id);
    if (ja) map.set(toId(r.identifier), ja);
  }
  return map;
}
const speciesJa = jaNames('pokemon_species_names.csv', 'pokemon_species_id');
const moveJa = identifierToJa('moves.csv', 'move_names.csv', 'move_id');
const abilityJa = identifierToJa('abilities.csv', 'ability_names.csv', 'ability_id');
const itemJa = identifierToJa('items.csv', 'item_names.csv', 'item_id');

// Champions-only names that PokeAPI does not catalogue yet.
const manualMoveJa = {
  // filled from the missing-name report when new moves appear
};
const manualAbilityJa = {
  megasol: 'メガソーラー',
  dragonize: 'ドラゴンスキン',
  innardsout: 'とびだすなかみ',
  piercingdrill: 'かんつうドリル',
  specialorder: 'とくじょう',
  auraguard: 'はどうのぼうご',
  spicyspray: 'とびだすハバネロ',
  firemane: 'ほのおのたてがみ',
};
const manualItemJa = {
  clefablite: 'ピクシナイト',
  victreebelite: 'ウツボットナイト',
  starminite: 'スターミナイト',
  dragoninite: 'カイリュナイト',
  meganiumite: 'メガニウムナイト',
  feraligite: 'オーダイルナイト',
  skarmorite: 'エアームドナイト',
  froslassite: 'ユキメノコナイト',
  heatranite: 'ヒードラナイト',
  emboarite: 'エンブオナイト',
  excadrite: 'ドリュウズナイト',
  scolipite: 'ペンドラナイト',
  scraftinite: 'ズルズキナイト',
  eelektrossite: 'シビルドナイト',
  chandelurite: 'シャンデラナイト',
  chesnaughtite: 'ブリガロナイト',
  delphoxite: 'マフォクシナイト',
  greninjite: 'ゲッコウガナイト',
  pyroarite: 'カエンジシナイト',
  floettite: 'フラエッテナイト',
  malamarite: 'カラマネナイト',
  barbaracite: 'ガメノデスナイト',
  dragalgite: 'ドラミドナイト',
  hawluchanite: 'ルチャブルナイト',
  drampanite: 'ジジーロナイト',
  falinksite: 'タイレーツナイト',
  raichunitex: 'ライチュウナイトX',
  raichunitey: 'ライチュウナイトY',
  chimechite: 'チリーンナイト',
  absolitez: 'アブソルナイトZ',
  staraptite: 'ムクホークナイト',
  garchompitez: 'ガブリアスナイトZ',
  lucarionitez: 'ルカリオナイトZ',
  golurkite: 'ゴルーグナイト',
  meowsticite: 'ニャオニクスナイト',
  crabominite: 'ケケンカニナイト',
  golisopite: 'グソクムシャナイト',
  scovillainite: 'スコヴィラナイト',
  baxcalibrite: 'セグレイブナイト',
  tatsugirinite: 'シャリタツナイト',
  glimmoranite: 'キラフロルナイト',
};


// With --fetch (or when sources are missing), download the factual source
// tables into data-src/ (gitignored) before generating.
const SOURCE_URLS = {
  'data-src/champions-md.json': [
    'https://raw.githubusercontent.com/Seancheey/PokeDD/main/prisma/data/champions-md.json',
    'https://raw.githubusercontent.com/Seancheey/PokeDD/master/prisma/data/champions-md.json',
  ],
};
for (const name of ['pokedex','moves','abilities','items','natures']) {
  SOURCE_URLS[`data-src/showdown/${name}.ts`] =
    [`https://raw.githubusercontent.com/smogon/pokemon-showdown/master/data/${name}.ts`];
}
for (const name of ['learnsets','moves','abilities','items','formats-data']) {
  SOURCE_URLS[`data-src/showdown/champions/${name}.ts`] =
    [`https://raw.githubusercontent.com/smogon/pokemon-showdown/master/data/mods/champions/${name}.ts`];
}
for (const name of ['pokemon_species_names','move_names','ability_names','item_names','pokemon','pokemon_forms','pokemon_form_names','moves','abilities','items']) {
  SOURCE_URLS[`data-src/pokeapi/${name}.csv`] =
    [`https://raw.githubusercontent.com/PokeAPI/pokeapi/master/data/v2/csv/${name}.csv`];
}
async function fetchSources() {
  for (const [path, urls] of Object.entries(SOURCE_URLS)) {
    let lastError = null;
    for (const url of urls) {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
        console.log(`fetched ${path}`);
        lastError = null;
        break;
      } catch (err) { lastError = err; }
    }
    if (lastError) throw new Error(`failed to fetch ${path}: ${lastError.message}`);
  }
}
if (process.argv.includes('--fetch') || !existsSync(join(root, 'data-src/champions-md.json'))) {
  await fetchSources();
}

const md = JSON.parse(read('data-src/champions-md.json'));
const pokedex = await loadTsTable('data-src/showdown/pokedex.ts');
const baseMoves = await loadTsTable('data-src/showdown/moves.ts');
const champMoves = await loadTsTable('data-src/showdown/champions/moves.ts');
const baseAbilities = await loadTsTable('data-src/showdown/abilities.ts');
const champAbilities = await loadTsTable('data-src/showdown/champions/abilities.ts');
const baseItems = await loadTsTable('data-src/showdown/items.ts');
const champItems = await loadTsTable('data-src/showdown/champions/items.ts');
const learnsets = await loadTsTable('data-src/showdown/champions/learnsets.ts');
const naturesTable = await loadTsTable('data-src/showdown/natures.ts');

function mergeTable(base, mod) {
  const out = { ...base };
  for (const [id, entry] of Object.entries(mod)) {
    if (entry && entry.inherit) {
      const { inherit, ...rest } = entry;
      out[id] = { ...(base[id] || {}), ...rest };
    } else if (entry) {
      out[id] = entry;
    }
  }
  return out;
}
const movesTable = mergeTable(baseMoves, champMoves);
const abilitiesTable = mergeTable(baseAbilities, champAbilities);
const itemsTable = mergeTable(baseItems, champItems);

// Roster slug -> Showdown species id, for forms whose names differ.
const slugToShowdown = {
  'tauros-paldea-aqua-breed': 'taurospaldeaaqua',
  'tauros-paldea-blaze-breed': 'taurospaldeablaze',
  'tauros-paldea-combat-breed': 'taurospaldeacombat',
  'greninja-battle-bond': 'greninjabond',
  'pyroar-male': 'pyroar',
  'meowstic-male': 'meowstic',
  'meowstic-female': 'meowsticf',
  'aegislash-shield': 'aegislash',
  'gourgeist-average': 'gourgeist',
  'lycanroc-midday': 'lycanroc',
  'mimikyu-disguised': 'mimikyu',
  'toxtricity-amped': 'toxtricity',
  'indeedee-male': 'indeedee',
  'indeedee-female': 'indeedeef',
  'morpeko-full-belly': 'morpeko',
  'basculegion-male': 'basculegion',
  'basculegion-female': 'basculegionf',
  'maushold-family-of-four': 'mausholdfour',
  'squawkabilly-green-plumage': 'squawkabilly',
  'squawkabilly-blue-plumage': 'squawkabillyblue',
  'squawkabilly-yellow-plumage': 'squawkabillyyellow',
  'squawkabilly-white-plumage': 'squawkabillywhite',
  'palafin-zero': 'palafin',
  'tatsugiri-curly': 'tatsugiri',
  'meowstic-male-mega': 'meowsticmmega',
  'meowstic-female-mega': 'meowsticfmega',
};
const showdownId = (slug) => slugToShowdown[slug] || toId(slug);

// Japanese form suffixes, keyed by the part after the species slug.
const formSuffixJa = {
  alola: '（アローラのすがた）', galar: '（ガラルのすがた）', hisui: '（ヒスイのすがた）',
  'paldea-aqua-breed': '（パルデアのすがた・ウォーターしゅ）',
  'paldea-blaze-breed': '（パルデアのすがた・ブレイズしゅ）',
  'paldea-combat-breed': '（パルデアのすがた・コンバットしゅ）',
  'battle-bond': '（きずなへんげ）', male: '（オスのすがた）', female: '（メスのすがた）',
  shield: '（シールドフォルム）', eternal: '（えいえんのはな）',
  average: '（ちゅうだましゅ）', large: '（おおだましゅ）', small: '（こだましゅ）', super: '（ギガだましゅ）',
  dusk: '（たそがれのすがた）', midday: '（まひるのすがた）', midnight: '（まよなかのすがた）',
  disguised: '（ばけたすがた）', amped: '（ハイなすがた）', 'low-key': '（ローなすがた）',
  'full-belly': '（まんぷくもよう）', 'family-of-four': '（4ひきかぞく）',
  'blue-plumage': '（ブルーフェザー）', 'green-plumage': '（グリーンフェザー）',
  'white-plumage': '（ホワイトフェザー）', 'yellow-plumage': '（イエローフェザー）',
  zero: '（ナイーブフォルム）', curly: '（そったすがた）', droopy: '（たれたすがた）', stretchy: '（のびたすがた）',
  fan: '（スピンフォルム）', frost: '（フロストフォルム）', heat: '（ヒートフォルム）',
  mow: '（カットフォルム）', wash: '（ウォッシュフォルム）',
};

const missing = { pokemon: [], moves: [], abilities: [], items: [] };

// Expand the single meowstic-mega roster entry into male/female forms:
// they share stats/ability but keep their own learnsets.
const megaSlugs = md.megaForms.flatMap(s =>
  s === 'meowstic-mega' ? ['meowstic-male-mega', 'meowstic-female-mega'] : [s]);

function baseSlugOf(slug) {
  if (slug.endsWith('-mega-x') || slug.endsWith('-mega-y') || slug.endsWith('-mega-z')) return slug.slice(0, -7);
  if (slug.endsWith('-mega')) return slug.slice(0, -5);
  return slug;
}

function learnsetFor(slug) {
  const base = baseSlugOf(slug);
  // Forms without their own learnset (Gourgeist sizes, Squawkabilly
  // colours, Maushold, Mega Floette, ...) inherit the base form's.
  let entry = learnsets[showdownId(base)] || learnsets[showdownId(`${base}-eternal`)];
  let candidate = base;
  while ((!entry || !entry.learnset) && candidate.includes('-')) {
    candidate = candidate.slice(0, candidate.lastIndexOf('-'));
    entry = learnsets[showdownId(candidate)] || learnsets[showdownId(`${candidate}-eternal`)];
  }
  const moves = new Set(entry ? Object.keys(entry.learnset || {}) : []);
  for (const [move, users] of Object.entries(md.learnsetAdditions || {})) {
    if (users.includes(base)) moves.add(toId(move));
  }
  if (md.learnsets && md.learnsets[base]) {
    for (const m of md.learnsets[base]) moves.add(toId(m));
  }
  return [...moves].sort();
}

function japaneseName(slug, dexNum, isMega) {
  const species = speciesJa.get(String(dexNum)) || slug;
  if (isMega) {
    const base = baseSlugOf(slug);
    let suffix = '';
    if (slug.endsWith('-mega-x')) suffix = 'X';
    else if (slug.endsWith('-mega-y')) suffix = 'Y';
    else if (slug.endsWith('-mega-z')) suffix = 'Z';
    let form = '';
    if (base.startsWith('tatsugiri-')) form = formSuffixJa[base.slice('tatsugiri-'.length)] || '';
    if (base === 'meowstic-male') form = '（オスのすがた）';
    if (base === 'meowstic-female') form = '（メスのすがた）';
    return `メガ${species}${suffix}${form}`;
  }
  // Strip the species part: everything after the first hyphen that is a
  // known form suffix. Species slugs with hyphens (mr-mime, porygon-z,
  // kommo-o, mr-rime) have no form suffix.
  const parts = slug.split('-');
  for (let i = 1; i < parts.length; i++) {
    const suffix = parts.slice(i).join('-');
    if (formSuffixJa[suffix]) return species + formSuffixJa[suffix];
  }
  return species;
}

const formOverrides = new Map((md.forms || []).map(f => [f.slug, f]));

function buildPokemon(slug, isMega) {
  const sid = showdownId(slug);
  const entry = pokedex[sid];
  if (!entry) { missing.pokemon.push(slug); return null; }
  const override = formOverrides.get(slug);
  const abilities = [];
  const rawAbilities = override?.ability
    ? { 0: abilitiesTable[toId(override.ability)]?.name || override.ability }
    : entry.abilities || {};
  for (const [slot, name] of Object.entries(rawAbilities)) {
    const aid = toId(name);
    const ja = abilityJa.get(aid) || manualAbilityJa[aid];
    if (!ja) missing.abilities.push(`${aid} (${name})`);
    abilities.push({ id: aid, nameEn: name, nameJa: ja || name, hidden: slot === 'H' });
  }
  const stats = override
    ? { hp: override.hp, atk: override.atk, def: override.def, spa: override.spa, spd: override.spd, spe: override.spe }
    : entry.baseStats;
  return {
    id: slug,
    dex: entry.num,
    nameJa: japaneseName(slug, entry.num, isMega),
    nameEn: entry.name,
    types: override ? [override.type1, override.type2].filter(Boolean).map(t => t[0].toUpperCase() + t.slice(1)) : entry.types,
    baseStats: stats,
    abilities,
    height: entry.heightm ?? null,
    weight: override ? override.weight / 10 : entry.weightkg ?? null,
    mega: isMega,
    baseId: isMega ? baseSlugOf(slug) : null,
    learnset: learnsetFor(slug),
  };
}

const pokemon = [
  ...md.pokemon.map(s => buildPokemon(s, false)),
  ...megaSlugs.map(s => buildPokemon(s, true)),
].filter(Boolean);

// --- Moves actually learnable by the roster ---
const usedMoveIds = new Set(pokemon.flatMap(p => p.learnset));
function championsPp(move) {
  if (move.id === 'protect' || move.id === 'banefulbunker' || move.id === 'kingsshield' ||
      move.id === 'spikyshield' || move.id === 'sandstorm' || move.id === 'snowscape') return 8;
  if (move.id === 'revivalblessing') return 1;
  const pp = Math.min(move.pp || 10, 20);
  return (pp / 5 + 1) * 4;
}
const moves = {};
for (const id of [...usedMoveIds].sort()) {
  const m = movesTable[id];
  if (!m) { missing.moves.push(id); continue; }
  const change = (md.moveChanges || {})[Object.keys(md.moveChanges || {}).find(k => toId(k) === id)] || {};
  const ja = moveJa.get(id) || manualMoveJa[id];
  if (!ja) missing.moves.push(`${id} (${m.name})`);
  const secondary = m.secondary ? {
    chance: change.effectChance ?? m.secondary.chance ?? 100,
    status: m.secondary.status || null,
    volatileStatus: m.secondary.volatileStatus || null,
    boosts: m.secondary.boosts || null,
    self: m.secondary.self ? { boosts: m.secondary.self.boosts || null } : null,
  } : (m.secondaries ? {
    chance: 100,
    list: m.secondaries.map(s => ({
      chance: s.chance ?? 100, status: s.status || null,
      volatileStatus: s.volatileStatus || null, boosts: s.boosts || null,
    })),
  } : null);
  moves[id] = {
    id,
    nameJa: ja || m.name,
    nameEn: m.name,
    type: m.type,
    category: m.category,
    power: m.basePower || 0,
    accuracy: change.accuracy ?? (m.accuracy === true ? null : m.accuracy),
    pp: championsPp({ ...m, id }),
    priority: m.priority || 0,
    target: m.target || 'normal',
    flags: m.flags || {},
    boosts: m.boosts || null,
    status: m.status || null,
    volatileStatus: m.volatileStatus || null,
    heal: m.heal || null,
    drain: m.drain || null,
    recoil: m.recoil || null,
    multihit: m.multihit || null,
    critRatio: m.critRatio || 1,
    willCrit: !!m.willCrit,
    ignoreDefensive: !!m.ignoreDefensive,
    ignoreEvasion: !!m.ignoreEvasion,
    ignoreImmunity: m.ignoreImmunity ?? null,
    ohko: m.ohko || null,
    selfSwitch: m.selfSwitch || null,
    forceSwitch: !!m.forceSwitch,
    weather: m.weather || null,
    terrain: m.terrain || null,
    pseudoWeather: m.pseudoWeather || null,
    sideCondition: m.sideCondition || null,
    self: m.self ? { boosts: m.self.boosts || null, volatileStatus: m.self.volatileStatus || null } : null,
    secondary,
    descEn: m.shortDesc || '',
  };
}

// --- Abilities used by the roster ---
const abilities = {};
for (const p of pokemon) for (const a of p.abilities) {
  if (!abilities[a.id]) {
    abilities[a.id] = {
      id: a.id, nameJa: a.nameJa, nameEn: a.nameEn,
      descEn: abilitiesTable[a.id]?.shortDesc || '',
    };
  }
}

// --- Held items legal in the regulation ---
const items = [];
for (const slug of md.items) {
  const id = toId(slug);
  const entry = itemsTable[id];
  const ja = itemJa.get(id) || manualItemJa[id];
  if (!ja) missing.items.push(`${id} (${slug})`);
  items.push({
    id, slug,
    nameJa: ja || entry?.name || slug,
    nameEn: entry?.name || slug,
    descEn: entry?.shortDesc || '',
    megaStone: entry?.megaStone || null,
  });
}

const natureJa = {
  hardy: 'がんばりや', lonely: 'さみしがり', brave: 'ゆうかん', adamant: 'いじっぱり', naughty: 'やんちゃ',
  bold: 'ずぶとい', docile: 'すなお', relaxed: 'のんき', impish: 'わんぱく', lax: 'のうてんき',
  timid: 'おくびょう', hasty: 'せっかち', serious: 'まじめ', jolly: 'ようき', naive: 'むじゃき',
  modest: 'ひかえめ', mild: 'おっとり', quiet: 'れいせい', bashful: 'てれや', rash: 'うっかりや',
  calm: 'おだやか', gentle: 'おとなしい', sassy: 'なまいき', careful: 'しんちょう', quirky: 'きまぐれ',
};
const natures = Object.entries(naturesTable).map(([id, n]) => ({
  id, nameJa: natureJa[id] || n.name, nameEn: n.name,
  plus: n.plus || null, minus: n.minus || null,
}));

const data = {
  meta: {
    regulation: 'M-D',
    checkedOn: md.checkedOn,
    generatedAt: new Date().toISOString().slice(0, 10),
    counts: { pokemon: pokemon.length, moves: Object.keys(moves).length, abilities: Object.keys(abilities).length, items: items.length },
  },
  pokemon, moves, abilities, items, natures,
};

writeFileSync(join(root, 'assets/data.js'),
  `// Generated by tools/build-data.mjs — do not edit by hand.\nwindow.CHAMPIONS_DATA = ${JSON.stringify(data)};\n`);

console.log('counts', data.meta.counts);
for (const [k, v] of Object.entries(missing)) {
  const uniq = [...new Set(v)];
  if (uniq.length) console.log(`missing ${k} (${uniq.length}):`, uniq.join(', '));
}
const noLearnset = pokemon.filter(p => !p.learnset.length).map(p => p.id);
if (noLearnset.length) console.log('no learnset:', noLearnset.join(', '));
