/* Pokémon Champions battle engine (1v1 singles, level 50).
 *
 * Implements the Champions stat-point system (66 total / 32 per stat),
 * the standard damage formula with Champions PP/status tweaks, and a
 * broad subset of move, ability and item effects. Effects that only
 * matter with switching or doubles partners are logged as no-ops.
 * Pure logic only: no DOM access, so it can be unit-tested in Node.
 */
(function (global) {
'use strict';

const TYPES = ['Normal','Fire','Water','Electric','Grass','Ice','Fighting','Poison','Ground','Flying','Psychic','Bug','Rock','Ghost','Dragon','Dark','Steel','Fairy'];
const TYPE_JA = { Normal:'ノーマル', Fire:'ほのお', Water:'みず', Electric:'でんき', Grass:'くさ', Ice:'こおり', Fighting:'かくとう', Poison:'どく', Ground:'じめん', Flying:'ひこう', Psychic:'エスパー', Bug:'むし', Rock:'いわ', Ghost:'ゴースト', Dragon:'ドラゴン', Dark:'あく', Steel:'はがね', Fairy:'フェアリー' };
const TYPE_COLORS = { Normal:'#a8a77a', Fire:'#ee8130', Water:'#6390f0', Electric:'#f7d02c', Grass:'#7ac74c', Ice:'#96d9d6', Fighting:'#c22e28', Poison:'#a33ea1', Ground:'#e2bf65', Flying:'#a98ff3', Psychic:'#f95587', Bug:'#a6b91a', Rock:'#b6a136', Ghost:'#735797', Dragon:'#6f35fc', Dark:'#705746', Steel:'#b7b7ce', Fairy:'#d685ad' };
// Attacking type -> { defending type: multiplier } for non-neutral matchups.
const TYPE_CHART = {
  Normal: { Rock:.5, Ghost:0, Steel:.5 },
  Fire: { Fire:.5, Water:.5, Grass:2, Ice:2, Bug:2, Rock:.5, Dragon:.5, Steel:2 },
  Water: { Fire:2, Water:.5, Grass:.5, Ground:2, Rock:2, Dragon:.5 },
  Electric: { Water:2, Electric:.5, Grass:.5, Ground:0, Flying:2, Dragon:.5 },
  Grass: { Fire:.5, Water:2, Grass:.5, Poison:.5, Ground:2, Flying:.5, Bug:.5, Rock:2, Dragon:.5, Steel:.5 },
  Ice: { Fire:.5, Water:.5, Grass:2, Ice:.5, Ground:2, Flying:2, Dragon:2, Steel:.5 },
  Fighting: { Normal:2, Ice:2, Poison:.5, Flying:.5, Psychic:.5, Bug:.5, Rock:2, Ghost:0, Dark:2, Steel:2, Fairy:.5 },
  Poison: { Grass:2, Poison:.5, Ground:.5, Rock:.5, Ghost:.5, Steel:0, Fairy:2 },
  Ground: { Fire:2, Electric:2, Grass:.5, Poison:2, Flying:0, Bug:.5, Rock:2, Steel:2 },
  Flying: { Electric:.5, Grass:2, Fighting:2, Bug:2, Rock:.5, Steel:.5 },
  Psychic: { Fighting:2, Poison:2, Psychic:.5, Dark:0, Steel:.5 },
  Bug: { Fire:.5, Grass:2, Fighting:.5, Poison:.5, Flying:.5, Psychic:2, Ghost:.5, Dark:2, Steel:.5, Fairy:.5 },
  Rock: { Fire:2, Ice:2, Fighting:.5, Ground:.5, Flying:2, Bug:2, Steel:.5 },
  Ghost: { Normal:0, Psychic:2, Ghost:2, Dark:.5 },
  Dragon: { Dragon:2, Steel:.5, Fairy:0 },
  Dark: { Fighting:.5, Psychic:2, Ghost:2, Dark:.5, Fairy:.5 },
  Steel: { Fire:.5, Water:.5, Electric:.5, Ice:2, Rock:2, Steel:.5, Fairy:2 },
  Fairy: { Fire:.5, Fighting:2, Poison:.5, Dragon:2, Dark:2, Steel:.5 },
};
const STATS = ['hp','atk','def','spa','spd','spe'];
const STAT_JA = { hp:'HP', atk:'こうげき', def:'ぼうぎょ', spa:'とくこう', spd:'とくぼう', spe:'すばやさ', acc:'命中率', eva:'回避率' };
const STATUS_JA = { brn:'やけど', par:'まひ', psn:'どく', tox:'もうどく', slp:'ねむり', frz:'こおり' };

function generationOf(dex) {
  const bounds = [151,251,386,493,649,721,809,905,1025];
  for (let i = 0; i < bounds.length; i++) if (dex <= bounds[i]) return i + 1;
  return 9;
}
function typeEffectiveness(moveType, defenderTypes, opts = {}) {
  let mult = 1;
  for (const t of defenderTypes) {
    let m = (TYPE_CHART[moveType] || {})[t] ?? 1;
    if (opts.ignoreImmunity && m === 0) m = 1;
    if (opts.freezeDry && moveType === 'Ice' && t === 'Water') m = 2;
    if (opts.scrappy && (moveType === 'Normal' || moveType === 'Fighting') && t === 'Ghost') m = 1;
    mult *= m;
  }
  if (opts.ringTarget && mult === 0) mult = 1;
  return mult;
}
function natureMult(nature, stat) {
  if (!nature || stat === 'hp') return 1;
  if (nature.plus === stat) return 1.1;
  if (nature.minus === stat) return 0.9;
  return 1;
}
/* Champions: level 50, IVs fixed at 31, stat points add directly. */
function realStats(pokemon, nature, sp = {}) {
  const out = {};
  for (const s of STATS) {
    const points = Math.max(0, Math.min(32, sp[s] || 0));
    out[s] = s === 'hp'
      ? pokemon.baseStats.hp + 75 + points
      : Math.floor((pokemon.baseStats[s] + 20 + points) * natureMult(nature, s));
  }
  return out;
}
function stageMult(stage) {
  const s = Math.max(-6, Math.min(6, stage || 0));
  return s >= 0 ? (2 + s) / 2 : 2 / (2 - s);
}
function accStageMult(stage) {
  const s = Math.max(-6, Math.min(6, stage || 0));
  return s >= 0 ? (3 + s) / 3 : 3 / (3 - s);
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const has = (arr, v) => Array.isArray(arr) && arr.includes(v);

/* ---------------- battler / battle state ---------------- */

function findPokemon(data, id) { return data.pokemon.find(p => p.id === id); }
function findNature(data, id) { return data.natures.find(n => n.id === id) || data.natures[0]; }
function findItem(data, id) { return data.items.find(i => i.id === id) || null; }

function megaFormFor(data, pokemon, item) {
  if (!item || !item.megaStone || pokemon.mega) return null;
  const targets = Object.values(item.megaStone);
  return data.pokemon.find(p => p.mega && p.baseId === pokemon.id &&
    targets.some(t => t.toLowerCase().replace(/[^a-z0-9]/g, '') ===
      p.nameEn.toLowerCase().replace(/[^a-z0-9]/g, ''))) || null;
}

function createBattler(data, config, side) {
  const pokemon = findPokemon(data, config.pokemonId);
  if (!pokemon) throw new Error(`unknown pokemon: ${config.pokemonId}`);
  const nature = findNature(data, config.natureId);
  const item = config.itemId ? findItem(data, config.itemId) : null;
  const abilityId = config.abilityId || pokemon.abilities[0]?.id;
  const stats = realStats(pokemon, nature, config.sp);
  const pp = {};
  for (const moveId of config.moves || []) {
    if (moveId && data.moves[moveId]) pp[moveId] = data.moves[moveId].pp;
  }
  return {
    side, data, config: { ...config },
    pokemon, basePokemon: pokemon, nature,
    item, itemUsed: false, abilityId,
    stats, maxHp: stats.hp, hp: stats.hp,
    status: null, statusTurns: 0, toxicCounter: 0,
    stages: { atk:0, def:0, spa:0, spd:0, spe:0, acc:0, eva:0 },
    volatile: {},
    pp, choiceLock: null, lastMove: null, lastMoveFailed: false,
    protectChain: 0, megaEvolved: false, megaForm: megaFormFor(data, pokemon, item),
    disguiseBroken: false, stance: 'shield', transformed: false,
    flashFire: false, charged: false, stockpile: 0, perish: null,
    wish: null, turnsActive: 0, fainted: false, cameFromSwitch: true,
    custap: false, micle: false, unburden: false, slowStartTurns: 0,
    typesOverride: null, weightOverride: null, abilitySuppressed: false,
    statsOverride: null, baseStatsOverride: null,
  };
}
function battlerTypes(b) { return b.typesOverride || b.pokemon.types; }
function battlerWeight(b) {
  let w = b.weightOverride ?? b.pokemon.weight ?? 10;
  if (b.abilityId === 'lightmetal') w /= 2;
  if (b.abilityId === 'heavymetal') w *= 2;
  if (b.item?.id === 'floatstone') w /= 2;
  return w;
}
function isGrounded(b, field) {
  if (b.volatile.magnetrise || b.volatile.telekinesis) return false;
  if (b.item?.id === 'ironball') return true;
  if (has(battlerTypes(b), 'Flying')) return false;
  if (b.abilityId === 'levitate' && !b.abilitySuppressed) return false;
  if (b.item?.id === 'airballoon') return false;
  if (field?.gravity) return true;
  return true;
}
function weatherOf(battle, battler) {
  const w = battle.field.weather?.id || null;
  if (!w) return null;
  const suppressors = ['airlock','cloudnine','deltastream','desolateland','primordialsea'];
  if (battle.battlers.some(b => !b.fainted && suppressors.includes(b.abilityId))) return null;
  if (battler && battler.abilityId === 'megasol') return 'sun';
  return w;
}
function effectiveStat(battle, b, stat, opts = {}) {
  let value = (b.statsOverride || b.stats)[stat];
  let stage = b.stages[stat] || 0;
  if (opts.ignoreStages) stage = 0;
  if (opts.crit && ((stat === 'atk' || stat === 'spa') && stage < 0)) stage = 0;
  if (opts.crit && ((stat === 'def' || stat === 'spd') && stage > 0)) stage = 0;
  if (b.abilityId === 'unaware' && opts.forDamage && opts.role === 'attacker') stage = 0;
  value = Math.floor(value * stageMult(stage));
  const weather = weatherOf(battle, b);
  const terrain = battle.field.terrain?.id;
  if (stat === 'spe') {
    if (b.status === 'par' && b.abilityId !== 'quickfeet') value = Math.floor(value * 0.5);
    if (b.item?.id === 'choicescarf') value = Math.floor(value * 1.5);
    if (b.item?.id === 'ironball' || b.item?.id === 'machobrace' || b.item?.id === 'poweranklet') value = Math.floor(value * 0.5);
    if (b.abilityId === 'chlorophyll' && weather === 'sun') value *= 2;
    if (b.abilityId === 'swiftswim' && weather === 'rain') value *= 2;
    if (b.abilityId === 'sandrush' && weather === 'sand') value *= 2;
    if (b.abilityId === 'slushrush' && weather === 'snow') value *= 2;
    if (b.abilityId === 'surgesurfer' && terrain === 'electric') value *= 2;
    if (b.abilityId === 'quickfeet' && b.status) value = Math.floor(value * 1.5);
    if (b.abilityId === 'unburden' && b.unburden) value *= 2;
    if (b.abilityId === 'slowstart' && b.slowStartTurns < 5) value = Math.floor(value * 0.5);
    if (battle.field.sides[b.side].tailwind) value *= 2;
    if (b.volatile.quash) value = 0;
  }
  if (stat === 'atk') {
    if (b.abilityId === 'hugepower' || b.abilityId === 'purepower') value *= 2;
    if (b.abilityId === 'hustle') value = Math.floor(value * 1.5);
    if (b.abilityId === 'guts' && b.status) value = Math.floor(value * 1.5);
    if (b.abilityId === 'slowstart' && b.slowStartTurns < 5) value = Math.floor(value * 0.5);
    if (b.abilityId === 'defeatist' && b.hp <= b.maxHp / 2) value = Math.floor(value * 0.5);
    if (b.abilityId === 'flowergift' && weather === 'sun') value = Math.floor(value * 1.5);
    if (b.item?.id === 'choiceband') value = Math.floor(value * 1.5);
    if (b.item?.id === 'thickclub' && [104,105].includes(b.pokemon.dex)) value *= 2;
    if (b.item?.id === 'lightball' && b.pokemon.dex === 25) value *= 2;
  }
  if (stat === 'spa') {
    if (b.abilityId === 'solarpower' && weather === 'sun') value = Math.floor(value * 1.5);
    if (b.abilityId === 'defeatist' && b.hp <= b.maxHp / 2) value = Math.floor(value * 0.5);
    if (b.abilityId === 'plus' || b.abilityId === 'minus') value = Math.floor(value * 1.5);
    if (b.item?.id === 'choicespecs') value = Math.floor(value * 1.5);
    if (b.item?.id === 'lightball' && b.pokemon.dex === 25) value *= 2;
    if (b.item?.id === 'deepseatooth' && b.pokemon.dex === 366) value *= 2;
  }
  if (stat === 'def') {
    if (b.abilityId === 'furcoat') value *= 2;
    if (b.abilityId === 'marvelscale' && b.status) value = Math.floor(value * 1.5);
    if (b.abilityId === 'grasspelt' && terrain === 'grassy') value = Math.floor(value * 1.5);
    if (b.item?.id === 'eviolite') value = Math.floor(value * 1.5);
    if (b.item?.id === 'metalpowder' && b.pokemon.dex === 132 && !b.transformed) value *= 2;
  }
  if (stat === 'spd') {
    if (b.abilityId === 'flowergift' && weather === 'sun') value = Math.floor(value * 1.5);
    if (weather === 'sand' && has(battlerTypes(b), 'Rock')) value = Math.floor(value * 1.5);
    if (weather === 'snow' && has(battlerTypes(b), 'Ice')) value = Math.floor(value * 1.5);
    if (b.item?.id === 'assaultvest') value = Math.floor(value * 1.5);
    if (b.item?.id === 'eviolite') value = Math.floor(value * 1.5);
    if (b.item?.id === 'deepseascale' && b.pokemon.dex === 366) value *= 2;
  }
  return Math.max(1, value);
}

function createBattle(data, configA, configB, fieldOpts = {}, rng = Math.random) {
  const battle = {
    data, rng, turn: 0, finished: false, winner: null,
    battlers: [createBattler(data, configA, 0), createBattler(data, configB, 1)],
    field: {
      weather: fieldOpts.weather ? { id: fieldOpts.weather, turns: 5 } : null,
      terrain: fieldOpts.terrain ? { id: fieldOpts.terrain, turns: 5 } : null,
      trickRoom: fieldOpts.trickRoom ? 5 : 0,
      gravity: 0, magicRoom: 0, wonderRoom: 0,
      sides: [0,1].map(i => ({
        tailwind: fieldOpts[`tailwind${i}`] ? 4 : 0,
        reflect: fieldOpts[`reflect${i}`] ? 5 : 0,
        lightScreen: fieldOpts[`lightScreen${i}`] ? 5 : 0,
        auroraVeil: 0, safeguard: 0, mist: 0, luckyChant: 0,
        stealthRock: false, spikes: 0, toxicSpikes: 0, stickyWeb: false,
      })),
    },
    log: [],
  };
  return battle;
}

/* ---------------- damage calculation ---------------- */

const PUNCH_MOVES = ['bulletpunch','cometpunch','dizzypunch','doubleironbash','drainpunch','dynamicpunch','firepunch','focuspunch','hammerarm','icehammer','icepunch','machpunch','megapunch','meteormash','plasmafists','poweruppunch','ragefist','shadowpunch','skyuppercut','surgingstrikes','thunderpunch','wickedblow'];
const BITE_MOVES = ['bite','crunch','firefang','fishiousrend','hyperfang','icefang','jawlock','poisonfang','psychicfangs','thunderfang'];
const PULSE_MOVES = ['aurasphere','darkpulse','dragonpulse','healpulse','originpulse','terrainpulse','waterpulse'];
const SLICE_MOVES = ['aerialace','aircutter','airslash','aquacutter','behemothblade','bitterblade','ceaselessedge','crosspoison','cut','furycutter','kowtowcleave','leafblade','nightslash','populationbomb','psychocut','razorleaf','razorshell','sacredsword','secret sword','slash','solarblade','stoneaxe','xscissor'];
const RECOIL_MOVES = ['bravebird','doubleedge','flareblitz','headcharge','headsmash','lightofruin','submission','takedown','volttackle','wavecrash','wildcharge','woodhammer'];
const SOUND_MOVES = ['boomburst','bugbuzz','chatter','clangingscales','clangoroussoul','disarmingvoice','echoedvoice','eeriespell','grasswhistle','growl','healbell','hypervoice','metalsound','nobleroar','overdrive','partingshot','perishsong','psychicnoise','relicsong','roar','round','screech','sing','snarl','snore','sparklingaria','supersonic','torch song','uproar'];
const BALL_MOVES = ['acidspray','aurasphere','barrage','beakblast','bulletseed','eggbomb','electroball','energyball','focusblast','gyroball','iceball','magnetbomb','mistball','mudbomb','octazooka','pollenpuff','pyroball','rockblast','rockwrecker','seadbomb','seedbomb','shadowball','sludgebomb','weatherball','zapcannon'];
const TYPE_BOOST_ITEMS = {
  Normal:['silkscarf'], Fire:['charcoal','flameplate'], Water:['mysticwater','splashplate','seaincense','waveincense'],
  Electric:['magnet','zapplate'], Grass:['miracleseed','meadowplate','roseincense'], Ice:['nevermeltice','icicleplate'],
  Fighting:['blackbelt','fistplate'], Poison:['poisonbarb','toxicplate'], Ground:['softsand','earthplate'],
  Flying:['sharpbeak','skyplate'], Psychic:['twistedspoon','mindplate','oddincense'], Bug:['silverpowder','insectplate'],
  Rock:['hardstone','stoneplate','rockincense'], Ghost:['spelltag','spookyplate'], Dragon:['dragonfang','dracoplate'],
  Dark:['blackglasses','dreadplate'], Steel:['metalcoat','ironplate'], Fairy:['fairyfeather','pixieplate'],
};
const RESIST_BERRIES = { Normal:'chilanberry', Fire:'occaberry', Water:'passhoberry', Electric:'wacanberry', Grass:'rindoberry', Ice:'yacheberry', Fighting:'chopleberry', Poison:'kebiaberry', Ground:'shucaberry', Flying:'cobaberry', Psychic:'payapaberry', Bug:'tangaberry', Rock:'chartiberry', Ghost:'kasibberry', Dragon:'habanberry', Dark:'colburberry', Steel:'babiriberry', Fairy:'roseliberry' };
const SKIN_ABILITIES = { aerilate:'Flying', pixilate:'Fairy', refrigerate:'Ice', galvanize:'Electric', dragonize:'Dragon' };

function moveTypeOf(battle, attacker, move) {
  let type = move.type;
  if (move.id === 'weatherball') {
    const w = weatherOf(battle, attacker);
    if (w === 'sun') type = 'Fire'; else if (w === 'rain') type = 'Water';
    else if (w === 'sand') type = 'Rock'; else if (w === 'snow') type = 'Ice';
  }
  if (move.id === 'terrainpulse' && battle.field.terrain) {
    type = { electric:'Electric', grassy:'Grass', misty:'Fairy', psychic:'Psychic' }[battle.field.terrain.id];
  }
  if (move.id === 'aurawheel') type = attacker.pokemon.id.includes('hangry') ? 'Dark' : 'Electric';
  if (move.id === 'ragingbull') {
    const t = battlerTypes(attacker);
    if (t.includes('Fire')) type = 'Fire'; else if (t.includes('Water')) type = 'Water'; else if (t.includes('Fighting')) type = 'Fighting';
  }
  if (move.id === 'ivycudgel') {
    const t = battlerTypes(attacker);
    if (t.includes('Water')) type = 'Water'; else if (t.includes('Fire')) type = 'Fire'; else if (t.includes('Rock')) type = 'Rock';
  }
  if (move.id === 'technoblast') type = 'Normal';
  if (type === 'Normal' && SKIN_ABILITIES[attacker.abilityId]) type = SKIN_ABILITIES[attacker.abilityId];
  if (attacker.abilityId === 'normalize') type = 'Normal';
  if (attacker.abilityId === 'liquidvoice' && SOUND_MOVES.includes(move.id)) type = 'Water';
  return type;
}

function movePowerOf(battle, attacker, defender, move, moveType) {
  if (attacker.volatile.powerOverride) return attacker.volatile.powerOverride;
  let power = move.power || 0;
  const hpFrac = attacker.hp / attacker.maxHp;
  switch (move.id) {
    case 'eruption': case 'waterspout': case 'dragonenergy':
      power = Math.max(1, Math.floor(150 * hpFrac)); break;
    case 'flail': case 'reversal': {
      const p = hpFrac * 100;
      power = p < 4.17 ? 200 : p < 10.42 ? 150 : p < 20.83 ? 100 : p < 35.42 ? 80 : p < 68.75 ? 40 : 20; break;
    }
    case 'grassknot': case 'lowkick': {
      const w = battlerWeight(defender);
      power = w < 10 ? 20 : w < 25 ? 40 : w < 50 ? 60 : w < 100 ? 80 : w < 200 ? 100 : 120; break;
    }
    case 'heavyslam': case 'heatcrash': {
      const ratio = battlerWeight(attacker) / Math.max(0.1, battlerWeight(defender));
      power = ratio >= 5 ? 120 : ratio >= 4 ? 100 : ratio >= 3 ? 80 : ratio >= 2 ? 60 : 40; break;
    }
    case 'gyroball': {
      const a = effectiveStat(battle, attacker, 'spe'), d = effectiveStat(battle, defender, 'spe');
      power = clamp(Math.floor(25 * d / Math.max(1, a)) + 1, 1, 150); break;
    }
    case 'electroball': {
      const ratio = effectiveStat(battle, attacker, 'spe') / Math.max(1, effectiveStat(battle, defender, 'spe'));
      power = ratio >= 4 ? 150 : ratio >= 3 ? 120 : ratio >= 2 ? 90 : ratio >= 1 ? 60 : 40; break;
    }
    case 'storedpower': case 'powertrip': {
      const boosts = Object.values(attacker.stages).reduce((s, v) => s + Math.max(0, v), 0);
      power = 20 + 20 * boosts; break;
    }
    case 'facade': if (attacker.status) power *= 2; break;
    case 'hex': if (defender.status) power *= 2; break;
    case 'venoshock': if (defender.status === 'psn' || defender.status === 'tox') power *= 2; break;
    case 'brine': if (defender.hp <= defender.maxHp / 2) power *= 2; break;
    case 'acrobatics': if (!attacker.item) power *= 2; break;
    case 'weatherball': if (weatherOf(battle, attacker)) power = 100; break;
    case 'terrainpulse': if (battle.field.terrain && isGrounded(attacker, battle.field)) power = 100; break;
    case 'expandingforce':
      if (battle.field.terrain?.id === 'psychic' && isGrounded(attacker, battle.field)) power = Math.floor(power * 1.5); break;
    case 'mistyexplosion':
      if (battle.field.terrain?.id === 'misty' && isGrounded(attacker, battle.field)) power = Math.floor(power * 1.5); break;
    case 'risingvoltage':
      if (battle.field.terrain?.id === 'electric' && isGrounded(defender, battle.field)) power *= 2; break;
    case 'grassyglide': break;
    case 'psyblade':
      if (battle.field.terrain?.id === 'electric') power = Math.floor(power * 1.5); break;
    case 'solarbeam': case 'solarblade': {
      const w = weatherOf(battle, attacker);
      if (w && w !== 'sun') power = Math.floor(power / 2); break;
    }
    case 'knockoff': if (defender.item && !defender.item.megaStone) power = Math.floor(power * 1.5); break;
    case 'gravapple': if (battle.field.gravity) power = Math.floor(power * 1.5); break;
    case 'stompingtantrum': case 'temperflare': if (attacker.lastMoveFailed) power *= 2; break;
    case 'lashout': if (attacker.volatile.statDropped) power *= 2; break;
    case 'payback': if (attacker.volatile.movedSecond) power *= 2; break;
    case 'avalanche': case 'revenge': if (attacker.volatile.tookDamage) power *= 2; break;
    case 'assurance': if (defender.volatile.tookDamage) power *= 2; break;
    case 'round': case 'echoedvoice': break;
    case 'ficklebeam': if (attacker.volatile.fickleBoost) power *= 2; break;
    case 'triplekick': case 'tripleaxel': power = power; break; // per-hit handled in multihit
    case 'ragefist': power = Math.min(350, 50 + 50 * (attacker.volatile.timesHit || 0)); break;
    case 'lastrespects': power = 50; break;
    case 'powershift': break;
    case 'wringout': case 'crushgrip': power = Math.max(1, Math.floor(120 * defender.hp / defender.maxHp)); break;
    case 'hardpress': power = Math.max(1, Math.floor(100 * defender.hp / defender.maxHp)); break;
    case 'present': power = 80; break;
    case 'magnitude': power = 70; break;
    case 'naturalgift': power = 80; break;
    case 'fling': power = 30; break;
    case 'punishment': {
      const boosts = Object.values(defender.stages).reduce((s, v) => s + Math.max(0, v), 0);
      power = Math.min(200, 60 + 20 * boosts); break;
    }
    case 'trumpcard': power = 40; break;
    case 'spitup': power = 100 * Math.max(1, attacker.stockpile); break;
    case 'watershuriken': if (attacker.pokemon.id.startsWith('greninja')) power = 20; break;
  }
  // Ability / item power modifiers
  const ab = attacker.abilityId;
  if (ab === 'technician' && power <= 60) power = Math.floor(power * 1.5);
  if (ab === 'toughclaws' && move.flags.contact) power = Math.floor(power * 1.3);
  if (ab === 'sheerforce' && move.secondary) power = Math.floor(power * 1.3);
  if (ab === 'ironfist' && PUNCH_MOVES.includes(move.id)) power = Math.floor(power * 1.2);
  if (ab === 'strongjaw' && BITE_MOVES.includes(move.id)) power = Math.floor(power * 1.5);
  if (ab === 'megalauncher' && PULSE_MOVES.includes(move.id)) power = Math.floor(power * 1.5);
  if (ab === 'sharpness' && SLICE_MOVES.includes(move.id)) power = Math.floor(power * 1.5);
  if (ab === 'reckless' && (RECOIL_MOVES.includes(move.id) || move.recoil)) power = Math.floor(power * 1.2);
  if (ab === 'punkrock' && SOUND_MOVES.includes(move.id)) power = Math.floor(power * 1.3);
  if (ab === 'sandforce' && weatherOf(battle, attacker) === 'sand' && ['Rock','Ground','Steel'].includes(moveType)) power = Math.floor(power * 1.3);
  if (ab === 'analytic' && attacker.volatile.movedSecond) power = Math.floor(power * 1.3);
  if (ab === 'rivalry') power = Math.floor(power * 1.0);
  if (ab === 'steelworker' && moveType === 'Steel') power = Math.floor(power * 1.5);
  if (ab === 'dragonsmaw' && moveType === 'Dragon') power = Math.floor(power * 1.5);
  if (ab === 'transistor' && moveType === 'Electric') power = Math.floor(power * 1.3);
  if (ab === 'rockypayload' && moveType === 'Rock') power = Math.floor(power * 1.5);
  if (ab === 'waterbubble' && moveType === 'Water') power *= 2;
  if (ab === 'firemane' && moveType === 'Fire') power = Math.floor(power * 1.5);
  if (ab === 'toxicboost' && move.category === 'Physical' && (attacker.status === 'psn' || attacker.status === 'tox')) power = Math.floor(power * 1.5);
  if (ab === 'flareboost' && move.category === 'Special' && attacker.status === 'brn') power = Math.floor(power * 1.5);
  if (['overgrow','blaze','torrent','swarm'].includes(ab) && attacker.hp <= attacker.maxHp / 3) {
    const t = { overgrow:'Grass', blaze:'Fire', torrent:'Water', swarm:'Bug' }[ab];
    if (moveType === t) power = Math.floor(power * 1.5);
  }
  if (SKIN_ABILITIES[ab] && move.type === 'Normal') power = Math.floor(power * 1.2);
  if (ab === 'normalize') power = Math.floor(power * 1.2);
  if (attacker.flashFire && moveType === 'Fire') power = Math.floor(power * 1.5);
  if (attacker.charged && moveType === 'Electric') power *= 2;
  if (attacker.volatile.defensecurl && (move.id === 'rollout' || move.id === 'iceball')) power *= 2;
  if (move.id === 'steelroller' && battle.field.terrain) power = Math.floor(power * 1.0);
  const itemId = attacker.item?.id;
  if (itemId === 'muscleband' && move.category === 'Physical') power = Math.floor(power * 1.1);
  if (itemId === 'wiseglasses' && move.category === 'Special') power = Math.floor(power * 1.1);
  if (itemId === 'punchingglove' && PUNCH_MOVES.includes(move.id)) power = Math.floor(power * 1.1);
  if (TYPE_BOOST_ITEMS[moveType]?.includes(itemId)) power = Math.floor(power * 1.2);
  if (itemId === 'adamantorb' && [483].includes(attacker.pokemon.dex) && ['Dragon','Steel'].includes(moveType)) power = Math.floor(power * 1.2);
  if (itemId === 'lustrousorb' && [484].includes(attacker.pokemon.dex) && ['Dragon','Water'].includes(moveType)) power = Math.floor(power * 1.2);
  if (itemId === 'griseousorb' && [487].includes(attacker.pokemon.dex) && ['Dragon','Ghost'].includes(moveType)) power = Math.floor(power * 1.2);
  if (itemId === 'souldew' && [380,381].includes(attacker.pokemon.dex) && ['Dragon','Psychic'].includes(moveType)) power = Math.floor(power * 1.2);
  return Math.max(0, power);
}

function calculateDamage(battle, attacker, defender, move, opts = {}) {
  const moveType = moveTypeOf(battle, attacker, move);
  const category = move.category;
  const crit = !!opts.crit;
  const random = opts.random ?? 100;
  const ignoreImmunity = move.ignoreImmunity === true ||
    (Array.isArray(move.ignoreImmunity) && move.ignoreImmunity.includes(moveType));
  let effectiveness = typeEffectiveness(moveType, battlerTypes(defender), {
    ignoreImmunity,
    freezeDry: move.id === 'freezedry',
    scrappy: attacker.abilityId === 'scrappy' || attacker.abilityId === 'mindseye',
    ringTarget: defender.item?.id === 'ringtarget',
  });
  // Ability immunities are handled by the caller; here only type math.
  if (effectiveness === 0) return { damage: 0, effectiveness: 0, moveType, crit, stab: false };
  const power = movePowerOf(battle, attacker, defender, move, moveType);
  if (!power) return { damage: 0, effectiveness, moveType, crit, stab: false };

  const physical = category === 'Physical';
  let atkStat = physical ? 'atk' : 'spa';
  let defStat = physical ? 'def' : 'spd';
  if (move.id === 'psyshock' || move.id === 'psystrike' || move.id === 'secretsword') defStat = 'def';
  if (move.id === 'bodypress') atkStat = 'def';
  if (move.id === 'foulplay') atkStat = 'atk';
  const atkSource = move.id === 'foulplay' ? defender : attacker;
  let a = effectiveStat(battle, atkSource, atkStat, { crit, forDamage: true, role: 'attacker' });
  let d = effectiveStat(battle, defender, defStat, { crit, forDamage: true, role: 'defender' });
  if (attacker.abilityId === 'unaware') {
    d = effectiveStat(battle, defender, defStat, { ignoreStages: true });
  }
  if (defender.abilityId === 'unaware' && !['moldbreaker','teravolt','turboblaze'].includes(attacker.abilityId)) {
    a = effectiveStat(battle, atkSource, atkStat, { ignoreStages: true });
  }
  if (move.ignoreDefensive || move.id === 'sacredsword' || move.id === 'chipaway' || move.id === 'darkestlariat') {
    d = effectiveStat(battle, defender, defStat, { ignoreStages: true });
  }
  if (battle.field.wonderRoom) { /* def/spd swapped in effectiveStat callers' eyes: approximate */ }

  let damage = Math.floor(Math.floor(22 * power * a / Math.max(1, d)) / 50) + 2;

  const weather = weatherOf(battle, attacker);
  if (weather === 'sun') {
    if (moveType === 'Fire') damage = Math.floor(damage * 1.5);
    if (moveType === 'Water') damage = Math.floor(damage * 0.5);
  } else if (weather === 'rain') {
    if (moveType === 'Water') damage = Math.floor(damage * 1.5);
    if (moveType === 'Fire') damage = Math.floor(damage * 0.5);
  }
  const terrain = battle.field.terrain?.id;
  if (terrain && isGrounded(attacker, battle.field)) {
    if (terrain === 'electric' && moveType === 'Electric') damage = Math.floor(damage * 1.3);
    if (terrain === 'grassy' && moveType === 'Grass') damage = Math.floor(damage * 1.3);
    if (terrain === 'psychic' && moveType === 'Psychic') damage = Math.floor(damage * 1.3);
  }
  if (terrain === 'grassy' && ['earthquake','bulldoze','magnitude'].includes(move.id)) damage = Math.floor(damage * 0.5);
  if (terrain === 'misty' && moveType === 'Dragon' && isGrounded(defender, battle.field)) damage = Math.floor(damage * 0.5);

  if (crit) damage = Math.floor(damage * 1.5);
  damage = Math.floor(damage * random / 100);

  const stab = battlerTypes(attacker).includes(moveType);
  if (stab) {
    const mult = attacker.abilityId === 'adaptability' ? 2 : 1.5;
    damage = Math.floor(damage * mult);
  } else if (attacker.abilityId === 'protean' || attacker.abilityId === 'libero') {
    damage = Math.floor(damage * 1.5);
  }
  damage = Math.floor(damage * effectiveness);
  if (effectiveness < 1 && attacker.abilityId === 'tintedlens') damage *= 2;
  if (attacker.status === 'brn' && physical && attacker.abilityId !== 'guts' && move.id !== 'facade') {
    damage = Math.floor(damage * 0.5);
  }
  // Screens (ignored on crit / by infiltrator / brick break etc.)
  const side = battle.field.sides[defender.side];
  const breaksScreens = ['brickbreak','psychicfangs','ragingbull'].includes(move.id);
  if (!crit && !breaksScreens && attacker.abilityId !== 'infiltrator') {
    if ((physical && side.reflect) || (!physical && side.lightScreen) || side.auroraVeil) {
      damage = Math.floor(damage * 0.5);
    }
  }
  if (defender.volatile.protect && !opts.throughProtect) damage = Math.floor(damage * 0.25);

  // Final modifiers
  let finalMult = 1;
  if (attacker.item?.id === 'lifeorb') finalMult *= 1.3;
  if (attacker.item?.id === 'expertbelt' && effectiveness > 1) finalMult *= 1.2;
  if (attacker.item?.id === 'metronome') finalMult *= 1 + 0.2 * Math.min(5, attacker.volatile.metronomeCount || 0);
  if (defender.abilityId === 'multiscale' || defender.abilityId === 'shadowshield') {
    if (defender.hp === defender.maxHp) finalMult *= 0.5;
  }
  if (['filter','solidrock','prismarmor'].includes(defender.abilityId) && effectiveness > 1 &&
      !['moldbreaker','teravolt','turboblaze'].includes(attacker.abilityId)) finalMult *= 0.75;
  if (defender.abilityId === 'thickfat' && ['Fire','Ice'].includes(moveType)) finalMult *= 0.5;
  if (defender.abilityId === 'heatproof' && moveType === 'Fire') finalMult *= 0.5;
  if (defender.abilityId === 'waterbubble' && moveType === 'Fire') finalMult *= 0.5;
  if (defender.abilityId === 'purifyingsalt' && moveType === 'Ghost') finalMult *= 0.5;
  if (defender.abilityId === 'punkrock' && SOUND_MOVES.includes(move.id)) finalMult *= 0.5;
  if (defender.abilityId === 'icescales' && !physical) finalMult *= 0.5;
  if (defender.abilityId === 'fluffy') {
    if (move.flags.contact) finalMult *= 0.5;
    if (moveType === 'Fire') finalMult *= 2;
  }
  if (defender.abilityId === 'furcoat' && physical) { /* already in def */ }
  if (attacker.abilityId === 'sniper' && crit) finalMult *= 1.5;
  if (attacker.abilityId === 'neuroforce' && effectiveness > 1) finalMult *= 1.25;
  if (opts.parentalBondSecond) finalMult *= 0.25;
  damage = Math.floor(damage * finalMult);
  return { damage: Math.max(1, damage), effectiveness, moveType, crit, stab, power };
}

function damageRange(battle, attacker, defender, move) {
  if (move.category === 'Status') return null;
  const rolls = [];
  for (let r = 85; r <= 100; r++) {
    rolls.push(calculateDamage(battle, attacker, defender, move, { random: r }).damage);
  }
  const hits = move.multihit ? (Array.isArray(move.multihit) ? move.multihit : [move.multihit, move.multihit]) : [1, 1];
  const min = Math.min(...rolls) * hits[0];
  const max = Math.max(...rolls) * hits[1];
  const koRolls = rolls.filter(d => d * hits[0] >= defender.hp).length;
  return {
    min, max,
    minPct: defender.maxHp ? min / defender.maxHp * 100 : 0,
    maxPct: defender.maxHp ? max / defender.maxHp * 100 : 0,
    koChance: koRolls / rolls.length,
    effectiveness: calculateDamage(battle, attacker, defender, move, {}).effectiveness,
  };
}

/* ---------------- battle execution ---------------- */

function battlerMoves(b) { return b.movesOverride || b.config.moves || []; }
function nameOf(b) { return b.pokemon.nameJa; }
function abilityName(data, id) { return data.abilities[id]?.nameJa || id; }
function itemName(data, item) { return item ? item.nameJa : ''; }
function moveName(data, move) { return move.nameJa; }
function opponentOf(battle, b) { return battle.battlers[1 - b.side]; }
function logLine(battle, text) { battle.log.push(text); }

function applyBoosts(battle, target, boosts, source, opts = {}) {
  if (!boosts) return false;
  const data = battle.data;
  let changed = false;
  let dropped = false;
  for (const [stat, rawDelta] of Object.entries(boosts)) {
    let delta = rawDelta;
    if (target.abilityId === 'contrary') delta = -delta;
    if (target.abilityId === 'simple') delta *= 2;
    if (delta < 0 && source && source !== target) {
      if (target.item?.id === 'clearamulet' || battle.field.sides[target.side].mist ||
          (target.abilityId === 'flowerveil' && has(battlerTypes(target), 'Grass')) ||
          target.abilityId === 'clearbody' || target.abilityId === 'whitesmoke' ||
          target.abilityId === 'fullmetalbody' || target.abilityId === 'guarddog' && opts.intimidate) {
        logLine(battle, `${nameOf(target)}は能力を下げられなかった！`);
        continue;
      }
    }
    const before = target.stages[stat] || 0;
    const after = clamp(before + delta, -6, 6);
    if (after === before) {
      if (!opts.silent) logLine(battle, `${nameOf(target)}の${STAT_JA[stat]}はこれ以上${delta > 0 ? '上がらない' : '下がらない'}！`);
      continue;
    }
    target.stages[stat] = after;
    changed = true;
    if (after < before) { dropped = true; target.volatile.statDropped = true; }
    if (!opts.silent) {
      const diff = Math.abs(after - before);
      const word = diff >= 3 ? 'ぐーんと' : diff === 2 ? 'ぐんと' : '';
      logLine(battle, `${nameOf(target)}の${STAT_JA[stat]}が${word}${after > before ? '上がった' : '下がった'}！`);
    }
  }
  if (dropped && source && source !== target) {
    if (target.abilityId === 'defiant') {
      logLine(battle, `${nameOf(target)}の${abilityName(data, 'defiant')}！`);
      applyBoosts(battle, target, { atk: 2 }, target);
    }
    if (target.abilityId === 'competitive') {
      logLine(battle, `${nameOf(target)}の${abilityName(data, 'competitive')}！`);
      applyBoosts(battle, target, { spa: 2 }, target);
    }
    if (target.abilityId === 'mirrorarmor' && !opts.mirrored) {
      logLine(battle, `${nameOf(target)}の${abilityName(data, 'mirrorarmor')}！`);
      const reflected = {};
      for (const [stat, delta] of Object.entries(boosts)) if (delta < 0) reflected[stat] = delta;
      applyBoosts(battle, source, reflected, target, { mirrored: true });
    }
    if (target.item?.id === 'whiteherb') {
      let restored = false;
      for (const stat of Object.keys(target.stages)) {
        if (target.stages[stat] < 0) { target.stages[stat] = 0; restored = true; }
      }
      if (restored) {
        logLine(battle, `${nameOf(target)}は${itemName(data, target.item)}で能力が元に戻った！`);
        consumeItem(battle, target);
      }
    }
    if (target.item?.id === 'ejectpack') {
      logLine(battle, `${nameOf(target)}の${itemName(data, target.item)}！（交代先がいない）`);
      consumeItem(battle, target);
    }
  }
  return changed;
}

function statusImmune(battle, target, status, source) {
  const types = battlerTypes(target);
  if (status === 'brn' && types.includes('Fire')) return true;
  if ((status === 'psn' || status === 'tox') && (types.includes('Poison') || types.includes('Steel')) &&
      source?.abilityId !== 'corrosion') return true;
  if (status === 'par' && types.includes('Electric')) return true;
  if (status === 'frz' && types.includes('Ice')) return true;
  if (status === 'slp' && target.volatile.uproar) return true;
  const immuneAbilities = {
    brn: ['waterbubble','waterveil','thermalexchange'],
    par: ['limber'],
    psn: ['immunity','pastelveil'],
    tox: ['immunity','pastelveil'],
    slp: ['insomnia','vitalspirit','sweetveil'],
    frz: ['magmaarmor'],
  };
  if ((immuneAbilities[status] || []).includes(target.abilityId)) return true;
  if (['leafguard'].includes(target.abilityId) && weatherOf(battle, target) === 'sun') return true;
  if (['purifyingsalt','comatose','goodasgold','shieldsdown'].includes(target.abilityId)) return true;
  if (target.abilityId === 'flowerveil' && types.includes('Grass')) return true;
  if (battle.field.sides[target.side].safeguard && source !== target) return true;
  const terrain = battle.field.terrain?.id;
  if (isGrounded(target, battle.field)) {
    if (terrain === 'misty') return true;
    if (terrain === 'electric' && status === 'slp') return true;
  }
  return false;
}

function applyStatus(battle, target, status, source, opts = {}) {
  if (!status || target.fainted) return false;
  if (target.status) {
    if (!opts.silent) logLine(battle, `${nameOf(target)}はすでに${STATUS_JA[target.status]}状態だ！`);
    return false;
  }
  if (statusImmune(battle, target, status, source)) {
    if (!opts.silent) logLine(battle, `${nameOf(target)}には効かなかった！`);
    return false;
  }
  target.status = status;
  target.statusTurns = 0;
  target.toxicCounter = status === 'tox' ? 1 : 0;
  if (status === 'slp') target.volatile.sleepTurns = 0;
  logLine(battle, `${nameOf(target)}は${STATUS_JA[status]}状態になった！`);
  if (source && source !== target && target.abilityId === 'synchronize' &&
      ['brn','par','psn','tox'].includes(status) && !source.status) {
    logLine(battle, `${nameOf(target)}の${abilityName(battle.data, 'synchronize')}！`);
    applyStatus(battle, source, status === 'tox' ? 'psn' : status, target, { silent: true });
  }
  cureWithBerry(battle, target);
  return true;
}

function cureStatus(battle, b, statuses) {
  if (b.status && (!statuses || statuses.includes(b.status))) {
    logLine(battle, `${nameOf(b)}の${STATUS_JA[b.status]}が治った！`);
    b.status = null; b.toxicCounter = 0;
    return true;
  }
  return false;
}
function consumeItem(battle, b) {
  if (!b.item) return;
  b.lastItem = b.item;
  b.item = null;
  b.itemUsed = true;
  if (b.abilityId === 'unburden') b.unburden = true;
}
function cureWithBerry(battle, b) {
  if (!b.item || b.volatile.embargo || opponentOf(battle, b).abilityId === 'unnerve') return false;
  const cures = {
    cheriberry: ['par'], chestoberry: ['slp'], pechaberry: ['psn','tox'],
    rawstberry: ['brn'], aspearberry: ['frz'], persimberry: [],
    lumberry: ['brn','par','psn','tox','slp','frz'],
  };
  const list = cures[b.item.id];
  if (!list) return false;
  let cured = false;
  if (b.item.id === 'persimberry' && b.volatile.confusion) {
    delete b.volatile.confusion; cured = true;
    logLine(battle, `${nameOf(b)}の混乱が解けた！`);
  } else if (b.status && list.includes(b.status)) {
    cured = cureStatus(battle, b, list);
  }
  if (cured) {
    logLine(battle, `${nameOf(b)}は${itemName(battle.data, b.item)}を食べた！`);
    consumeItem(battle, b);
  }
  return cured;
}
function heal(battle, b, amount, label) {
  if (b.fainted || amount <= 0) return 0;
  if (b.volatile.healblock) { logLine(battle, `${nameOf(b)}は回復できない！`); return 0; }
  const before = b.hp;
  b.hp = Math.min(b.maxHp, b.hp + Math.floor(amount));
  const healed = b.hp - before;
  if (healed > 0) logLine(battle, `${nameOf(b)}のHPが${healed}回復した${label ? `（${label}）` : ''}！`);
  return healed;
}
function pinchBerryCheck(battle, b) {
  if (!b.item || b.fainted || b.volatile.embargo) return;
  if (opponentOf(battle, b).abilityId === 'unnerve') return;
  const id = b.item.id;
  const threshold = b.abilityId === 'gluttony' ? 0.5 : 0.25;
  const hpBerries = { sitrusberry: 0.25, figyberry: 1/3, wikiberry: 1/3, magoberry: 1/3, aguavberry: 1/3, iapapaberry: 1/3, oranberry: null };
  if (id in hpBerries) {
    const trigger = id === 'sitrusberry' || id === 'oranberry' ? 0.5 : threshold;
    if (b.hp <= b.maxHp * trigger && b.hp > 0) {
      const amount = id === 'oranberry' ? 10 : Math.floor(b.maxHp * hpBerries[id]);
      logLine(battle, `${nameOf(b)}は${itemName(battle.data, b.item)}を食べた！`);
      consumeItem(battle, b);
      heal(battle, b, amount);
    }
    return;
  }
  const statBerries = {
    liechiberry: { atk: 1 }, ganlonberry: { def: 1 }, salacberry: { spe: 1 },
    petayaberry: { spa: 1 }, apicotberry: { spd: 1 }, starfberry: null,
    lansatberry: 'crit', micleberry: 'acc', custapberry: 'priority',
    jabocaberry: 'contact', rowapberry: 'contact', keeberry: 'defhit', marangaberry: 'spdhit',
  };
  if (id in statBerries && b.hp <= b.maxHp * threshold && b.hp > 0) {
    const effect = statBerries[id];
    logLine(battle, `${nameOf(b)}は${itemName(battle.data, b.item)}を食べた！`);
    consumeItem(battle, b);
    if (effect && typeof effect === 'object') applyBoosts(battle, b, effect, b);
    else if (effect === 'crit') b.volatile.focusenergy = true;
    else if (effect === 'acc') b.micle = true;
    else if (effect === 'priority') b.custap = true;
    else if (effect === 'defhit') applyBoosts(battle, b, { def: 1 }, b);
    else if (effect === 'spdhit') applyBoosts(battle, b, { spd: 1 }, b);
  }
}

function checkFaint(battle, b, source) {
  if (b.hp > 0 || b.fainted) return false;
  b.hp = 0; b.fainted = true;
  logLine(battle, `${nameOf(b)}は倒れた！`);
  if (source && source !== b && !source.fainted) {
    if (['moxie','chillingneigh','asoneglastrier'].includes(source.abilityId)) {
      logLine(battle, `${nameOf(source)}の${abilityName(battle.data, source.abilityId)}！`);
      applyBoosts(battle, source, { atk: 1 }, source);
    }
    if (['grimneigh','asonespectrier'].includes(source.abilityId)) {
      logLine(battle, `${nameOf(source)}の${abilityName(battle.data, source.abilityId)}！`);
      applyBoosts(battle, source, { spa: 1 }, source);
    }
    if (source.abilityId === 'soulheart') {
      logLine(battle, `${nameOf(source)}の${abilityName(battle.data, 'soulheart')}！`);
      applyBoosts(battle, source, { spa: 1 }, source);
    }
    if (source.abilityId === 'beastboost') {
      const stats = ['atk','def','spa','spd','spe'];
      const best = stats.reduce((x, y) => source.stats[x] >= source.stats[y] ? x : y);
      logLine(battle, `${nameOf(source)}の${abilityName(battle.data, 'beastboost')}！`);
      applyBoosts(battle, source, { [best]: 1 }, source);
    }
    if (b.abilityId === 'aftermath' && source.volatile.lastMoveContact) {
      logLine(battle, `${nameOf(b)}の${abilityName(battle.data, 'aftermath')}！`);
      dealDamage(battle, b, source, Math.floor(source.maxHp / 4), null, { indirect: true });
    }
    if (b.abilityId === 'innardsout' && b.volatile.hpBeforeHit > 0) {
      logLine(battle, `${nameOf(b)}の${abilityName(battle.data, 'innardsout')}！`);
      dealDamage(battle, b, source, b.volatile.hpBeforeHit, null, { indirect: true });
    }
  }
  const other = opponentOf(battle, b);
  if (other.fainted) { battle.finished = true; battle.winner = null; }
  else { battle.finished = true; battle.winner = other.side; }
  return true;
}

function dealDamage(battle, attacker, defender, amount, move, opts = {}) {
  if (defender.fainted || amount <= 0) return 0;
  const data = battle.data;
  // Substitute absorbs damaging moves.
  if (move && defender.volatile.substitute > 0 && !opts.throughSubstitute &&
      attacker.abilityId !== 'infiltrator' && attacker.abilityId !== 'stalwart' &&
      !SOUND_MOVES.includes(move.id)) {
    const dealt = Math.min(defender.volatile.substitute, amount);
    defender.volatile.substitute -= amount;
    logLine(battle, `${nameOf(defender)}のみがわりがダメージを受けた！`);
    if (defender.volatile.substitute <= 0) {
      delete defender.volatile.substitute;
      logLine(battle, `${nameOf(defender)}のみがわりは壊れた！`);
    }
    return dealt;
  }
  // Disguise / Ice Face
  if (move && !defender.disguiseBroken &&
      ((defender.abilityId === 'disguise' && defender.pokemon.dex === 778) ||
       (defender.abilityId === 'iceface' && move.category === 'Physical'))) {
    defender.disguiseBroken = true;
    logLine(battle, `${nameOf(defender)}の${abilityName(data, defender.abilityId)}！ダメージを受けなかった！`);
    if (defender.abilityId === 'disguise') {
      defender.hp = Math.max(1, defender.hp - Math.floor(defender.maxHp / 8));
      logLine(battle, `${nameOf(defender)}は化けの皮が剥がれてHPが減った！`);
    }
    return 0;
  }
  defender.volatile.hpBeforeHit = defender.hp;
  let final = amount;
  const wasFull = defender.hp === defender.maxHp;
  if (final >= defender.hp && wasFull && !opts.indirect) {
    if (defender.abilityId === 'sturdy' && attacker.abilityId !== 'moldbreaker') {
      final = defender.hp - 1;
      logLine(battle, `${nameOf(defender)}は${abilityName(data, 'sturdy')}で耐えた！`);
    } else if (defender.item?.id === 'focussash') {
      final = defender.hp - 1;
      logLine(battle, `${nameOf(defender)}は${itemName(data, defender.item)}で耐えた！`);
      consumeItem(battle, defender);
    } else if (defender.volatile.endure) {
      final = defender.hp - 1;
      logLine(battle, `${nameOf(defender)}はこらえた！`);
    } else if (defender.item?.id === 'focusband' && battle.rng() < 0.1) {
      final = defender.hp - 1;
      logLine(battle, `${nameOf(defender)}は${itemName(data, defender.item)}で耐えた！`);
    }
  } else if (final >= defender.hp && defender.volatile.endure && !opts.indirect) {
    final = defender.hp - 1;
    logLine(battle, `${nameOf(defender)}はこらえた！`);
  }
  defender.hp -= final;
  defender.volatile.tookDamage = true;
  defender.volatile.timesHit = (defender.volatile.timesHit || 0) + 1;
  if (move) {
    logLine(battle, `${nameOf(defender)}に${final}のダメージ！（残りHP ${Math.max(0, defender.hp)}/${defender.maxHp}）`);
  }
  if (defender.hp <= 0) {
    checkFaint(battle, defender, attacker);
    return final;
  }
  // Reactive effects
  if (move && attacker && attacker !== defender) {
    if (defender.abilityId === 'weakarmor' && move.category === 'Physical') {
      logLine(battle, `${nameOf(defender)}の${abilityName(data, 'weakarmor')}！`);
      applyBoosts(battle, defender, { def: -1, spe: 2 }, defender);
    }
    if (defender.abilityId === 'justified' && opts.moveType === 'Dark') {
      applyBoosts(battle, defender, { atk: 1 }, defender);
    }
    if (defender.abilityId === 'rattled' && ['Bug','Ghost','Dark'].includes(opts.moveType)) {
      applyBoosts(battle, defender, { spe: 1 }, defender);
    }
    if (defender.abilityId === 'stamina') applyBoosts(battle, defender, { def: 1 }, defender);
    if (defender.abilityId === 'angershell' && defender.hp <= defender.maxHp / 2 && !defender.volatile.angerShellUsed) {
      defender.volatile.angerShellUsed = true;
      logLine(battle, `${nameOf(defender)}の${abilityName(data, 'angershell')}！`);
      applyBoosts(battle, defender, { atk: 1, spa: 1, spe: 1, def: -1, spd: -1 }, defender);
    }
    if (defender.item?.id === 'weaknesspolicy' && opts.effectiveness > 1) {
      logLine(battle, `${nameOf(defender)}の${itemName(data, defender.item)}！`);
      consumeItem(battle, defender);
      applyBoosts(battle, defender, { atk: 2, spa: 2 }, defender);
    }
    if (defender.item?.id === 'airballoon') {
      logLine(battle, `${nameOf(defender)}の${itemName(data, defender.item)}が割れた！`);
      consumeItem(battle, defender);
    }
    if (defender.item?.id === 'absentminded') { /* no-op */ }
    if (defender.item?.id === 'enigmaberry' && opts.effectiveness > 1) {
      logLine(battle, `${nameOf(defender)}は${itemName(data, defender.item)}を食べた！`);
      consumeItem(battle, defender);
      heal(battle, defender, Math.floor(defender.maxHp / 4));
    }
    if (move.flags.contact && attacker.abilityId !== 'longreach' && attacker.item?.id !== 'protectivepads') {
      contactEffects(battle, attacker, defender, move);
    }
    if (defender.abilityId === 'cursedbody' && battle.rng() < 0.3 && !attacker.volatile.disabled) {
      attacker.volatile.disabled = { move: move.id, turns: 4 };
      logLine(battle, `${nameOf(attacker)}の${moveName(data, move)}は${abilityName(data, 'cursedbody')}で使えなくなった！`);
    }
    if (attacker.abilityId === 'poisontouch' && move.flags.contact && battle.rng() < 0.3) {
      applyStatus(battle, defender, 'psn', attacker);
    }
    if (attacker.item?.id === 'shellbell') heal(battle, attacker, Math.max(1, Math.floor(final / 8)), 'かいがらのすず');
  }
  pinchBerryCheck(battle, defender);
  cureWithBerry(battle, defender);
  return final;
}

function contactEffects(battle, attacker, defender, move) {
  const data = battle.data;
  const rng = battle.rng;
  if (['roughskin','ironbarbs'].includes(defender.abilityId)) {
    logLine(battle, `${nameOf(defender)}の${abilityName(data, defender.abilityId)}！`);
    dealDamage(battle, defender, attacker, Math.max(1, Math.floor(attacker.maxHp / 8)), null, { indirect: true });
  }
  if (defender.item?.id === 'rockyhelmet') {
    logLine(battle, `${nameOf(defender)}の${itemName(data, defender.item)}！`);
    dealDamage(battle, defender, attacker, Math.max(1, Math.floor(attacker.maxHp / 6)), null, { indirect: true });
  }
  if (defender.abilityId === 'flamebody' && rng() < 0.3) applyStatus(battle, attacker, 'brn', defender);
  if (defender.abilityId === 'static' && rng() < 0.3) applyStatus(battle, attacker, 'par', defender);
  if (defender.abilityId === 'poisonpoint' && rng() < 0.3) applyStatus(battle, attacker, 'psn', defender);
  if (defender.abilityId === 'cutecharm' && rng() < 0.3 && attacker.abilityId !== 'oblivious') {
    attacker.volatile.infatuation = true;
    logLine(battle, `${nameOf(attacker)}はメロメロになった！`);
  }
  if (defender.abilityId === 'effectspore' && rng() < 0.3) {
    const s = ['psn','par','slp'][Math.floor(rng() * 3)];
    applyStatus(battle, attacker, s, defender);
  }
  if (defender.abilityId === 'mummy') {
    attacker.abilityId = 'mummy';
    logLine(battle, `${nameOf(attacker)}の特性がミイラになった！`);
  }
  if (defender.abilityId === 'lingeringaroma') {
    attacker.abilityId = 'lingeringaroma';
    logLine(battle, `${nameOf(attacker)}の特性がとれないにおいになった！`);
  }
  if (defender.abilityId === 'gooey' || defender.abilityId === 'tanglinghair') {
    applyBoosts(battle, attacker, { spe: -1 }, defender);
  }
  if (defender.abilityId === 'wanderingspirit') {
    const tmp = attacker.abilityId;
    attacker.abilityId = defender.abilityId;
    defender.abilityId = tmp;
    logLine(battle, `特性が入れ替わった！`);
  }
  if (defender.abilityId === 'perishbody' && !attacker.perish && !defender.perish) {
    attacker.perish = 3; defender.perish = 3;
    logLine(battle, `両者ともほろびのカウントが始まった！`);
  }
  if (defender.volatile.spikyshield) {
    dealDamage(battle, defender, attacker, Math.max(1, Math.floor(attacker.maxHp / 8)), null, { indirect: true });
  }
  if (defender.volatile.banefulbunker) applyStatus(battle, attacker, 'psn', defender);
  if (defender.volatile.kingsshield) applyBoosts(battle, attacker, { atk: -1 }, defender);
  if (defender.volatile.obstruct) applyBoosts(battle, attacker, { def: -2 }, defender);
  if (defender.volatile.silktrap) applyBoosts(battle, attacker, { spe: -1 }, defender);
  if (defender.volatile.burningbulwark) applyStatus(battle, attacker, 'brn', defender);
  if (defender.item?.id === 'jabocaberry' && move.category === 'Physical') {
    logLine(battle, `${nameOf(defender)}は${itemName(data, defender.item)}を食べた！`);
    consumeItem(battle, defender);
    dealDamage(battle, defender, attacker, Math.max(1, Math.floor(attacker.maxHp / 8)), null, { indirect: true });
  }
  if (defender.item?.id === 'rowapberry' && move.category === 'Special') {
    logLine(battle, `${nameOf(defender)}は${itemName(data, defender.item)}を食べた！`);
    consumeItem(battle, defender);
    dealDamage(battle, defender, attacker, Math.max(1, Math.floor(attacker.maxHp / 8)), null, { indirect: true });
  }
  if (defender.item?.id === 'keebarry' && move.category === 'Physical') {
    consumeItem(battle, defender);
    applyBoosts(battle, defender, { def: 1 }, defender);
  }
  if (defender.item?.id === 'marangaberry' && move.category === 'Special') {
    consumeItem(battle, defender);
    applyBoosts(battle, defender, { spd: 1 }, defender);
  }
}

function setWeather(battle, id, source) {
  const names = { sun:'にほんばれ', rain:'あめ', sand:'すなあらし', snow:'ゆき' };
  if (battle.field.weather?.id === id) { logLine(battle, 'しかし天候は変わらなかった！'); return; }
  const extenders = { sun:'heatrock', rain:'damprock', sand:'smoothrock', snow:'icyrock' };
  const turns = source?.item?.id === extenders[id] ? 8 : 5;
  battle.field.weather = { id, turns };
  logLine(battle, `天気が${names[id]}になった！`);
  for (const b of battle.battlers) updateCastform(battle, b);
}
function setTerrain(battle, id, source) {
  const names = { electric:'エレキフィールド', grassy:'グラスフィールド', misty:'ミストフィールド', psychic:'サイコフィールド' };
  if (battle.field.terrain?.id === id) { logLine(battle, 'しかしフィールドは変わらなかった！'); return; }
  battle.field.terrain = { id, turns: source?.item?.id === 'terrainextender' ? 8 : 5 };
  logLine(battle, `${names[id]}になった！`);
  for (const b of battle.battlers) {
    if (b.item && isGrounded(b, battle.field)) {
      const seeds = { electric:'electricseed', grassy:'grassyseed', misty:'mistyseed', psychic:'psychicseed' };
      if (b.item.id === seeds[id]) {
        logLine(battle, `${nameOf(b)}の${itemName(battle.data, b.item)}！`);
        consumeItem(battle, b);
        applyBoosts(battle, b, (id === 'electric' || id === 'grassy') ? { def: 1 } : { spd: 1 }, b);
      }
    }
  }
}
function updateCastform(battle, b) {
  if (b.pokemon.dex !== 351) return;
  const w = weatherOf(battle, b);
  b.typesOverride = w === 'sun' ? ['Fire'] : w === 'rain' ? ['Water'] : w === 'snow' ? ['Ice'] : ['Normal'];
}

function megaEvolve(battle, b) {
  if (!b.megaForm || b.megaEvolved || b.fainted) return false;
  b.megaEvolved = true;
  b.pokemon = b.megaForm;
  b.abilityId = b.megaForm.abilities[0].id;
  b.stats = realStats(b.pokemon, b.nature, b.config.sp);
  // HP base stat never changes on Mega Evolution, so max HP is unchanged.
  logLine(battle, `${b.basePokemon.nameJa}は${b.pokemon.nameJa}にメガシンカした！`);
  applySwitchInAbility(battle, b, opponentOf(battle, b), { mega: true });
  return true;
}

function applySwitchInAbility(battle, b, foe, opts = {}) {
  const data = battle.data;
  const ab = b.abilityId;
  const announce = (id) => logLine(battle, `${nameOf(b)}の${abilityName(data, id)}！`);
  switch (ab) {
    case 'intimidate': {
      announce(ab);
      if (foe.abilityId === 'guarddog') {
        logLine(battle, `${nameOf(foe)}の${abilityName(data, 'guarddog')}！`);
        applyBoosts(battle, foe, { atk: 1 }, foe);
      } else if (['owntempo','innerfocus','oblivious','scrappy'].includes(foe.abilityId)) {
        logLine(battle, `${nameOf(foe)}はいかくを受けなかった！`);
      } else {
        applyBoosts(battle, foe, { atk: -1 }, b, { intimidate: true });
      }
      break;
    }
    case 'drought': case 'orichalcumpulse': announce(ab); setWeather(battle, 'sun', b); break;
    case 'drizzle': announce(ab); setWeather(battle, 'rain', b); break;
    case 'sandstream': announce(ab); setWeather(battle, 'sand', b); break;
    case 'snowwarning': announce(ab); setWeather(battle, 'snow', b); break;
    case 'electricsurge': announce(ab); setTerrain(battle, 'electric', b); break;
    case 'grassysurge': announce(ab); setTerrain(battle, 'grassy', b); break;
    case 'mistysurge': announce(ab); setTerrain(battle, 'misty', b); break;
    case 'psychicsurge': announce(ab); setTerrain(battle, 'psychic', b); break;
    case 'download': {
      announce(ab);
      const stat = foe.stats.def <= foe.stats.spd ? 'atk' : 'spa';
      applyBoosts(battle, b, { [stat]: 1 }, b);
      break;
    }
    case 'trace': {
      if (!['trace','forecast','flowergift','illusion','imposter','multitype','powerofalchemy','receiver','schooling','stancechange','zenmode','disguise','battlebond','powerconstruct','comatose','shieldsdown','rkssystem','iceface','gulpmissile','hungerswitch','libero','protean'].includes(foe.abilityId)) {
        announce(ab);
        b.abilityId = foe.abilityId;
        logLine(battle, `${nameOf(b)}は${abilityName(data, b.abilityId)}になった！`);
        applySwitchInAbility(battle, b, foe, opts);
      }
      break;
    }
    case 'imposter': {
      announce(ab);
      transformInto(battle, b, foe);
      break;
    }
    case 'frisk':
      if (foe.item) { announce(ab); logLine(battle, `${nameOf(foe)}は${itemName(data, foe.item)}を持っている！`); }
      break;
    case 'anticipation': announce(ab); break;
    case 'forewarn': {
      const moves = battlerMoves(foe).filter(id => data.moves[id]);
      if (moves.length) {
        const strongest = moves.reduce((x, y) => (data.moves[x].power || 0) >= (data.moves[y].power || 0) ? x : y);
        announce(ab);
        logLine(battle, `${nameOf(foe)}は${moveName(data, data.moves[strongest])}を持っている！`);
      }
      break;
    }
    case 'pressure': case 'unnerve': case 'moldbreaker': case 'teravolt': case 'turboblaze':
    case 'airlock': case 'cloudnine': case 'aurabreak': case 'fairyaura': case 'darkaura':
    case 'screencleaner': {
      announce(ab);
      if (ab === 'screencleaner') {
        for (const side of battle.field.sides) { side.reflect = 0; side.lightScreen = 0; side.auroraVeil = 0; }
        logLine(battle, '壁が消えた！');
      }
      break;
    }
    case 'curiousmedicine': {
      announce(ab);
      for (const stat of Object.keys(foe.stages)) foe.stages[stat] = 0;
      logLine(battle, `${nameOf(foe)}の能力変化が元に戻った！`);
      break;
    }
    case 'hospitality': announce(ab); heal(battle, foe, Math.floor(foe.maxHp / 4)); break;
    case 'seedsower': break;
    case 'supersweetsyrup': announce(ab); applyBoosts(battle, foe, { eva: -1 }, b); break;
    case 'embodyaspect': break;
    case 'zerotohero': break;
    case 'commander': break;
    case 'protosynthesis': case 'quarkdrive': {
      const active = ab === 'protosynthesis'
        ? weatherOf(battle, b) === 'sun' || b.item?.id === 'boosterenergy'
        : battle.field.terrain?.id === 'electric' || b.item?.id === 'boosterenergy';
      if (active) {
        announce(ab);
        const stats = ['atk','def','spa','spd','spe'];
        const best = stats.reduce((x, y) => b.stats[x] >= b.stats[y] ? x : y);
        b.volatile.paradoxBoost = best;
        if (b.item?.id === 'boosterenergy') consumeItem(battle, b);
        logLine(battle, `${nameOf(b)}の${STAT_JA[best]}が上がった！`);
      }
      break;
    }
    case 'intrepidsword': announce(ab); applyBoosts(battle, b, { atk: 1 }, b); break;
    case 'dauntlessshield': announce(ab); applyBoosts(battle, b, { def: 1 }, b); break;
    case 'costar': break;
    case 'toxicdebris': break;
  }
  updateCastform(battle, b);
  if (b.item?.id === 'airballoon') logLine(battle, `${nameOf(b)}は${itemName(data, b.item)}で浮いている！`);
  const seeds = { electric:'electricseed', grassy:'grassyseed', misty:'mistyseed', psychic:'psychicseed' };
  const terrain = battle.field.terrain?.id;
  if (terrain && b.item?.id === seeds[terrain] && isGrounded(b, battle.field)) {
    logLine(battle, `${nameOf(b)}の${itemName(data, b.item)}！`);
    consumeItem(battle, b);
    applyBoosts(battle, b, (terrain === 'electric' || terrain === 'grassy') ? { def: 1 } : { spd: 1 }, b);
  }
}
function applySwitchIns(battle) {
  const order = [...battle.battlers].sort((x, y) =>
    effectiveStat(battle, y, 'spe') - effectiveStat(battle, x, 'spe'));
  for (const b of order) applySwitchInAbility(battle, b, opponentOf(battle, b));
}
function transformInto(battle, b, foe) {
  b.transformed = true;
  b.pokemon = foe.pokemon;
  b.typesOverride = [...battlerTypes(foe)];
  b.statsOverride = { ...foe.stats, hp: b.stats.hp };
  b.stages = { ...foe.stages };
  b.abilityId = foe.abilityId;
  b.movesOverride = battlerMoves(foe).filter(Boolean);
  b.pp = {};
  for (const id of b.movesOverride) b.pp[id] = Math.min(5, battle.data.moves[id]?.pp || 5);
  logLine(battle, `${nameOf(b)}は${nameOf(foe)}に変身した！`);
}
function setStance(battle, b, stance) {
  if (b.pokemon.dex !== 681 || b.stance === stance) return;
  b.stance = stance;
  const base = { ...b.pokemon.baseStats };
  if (stance === 'blade') {
    [base.atk, base.def] = [base.def, base.atk];
    [base.spa, base.spd] = [base.spd, base.spa];
  }
  const fake = { ...b.pokemon, baseStats: base };
  const stats = realStats(fake, b.nature, b.config.sp);
  b.stats = { ...stats, hp: b.stats.hp };
  logLine(battle, `${nameOf(b)}は${stance === 'blade' ? 'ブレードフォルム' : 'シールドフォルム'}になった！`);
}

function movePriority(battle, attacker, move) {
  let priority = move.priority || 0;
  if (attacker.abilityId === 'prankster' && move.category === 'Status') priority += 1;
  if (attacker.abilityId === 'galewings' && move.type === 'Flying' && attacker.hp === attacker.maxHp) priority += 1;
  if (move.id === 'grassyglide' && battle.field.terrain?.id === 'grassy' && isGrounded(attacker, battle.field)) priority += 1;
  if (attacker.abilityId === 'triage' && (move.heal || move.drain)) priority += 3;
  if (attacker.abilityId === 'myceliummight' && move.category === 'Status') priority = -1;
  if (attacker.abilityId === 'stall') priority -= 1;
  return priority;
}
function speedOrder(battle, actions) {
  // actions: [{battler, move}] -> sorted execution order
  const scored = actions.map(({ battler, move }) => {
    let bracket = movePriority(battle, battler, move);
    if (battler.custap) bracket += 1;
    if (battler.item?.id === 'quickclaw' && battle.rng() < 0.2) bracket += 0.5;
    if (battler.item?.id === 'laggingtail' || battler.item?.id === 'fullincense') bracket -= 10;
    let speed = effectiveStat(battle, battler, 'spe');
    if (battle.field.trickRoom) speed = -speed;
    return { battler, move, bracket, speed, tie: battle.rng() };
  });
  scored.sort((x, y) => y.bracket - x.bracket || y.speed - x.speed || y.tie - x.tie);
  return scored;
}

const PROTECT_MOVES = ['protect','detect','kingsshield','spikyshield','banefulbunker','obstruct','silktrap','burningbulwark','maxguard'];
const SOUND_BLOCKED = SOUND_MOVES;
function abilityBlocksMove(battle, attacker, defender, move, moveType) {
  // Returns a log message if the defender's ability/item negates the move.
  const ab = defender.abilityId;
  const moldBreaker = ['moldbreaker','teravolt','turboblaze','myceliummight'].includes(attacker.abilityId) && move.category === 'Status' ? true :
    ['moldbreaker','teravolt','turboblaze'].includes(attacker.abilityId);
  if (moldBreaker) return null;
  if (move.category !== 'Status') {
    if (ab === 'levitate' && moveType === 'Ground' && !battle.field.gravity) return 'ふゆう';
    if (defender.item?.id === 'airballoon' && moveType === 'Ground') return 'ふうせん';
    if (ab === 'flashfire' && moveType === 'Fire') { defender.flashFire = true; return 'もらいび（ほのお技が強くなった）'; }
    if (ab === 'waterabsorb' && moveType === 'Water') { heal(battle, defender, Math.floor(defender.maxHp / 4)); return 'ちょすい'; }
    if (ab === 'dryskin' && moveType === 'Water') { heal(battle, defender, Math.floor(defender.maxHp / 4)); return 'かんそうはだ'; }
    if (ab === 'voltabsorb' && moveType === 'Electric') { heal(battle, defender, Math.floor(defender.maxHp / 4)); return 'ちくでん'; }
    if (ab === 'lightningrod' && moveType === 'Electric') { applyBoosts(battle, defender, { spa: 1 }, defender); return 'ひらいしん'; }
    if (ab === 'stormdrain' && moveType === 'Water') { applyBoosts(battle, defender, { spa: 1 }, defender); return 'よびみず'; }
    if (ab === 'sapsipper' && moveType === 'Grass') { applyBoosts(battle, defender, { atk: 1 }, defender); return 'そうしょく'; }
    if (ab === 'motordrive' && moveType === 'Electric') { applyBoosts(battle, defender, { spe: 1 }, defender); return 'でんきエンジン'; }
    if (ab === 'eartheater' && moveType === 'Ground') { heal(battle, defender, Math.floor(defender.maxHp / 4)); return 'どしょく'; }
    if (ab === 'wellbakedbody' && moveType === 'Fire') { applyBoosts(battle, defender, { def: 2 }, defender); return 'こんがりボディ'; }
    if (ab === 'soundproof' && SOUND_BLOCKED.includes(move.id)) return 'ぼうおん';
    if (ab === 'bulletproof' && BALL_MOVES.includes(move.id)) return 'ぼうだん';
    if (ab === 'wonderguard') {
      const eff = typeEffectiveness(moveType, battlerTypes(defender), { freezeDry: move.id === 'freezedry' });
      if (eff <= 1) return 'ふしぎなまもり';
    }
    if (['dazzling','queenlymajesty','armortail'].includes(ab) && movePriority(battle, attacker, move) > 0) return abilityName(battle.data, ab);
  }
  if (battle.field.terrain?.id === 'psychic' && isGrounded(defender, battle.field) &&
      movePriority(battle, attacker, move) > 0 && attacker !== defender) return 'サイコフィールド';
  if (ab === 'goodasgold' && move.category === 'Status') return 'おうごんのからだ';
  if (ab === 'overcoat' && move.flags.powder) return 'ぼうじん';
  if (has(battlerTypes(defender), 'Grass') && move.flags.powder) return 'くさタイプ';
  if (defender.item?.id === 'safetygoggles' && move.flags.powder) return 'ぼうじんゴーグル';
  return null;
}

const TRAPPING_MOVES = ['wrap','bind','firespin','whirlpool','sandtomb','magmastorm','infestation','snap trap','snaptrap','thundercage'];
const CHARGE_MOVES = ['solarbeam','solarblade','skullbash','skyattack','razorwind','geomancy','meteorbeam','electroshot'];
const RECHARGE_MOVES = ['hyperbeam','gigaimpact','rockwrecker','roaroftime','prismaticlaser','frenzyplant','blastburn','hydrocannon','eternabeam','meteorassault'];
const SELF_KO_MOVES = ['explosion','selfdestruct','mistyexplosion','finalgambit','healingwish','lunardance','memento'];
const BYPASS_PROTECT = ['feint','hyperspacehole','hyperspacefury','phantomforce','shadowforce','mightycleave'];

function accuracyCheck(battle, attacker, defender, move) {
  if (move.accuracy === null || move.accuracy === undefined) return true;
  if (attacker.abilityId === 'noguard' || defender.abilityId === 'noguard') return true;
  if (attacker.volatile.lockon) return true;
  if (move.id === 'toxic' && has(battlerTypes(attacker), 'Poison')) return true;
  let acc = move.accuracy;
  if (move.ohko) acc = 30;
  const stage = (attacker.stages.acc || 0) - (defender.stages.eva || 0);
  acc *= accStageMult(clamp(stage, -6, 6));
  if (attacker.abilityId === 'compoundeyes') acc *= 1.3;
  if (attacker.abilityId === 'hustle' && move.category === 'Physical') acc *= 0.8;
  if (attacker.abilityId === 'victorystar') acc *= 1.1;
  if (attacker.item?.id === 'widelens') acc *= 1.1;
  if (attacker.item?.id === 'zoomlens' && attacker.volatile.movedSecond) acc *= 1.2;
  if (attacker.micle) acc *= 1.2;
  if (battle.field.gravity) acc *= 5 / 3;
  const weather = weatherOf(battle, attacker);
  if (defender.abilityId === 'sandveil' && weather === 'sand') acc *= 0.8;
  if (defender.abilityId === 'snowcloak' && weather === 'snow') acc *= 0.8;
  if (defender.abilityId === 'tangledfeet' && defender.volatile.confusion) acc *= 0.5;
  if (defender.item?.id === 'brightpowder' || defender.item?.id === 'laxincense') acc *= 0.9;
  if (move.id === 'thunder' || move.id === 'hurricane') {
    if (weather === 'rain') return true;
    if (weather === 'sun') acc = 50 * accStageMult(clamp(stage, -6, 6));
  }
  if (move.id === 'blizzard' && weather === 'snow') return true;
  return battle.rng() * 100 < acc;
}

function critChance(battle, attacker, defender, move) {
  if (move.willCrit || ['frostbreath','stormthrow','surgingstrikes','wickedblow','flowertrick'].includes(move.id)) return 1;
  if (attacker.volatile.laserfocus) return 1;
  if (battle.field.sides[defender.side].luckyChant) return 0;
  if (['battlearmor','shellarmor'].includes(defender.abilityId) &&
      !['moldbreaker','teravolt','turboblaze'].includes(attacker.abilityId)) return 0;
  if (attacker.abilityId === 'merciless' && (defender.status === 'psn' || defender.status === 'tox')) return 1;
  let stage = (move.critRatio || 1) - 1;
  if (attacker.volatile.focusenergy) stage += 2;
  if (attacker.abilityId === 'superluck') stage += 1;
  if (['scopelens','razorclaw'].includes(attacker.item?.id)) stage += 1;
  if (attacker.item?.id === 'stick' && attacker.pokemon.dex === 83) stage += 2;
  if (attacker.item?.id === 'luckypunch' && attacker.pokemon.dex === 113) stage += 2;
  return [1/24, 1/8, 1/2, 1][clamp(stage, 0, 3)];
}

function canAct(battle, b, move) {
  const data = battle.data;
  if (b.volatile.recharge) {
    delete b.volatile.recharge;
    logLine(battle, `${nameOf(b)}は反動で動けない！`);
    return false;
  }
  if (b.status === 'slp') {
    b.volatile.sleepTurns = (b.volatile.sleepTurns || 0) + 1;
    if (b.volatile.sleepTurns >= 3 || battle.rng() < 1/3) {
      cureStatus(battle, b, ['slp']);
    } else if (move.id !== 'sleeptalk' && move.id !== 'snore') {
      logLine(battle, `${nameOf(b)}はぐっすり眠っている！`);
      return false;
    }
  }
  if (b.status === 'frz') {
    b.volatile.freezeTurns = (b.volatile.freezeTurns || 0) + 1;
    if (b.volatile.freezeTurns >= 3 || battle.rng() < 0.25 || ['flamewheel','flareblitz','fusionflare','scald','steameruption','burnup','pyroball'].includes(move.id)) {
      cureStatus(battle, b, ['frz']);
      b.volatile.freezeTurns = 0;
    } else {
      logLine(battle, `${nameOf(b)}は凍って動けない！`);
      return false;
    }
  }
  if (b.volatile.flinch) {
    delete b.volatile.flinch;
    if (b.abilityId !== 'innerfocus') {
      logLine(battle, `${nameOf(b)}はひるんで動けない！`);
      return false;
    }
  }
  if (b.status === 'par' && battle.rng() < 0.125) {
    logLine(battle, `${nameOf(b)}はしびれて動けない！`);
    return false;
  }
  if (b.volatile.confusion) {
    b.volatile.confusion--;
    if (b.volatile.confusion <= 0) {
      delete b.volatile.confusion;
      logLine(battle, `${nameOf(b)}の混乱が解けた！`);
    } else {
      logLine(battle, `${nameOf(b)}は混乱している！`);
      if (battle.rng() < 1/3) {
        const a = effectiveStat(battle, b, 'atk');
        const d = effectiveStat(battle, b, 'def');
        const dmg = Math.floor(Math.floor(22 * 40 * a / d) / 50) + 2;
        logLine(battle, `わけもわからず自分を攻撃した！`);
        dealDamage(battle, b, b, dmg, null, { indirect: true });
        return false;
      }
    }
  }
  if (b.volatile.infatuation && battle.rng() < 0.5) {
    logLine(battle, `${nameOf(b)}はメロメロで動けない！`);
    return false;
  }
  if (b.volatile.taunt && move.category === 'Status') {
    logLine(battle, `${nameOf(b)}はちょうはつされて変化技が使えない！`);
    return false;
  }
  if (b.volatile.disabled?.move === move.id) {
    logLine(battle, `${nameOf(b)}の${moveName(data, move)}は封じられている！`);
    return false;
  }
  if (b.volatile.torment && b.lastMove === move.id) {
    logLine(battle, `${nameOf(b)}はいちゃもんで同じ技を出せない！`);
    return false;
  }
  if (b.item?.id === 'assaultvest' && move.category === 'Status') {
    logLine(battle, `${nameOf(b)}はとつげきチョッキで変化技が使えない！`);
    return false;
  }
  return true;
}

function applySecondary(battle, attacker, defender, move) {
  if (!move.secondary || defender.fainted) return;
  if (attacker.abilityId === 'sheerforce') return;
  if (defender.abilityId === 'shielddust' || defender.item?.id === 'covertcloak') return;
  const list = move.secondary.list || [move.secondary];
  for (const sec of list) {
    let chance = sec.chance ?? 100;
    if (attacker.abilityId === 'serenegrace') chance *= 2;
    if (battle.rng() * 100 >= chance) continue;
    if (defender.volatile.substitute > 0 && attacker.abilityId !== 'infiltrator') continue;
    if (sec.status) applyStatus(battle, defender, sec.status, attacker, { silent: true });
    if (sec.boosts) applyBoosts(battle, defender, sec.boosts, attacker);
    if (sec.volatileStatus === 'flinch') {
      if (defender.abilityId !== 'innerfocus') {
        defender.volatile.flinch = true;
        logLine(battle, `${nameOf(defender)}はひるんだ！`);
      }
    }
    if (sec.volatileStatus === 'confusion' && defender.abilityId !== 'owntempo' && !defender.volatile.confusion) {
      defender.volatile.confusion = 2 + Math.floor(battle.rng() * 4);
      logLine(battle, `${nameOf(defender)}は混乱した！`);
    }
    if (sec.self?.boosts) applyBoosts(battle, attacker, sec.self.boosts, attacker);
  }
}

function executeDamagingMove(battle, attacker, defender, move) {
  const data = battle.data;
  const moveType = moveTypeOf(battle, attacker, move);
  // Fixed / special damage
  let fixed = null;
  if (['seismictoss','nightshade'].includes(move.id)) fixed = 50;
  if (move.id === 'dragonrage') fixed = 40;
  if (move.id === 'sonicboom') fixed = 20;
  if (move.id === 'superfang' || move.id === 'naturesmadness' || move.id === 'ruination') fixed = Math.max(1, Math.floor(defender.hp / 2));
  if (move.id === 'guardianofalola') fixed = Math.max(1, Math.floor(defender.hp * 0.75));
  if (move.id === 'endeavor') fixed = Math.max(0, defender.hp - attacker.hp);
  if (move.id === 'finalgambit') fixed = attacker.hp;
  if (move.ohko) fixed = defender.hp;
  if (fixed !== null) {
    if (move.ohko && defender.abilityId === 'sturdy') {
      logLine(battle, `${nameOf(defender)}には効かなかった！`);
      return;
    }
    const dealt = dealDamage(battle, attacker, defender, fixed, move, { moveType });
    if (move.id === 'finalgambit') { attacker.hp = 0; checkFaint(battle, attacker, attacker); }
    return dealt;
  }

  let hits = 1;
  if (move.multihit) {
    if (Array.isArray(move.multihit)) {
      if (attacker.abilityId === 'skilllink') hits = move.multihit[1];
      else if (attacker.item?.id === 'loadeddice') hits = 4 + Math.floor(battle.rng() * 2);
      else {
        const r = battle.rng();
        hits = r < 0.35 ? 2 : r < 0.7 ? 3 : r < 0.85 ? 4 : 5;
      }
      hits = clamp(hits, move.multihit[0], move.multihit[1]);
    } else hits = move.multihit;
  }
  if (move.id === 'populationbomb') hits = 10;
  const parental = attacker.abilityId === 'parentalbond' && !move.multihit;
  const totalHits = parental ? 2 : hits;
  let totalDealt = 0;
  let landed = 0;
  for (let hit = 0; hit < totalHits; hit++) {
    if (defender.fainted || attacker.fainted) break;
    if (move.id === 'populationbomb' && hit > 0 && !accuracyCheck(battle, attacker, defender, move)) break;
    if ((move.id === 'triplekick' || move.id === 'tripleaxel') && hit > 0 &&
        battle.rng() * 100 >= (move.accuracy || 90)) break;
    const crit = battle.rng() < critChance(battle, attacker, defender, move);
    const random = 85 + Math.floor(battle.rng() * 16);
    const savedPower = attacker.volatile.powerOverride;
    if (move.id === 'triplekick') attacker.volatile.powerOverride = 10 * (hit + 1);
    if (move.id === 'tripleaxel') attacker.volatile.powerOverride = 20 * (hit + 1);
    const result = calculateDamage(battle, attacker, defender, move, {
      crit, random, parentalBondSecond: parental && hit === 1,
      throughProtect: BYPASS_PROTECT.includes(move.id) || defender.volatile.protectBroken,
    });
    attacker.volatile.powerOverride = savedPower;
    if (hit === 0) {
      if (result.effectiveness === 0) {
        logLine(battle, `${nameOf(defender)}には効かなかった！`);
        return 0;
      }
      if (result.effectiveness > 1) logLine(battle, '効果は抜群だ！');
      else if (result.effectiveness < 1) logLine(battle, '効果はいまひとつのようだ…');
      if (crit) logLine(battle, '急所に当たった！');
    }
    let dmg = result.damage;
    // Resist berry
    if (hit === 0 && defender.item?.id === RESIST_BERRIES[moveType] &&
        (result.effectiveness > 1 || moveType === 'Normal') && defender.abilityId !== 'unnerve') {
      dmg = Math.floor(dmg / 2);
      logLine(battle, `${nameOf(defender)}は${itemName(data, defender.item)}でダメージを弱めた！`);
      consumeItem(battle, defender);
    }
    const dealt = dealDamage(battle, attacker, defender, dmg, move, {
      moveType, effectiveness: result.effectiveness,
    });
    totalDealt += dealt;
    if (dealt > 0) landed++;
    if (move.id === 'fellstinger' && defender.fainted) applyBoosts(battle, attacker, { atk: 3 }, attacker);
  }
  if (totalHits > 1 && landed > 0) logLine(battle, `${landed}回当たった！`);

  if (totalDealt > 0) {
    applySecondary(battle, attacker, defender, move);
    if (move.drain) {
      const ratio = move.drain[0] / move.drain[1];
      const amount = Math.max(1, Math.floor(totalDealt * ratio));
      if (defender.abilityId === 'liquidooze') {
        logLine(battle, `${nameOf(defender)}の${abilityName(data, 'liquidooze')}！`);
        dealDamage(battle, defender, attacker, amount, null, { indirect: true });
      } else heal(battle, attacker, amount);
    }
    if (move.recoil && attacker.abilityId !== 'rockhead' && attacker.abilityId !== 'magicguard') {
      const ratio = move.recoil[0] / move.recoil[1];
      dealDamage(battle, attacker, attacker, Math.max(1, Math.floor(totalDealt * ratio)), null, { indirect: true });
      logLine(battle, `${nameOf(attacker)}は反動ダメージを受けた！`);
    }
    if (['mindblown','steelbeam','chloroblast'].includes(move.id)) {
      dealDamage(battle, attacker, attacker, Math.floor(attacker.maxHp / 2), null, { indirect: true });
    }
    if (attacker.item?.id === 'lifeorb' && attacker.abilityId !== 'sheerforce' && attacker.abilityId !== 'magicguard') {
      dealDamage(battle, attacker, attacker, Math.max(1, Math.floor(attacker.maxHp / 10)), null, { indirect: true });
      logLine(battle, `${nameOf(attacker)}は${itemName(data, attacker.item)}の反動を受けた！`);
    }
    if (TRAPPING_MOVES.includes(move.id) && !defender.fainted) {
      defender.volatile.trapped = { turns: attacker.item?.id === 'gripclaw' ? 7 : 4 + Math.floor(battle.rng() * 2), move: move.id };
      logLine(battle, `${nameOf(defender)}は締め付けられた！`);
    }
    if (move.id === 'knockoff' && defender.item && !defender.item.megaStone && defender.abilityId !== 'stickyhold') {
      logLine(battle, `${nameOf(defender)}の${itemName(data, defender.item)}を叩き落とした！`);
      consumeItem(battle, defender);
    }
    if (['thief','covet'].includes(move.id) && !attacker.item && defender.item && !defender.item.megaStone) {
      attacker.item = defender.item; defender.item = null;
      logLine(battle, `${nameOf(attacker)}は${itemName(data, attacker.item)}を盗んだ！`);
    }
    if (['incinerate'].includes(move.id) && defender.item?.id.endsWith('berry')) {
      logLine(battle, `${nameOf(defender)}の${itemName(data, defender.item)}は燃えた！`);
      consumeItem(battle, defender);
    }
    if (['pluck','bugbite'].includes(move.id) && defender.item?.id.endsWith('berry')) {
      logLine(battle, `${nameOf(attacker)}は${nameOf(defender)}の${itemName(data, defender.item)}を食べた！`);
      const berry = defender.item;
      consumeItem(battle, defender);
      const saved = attacker.item;
      attacker.item = berry;
      cureWithBerry(battle, attacker);
      pinchBerryCheck(battle, attacker);
      if (attacker.item === berry) attacker.item = saved;
    }
    if (move.id === 'brickbreak' || move.id === 'psychicfangs' || move.id === 'ragingbull') {
      const side = battle.field.sides[defender.side];
      if (side.reflect || side.lightScreen || side.auroraVeil) {
        side.reflect = 0; side.lightScreen = 0; side.auroraVeil = 0;
        logLine(battle, '壁が壊れた！');
      }
    }
    if (move.id === 'rapidspin' || move.id === 'mortalspin') {
      const side = battle.field.sides[attacker.side];
      side.stealthRock = false; side.spikes = 0; side.toxicSpikes = 0; side.stickyWeb = false;
      delete attacker.volatile.leechseed; delete attacker.volatile.trapped;
      if (move.id === 'rapidspin') applyBoosts(battle, attacker, { spe: 1 }, attacker);
    }
    if (move.id === 'defog') {
      for (const side of battle.field.sides) {
        side.stealthRock = false; side.spikes = 0; side.toxicSpikes = 0; side.stickyWeb = false;
        side.reflect = 0; side.lightScreen = 0; side.auroraVeil = 0;
      }
      applyBoosts(battle, defender, { eva: -1 }, attacker);
    }
    if (move.self?.boosts) applyBoosts(battle, attacker, move.self.boosts, attacker);
    if (attacker.abilityId === 'speedboost') { /* end of turn */ }
    if (attacker.abilityId === 'moody') { /* end of turn */ }
    if (defender.abilityId === 'cottondown' && !defender.fainted) {
      applyBoosts(battle, attacker, { spe: -1 }, defender);
    }
    if (defender.abilityId === 'seedsower' && !battle.field.terrain) setTerrain(battle, 'grassy', defender);
    if (defender.abilityId === 'sandspit' && weatherOf(battle, defender) !== 'sand') setWeather(battle, 'sand', defender);
    if (defender.abilityId === 'toxicdebris' && move.category === 'Physical') {
      battle.field.sides[attacker.side].toxicSpikes = Math.min(2, battle.field.sides[attacker.side].toxicSpikes + 1);
      logLine(battle, 'どくびしが撒かれた！');
    }
  }
  return totalDealt;
}

function executeStatusMove(battle, attacker, defender, move) {
  const data = battle.data;
  const side = battle.field.sides[attacker.side];
  const foeSide = battle.field.sides[defender.side];
  const id = move.id;

  if (PROTECT_MOVES.includes(id)) {
    const chance = Math.pow(1/3, attacker.protectChain);
    if (battle.rng() < chance) {
      attacker.volatile.protect = true;
      if (id === 'kingsshield') attacker.volatile.kingsshield = true;
      if (id === 'spikyshield') attacker.volatile.spikyshield = true;
      if (id === 'banefulbunker') attacker.volatile.banefulbunker = true;
      if (id === 'obstruct') attacker.volatile.obstruct = true;
      if (id === 'silktrap') attacker.volatile.silktrap = true;
      if (id === 'burningbulwark') attacker.volatile.burningbulwark = true;
      attacker.protectChain++;
      logLine(battle, `${nameOf(attacker)}は守りの体勢に入った！`);
      if (id === 'kingsshield') setStance(battle, attacker, 'shield');
      return true;
    }
    attacker.protectChain = 0;
    logLine(battle, 'しかし失敗した！');
    return false;
  }
  attacker.protectChain = 0;
  if (['quickguard','wideguard','craftyshield','matblock'].includes(id)) {
    attacker.volatile.protect = true;
    logLine(battle, `${nameOf(attacker)}は守りの体勢に入った！`);
    return true;
  }
  if (id === 'endure') { attacker.volatile.endure = true; logLine(battle, `${nameOf(attacker)}はこらえる体勢に入った！`); return true; }
  if (id === 'substitute') {
    const cost = Math.floor(attacker.maxHp / 4);
    if (attacker.hp <= cost || attacker.volatile.substitute) { logLine(battle, 'しかし失敗した！'); return false; }
    attacker.hp -= cost;
    attacker.volatile.substitute = cost;
    logLine(battle, `${nameOf(attacker)}はみがわりを作った！`);
    return true;
  }
  if (id === 'shedtail') {
    const cost = Math.floor(attacker.maxHp / 2);
    if (attacker.hp <= cost) { logLine(battle, 'しかし失敗した！'); return false; }
    attacker.hp -= cost;
    attacker.volatile.substitute = Math.floor(attacker.maxHp / 4);
    logLine(battle, `${nameOf(attacker)}はみがわりを作った！（交代先がいない）`);
    return true;
  }
  if (id === 'bellydrum') {
    if (attacker.hp <= attacker.maxHp / 2 || attacker.stages.atk >= 6) { logLine(battle, 'しかし失敗した！'); return false; }
    attacker.hp -= Math.floor(attacker.maxHp / 2);
    attacker.stages.atk = 6;
    logLine(battle, `${nameOf(attacker)}はHPを削ってこうげきを最大まで上げた！`);
    return true;
  }
  if (id === 'filletaway') {
    if (attacker.hp <= attacker.maxHp / 2) { logLine(battle, 'しかし失敗した！'); return false; }
    attacker.hp -= Math.floor(attacker.maxHp / 2);
    applyBoosts(battle, attacker, { atk: 2, spa: 2, spe: 2 }, attacker);
    return true;
  }
  if (id === 'clangoroussoul') {
    if (attacker.hp <= attacker.maxHp / 3) { logLine(battle, 'しかし失敗した！'); return false; }
    attacker.hp -= Math.floor(attacker.maxHp / 3);
    applyBoosts(battle, attacker, { atk: 1, def: 1, spa: 1, spd: 1, spe: 1 }, attacker);
    return true;
  }
  if (id === 'rest') {
    if (attacker.hp === attacker.maxHp) { logLine(battle, 'しかし失敗した！'); return false; }
    attacker.status = 'slp'; attacker.volatile.sleepTurns = -1;
    attacker.hp = attacker.maxHp;
    logLine(battle, `${nameOf(attacker)}は眠ってHPを全回復した！`);
    cureWithBerry(battle, attacker);
    return true;
  }
  if (move.heal) {
    let ratio = move.heal[0] / move.heal[1];
    const weather = weatherOf(battle, attacker);
    if (['morningsun','synthesis','moonlight'].includes(id)) {
      ratio = weather === 'sun' ? 2/3 : weather ? 1/4 : 1/2;
    }
    if (id === 'shoreup' && weather === 'sand') ratio = 2/3;
    if (id === 'strengthsap') {
      const amount = effectiveStat(battle, defender, 'atk');
      heal(battle, attacker, amount);
      applyBoosts(battle, defender, { atk: -1 }, attacker);
      return true;
    }
    if (attacker.hp === attacker.maxHp) { logLine(battle, 'しかし失敗した！'); return false; }
    heal(battle, attacker, Math.floor(attacker.maxHp * ratio));
    if (id === 'roost') attacker.volatile.roost = true;
    return true;
  }
  if (id === 'wish') {
    attacker.wish = { turns: 1, amount: Math.floor(attacker.maxHp / 2) };
    logLine(battle, `${nameOf(attacker)}は願い事をした！`);
    return true;
  }
  if (id === 'painsplit') {
    const avg = Math.floor((attacker.hp + defender.hp) / 2);
    attacker.hp = Math.min(attacker.maxHp, avg);
    defender.hp = Math.min(defender.maxHp, avg);
    logLine(battle, 'お互いのHPを分け合った！');
    return true;
  }
  if (id === 'haze') {
    for (const b of battle.battlers) for (const s of Object.keys(b.stages)) b.stages[s] = 0;
    logLine(battle, '能力変化がすべて元に戻った！');
    return true;
  }
  if (id === 'clearsmog') { for (const s of Object.keys(defender.stages)) defender.stages[s] = 0; }
  if (id === 'psychup') { attacker.stages = { ...defender.stages }; logLine(battle, `${nameOf(attacker)}は能力変化をコピーした！`); return true; }
  if (id === 'heartswap') { [attacker.stages, defender.stages] = [defender.stages, attacker.stages]; logLine(battle, '能力変化が入れ替わった！'); return true; }
  if (id === 'powerswap') {
    [attacker.stages.atk, defender.stages.atk] = [defender.stages.atk, attacker.stages.atk];
    [attacker.stages.spa, defender.stages.spa] = [defender.stages.spa, attacker.stages.spa];
    return true;
  }
  if (id === 'guardswap') {
    [attacker.stages.def, defender.stages.def] = [defender.stages.def, attacker.stages.def];
    [attacker.stages.spd, defender.stages.spd] = [defender.stages.spd, attacker.stages.spd];
    return true;
  }
  if (id === 'speedswap') { [attacker.stages.spe, defender.stages.spe] = [defender.stages.spe, attacker.stages.spe]; return true; }
  if (id === 'topsyturvy') {
    for (const s of Object.keys(defender.stages)) defender.stages[s] = -defender.stages[s];
    logLine(battle, `${nameOf(defender)}の能力変化が逆転した！`);
    return true;
  }
  if (id === 'transform') { transformInto(battle, attacker, defender); return true; }
  if (id === 'conversion') {
    const first = battlerMoves(attacker).map(m => data.moves[m]).find(Boolean);
    if (first) { attacker.typesOverride = [first.type]; logLine(battle, `${nameOf(attacker)}は${TYPE_JA[first.type]}タイプになった！`); }
    return true;
  }
  if (id === 'reflecttype') { attacker.typesOverride = [...battlerTypes(defender)]; logLine(battle, `${nameOf(attacker)}は相手と同じタイプになった！`); return true; }
  if (id === 'soak') { defender.typesOverride = ['Water']; logLine(battle, `${nameOf(defender)}はみずタイプになった！`); return true; }
  if (id === 'magicpowder') { defender.typesOverride = ['Psychic']; logLine(battle, `${nameOf(defender)}はエスパータイプになった！`); return true; }
  if (id === 'forestscurse') { defender.typesOverride = [...new Set([...battlerTypes(defender), 'Grass'])]; logLine(battle, `${nameOf(defender)}にくさタイプが追加された！`); return true; }
  if (id === 'trickortreat') { defender.typesOverride = [...new Set([...battlerTypes(defender), 'Ghost'])]; logLine(battle, `${nameOf(defender)}にゴーストタイプが追加された！`); return true; }
  if (id === 'burnup') { attacker.typesOverride = battlerTypes(attacker).filter(t => t !== 'Fire'); logLine(battle, `${nameOf(attacker)}はほのおタイプを失った！`); return true; }
  if (id === 'doubleshock') { attacker.typesOverride = battlerTypes(attacker).filter(t => t !== 'Electric'); return true; }
  if (id === 'curse') {
    if (has(battlerTypes(attacker), 'Ghost')) {
      dealDamage(battle, attacker, attacker, Math.floor(attacker.maxHp / 2), null, { indirect: true });
      defender.volatile.curse = true;
      logLine(battle, `${nameOf(defender)}は呪われた！`);
    } else applyBoosts(battle, attacker, { atk: 1, def: 1, spe: -1 }, attacker);
    return true;
  }
  if (id === 'leechseed') {
    if (has(battlerTypes(defender), 'Grass')) { logLine(battle, `${nameOf(defender)}には効かなかった！`); return false; }
    defender.volatile.leechseed = true;
    logLine(battle, `${nameOf(defender)}に種が植え付けられた！`);
    return true;
  }
  if (id === 'yawn') { defender.volatile.yawn = 1; logLine(battle, `${nameOf(defender)}は眠気を誘われた！`); return true; }
  if (id === 'perishsong') {
    for (const b of battle.battlers) if (!b.perish && b.abilityId !== 'soundproof') b.perish = 3;
    logLine(battle, 'ほろびのうたが響いた！');
    return true;
  }
  if (id === 'destinybond') { attacker.volatile.destinybond = true; logLine(battle, `${nameOf(attacker)}は道連れの準備をした！`); return true; }
  if (id === 'grudge') { attacker.volatile.grudge = true; return true; }
  if (id === 'stockpile') {
    attacker.stockpile = Math.min(3, attacker.stockpile + 1);
    applyBoosts(battle, attacker, { def: 1, spd: 1 }, attacker);
    return true;
  }
  if (id === 'swallow') {
    if (!attacker.stockpile) { logLine(battle, 'しかし失敗した！'); return false; }
    heal(battle, attacker, Math.floor(attacker.maxHp * [0, 1/4, 1/2, 1][attacker.stockpile]));
    attacker.stockpile = 0;
    return true;
  }
  if (id === 'spitup') { attacker.stockpile = 0; return true; }
  if (id === 'charge') { attacker.charged = true; applyBoosts(battle, attacker, { spd: 1 }, attacker); return true; }
  if (id === 'defensecurl') { attacker.volatile.defensecurl = true; applyBoosts(battle, attacker, { def: 1 }, attacker); return true; }
  if (id === 'minimize') { attacker.volatile.minimized = true; applyBoosts(battle, attacker, { eva: 2 }, attacker); return true; }
  if (id === 'focusenergy') { attacker.volatile.focusenergy = true; logLine(battle, `${nameOf(attacker)}は気合をためた！`); return true; }
  if (id === 'laserfocus') { attacker.volatile.laserfocus = true; return true; }
  if (id === 'lockon' || id === 'mindreader') { attacker.volatile.lockon = true; logLine(battle, `${nameOf(attacker)}は狙いを定めた！`); return true; }
  if (id === 'foresight' || id === 'odorsleuth' || id === 'miracleeye') {
    defender.volatile.identified = true;
    logLine(battle, `${nameOf(defender)}は見破られた！`);
    return true;
  }
  if (id === 'taunt') { defender.volatile.taunt = 3; logLine(battle, `${nameOf(defender)}はちょうはつされた！`); return true; }
  if (id === 'encore') {
    if (!defender.lastMove) { logLine(battle, 'しかし失敗した！'); return false; }
    defender.volatile.encore = { move: defender.lastMove, turns: 3 };
    logLine(battle, `${nameOf(defender)}はアンコールされた！`);
    return true;
  }
  if (id === 'disable') {
    if (!defender.lastMove) { logLine(battle, 'しかし失敗した！'); return false; }
    defender.volatile.disabled = { move: defender.lastMove, turns: 4 };
    logLine(battle, `${nameOf(defender)}の${moveName(data, data.moves[defender.lastMove])}は封じられた！`);
    return true;
  }
  if (id === 'torment') { defender.volatile.torment = true; return true; }
  if (id === 'healblock') { defender.volatile.healblock = 5; logLine(battle, `${nameOf(defender)}は回復できなくなった！`); return true; }
  if (id === 'embargo') { defender.volatile.embargo = 5; logLine(battle, `${nameOf(defender)}は道具が使えなくなった！`); return true; }
  if (id === 'gastroacid') { defender.abilitySuppressed = true; defender.abilityId = 'none'; logLine(battle, `${nameOf(defender)}の特性が消えた！`); return true; }
  if (id === 'worryseed') { defender.abilityId = 'insomnia'; logLine(battle, `${nameOf(defender)}の特性がふみんになった！`); return true; }
  if (id === 'simplebeam') { defender.abilityId = 'simple'; return true; }
  if (id === 'entrainment') { defender.abilityId = attacker.abilityId; logLine(battle, `${nameOf(defender)}の特性が${abilityName(data, defender.abilityId)}になった！`); return true; }
  if (id === 'skillswap') {
    [attacker.abilityId, defender.abilityId] = [defender.abilityId, attacker.abilityId];
    logLine(battle, '特性が入れ替わった！');
    return true;
  }
  if (id === 'roleplay') { attacker.abilityId = defender.abilityId; logLine(battle, `${nameOf(attacker)}は${abilityName(data, attacker.abilityId)}になった！`); return true; }
  if (id === 'doodle') { attacker.abilityId = defender.abilityId; return true; }
  if (id === 'attract') {
    if (defender.abilityId === 'oblivious') { logLine(battle, `${nameOf(defender)}には効かなかった！`); return false; }
    defender.volatile.infatuation = true;
    logLine(battle, `${nameOf(defender)}はメロメロになった！`);
    return true;
  }
  if (id === 'confuseray' || id === 'supersonic' || id === 'sweetkiss' || id === 'teeterdance' || id === 'flatter' || id === 'swagger') {
    if (defender.abilityId !== 'owntempo' && !defender.volatile.confusion) {
      defender.volatile.confusion = 2 + Math.floor(battle.rng() * 4);
      logLine(battle, `${nameOf(defender)}は混乱した！`);
    }
    if (id === 'flatter') applyBoosts(battle, defender, { spa: 1 }, attacker);
    if (id === 'swagger') applyBoosts(battle, defender, { atk: 2 }, attacker);
    return true;
  }
  if (id === 'magnetrise') { attacker.volatile.magnetrise = 5; logLine(battle, `${nameOf(attacker)}は浮き上がった！`); return true; }
  if (id === 'telekinesis') { defender.volatile.telekinesis = 3; return true; }
  if (id === 'ingrain') { attacker.volatile.ingrain = true; logLine(battle, `${nameOf(attacker)}は根を張った！`); return true; }
  if (id === 'aquaring') { attacker.volatile.aquaring = true; return true; }
  if (id === 'nightmare') {
    if (defender.status !== 'slp') { logLine(battle, 'しかし失敗した！'); return false; }
    defender.volatile.nightmare = true;
    return true;
  }
  if (id === 'tarshot') { defender.volatile.tarshot = true; applyBoosts(battle, defender, { spe: -1 }, attacker); return true; }
  if (id === 'octolock') { defender.volatile.octolock = true; logLine(battle, `${nameOf(defender)}は捕らえられた！`); return true; }
  if (id === 'saltcure') { defender.volatile.saltcure = true; return true; }
  if (id === 'syrupbomb') { defender.volatile.syrupbomb = 3; return true; }
  if (id === 'trick' || id === 'switcheroo') {
    if (attacker.item?.megaStone || defender.item?.megaStone) { logLine(battle, 'しかし失敗した！'); return false; }
    [attacker.item, defender.item] = [defender.item, attacker.item];
    logLine(battle, '持ち物を入れ替えた！');
    return true;
  }
  if (id === 'bestow') {
    if (!attacker.item || defender.item) { logLine(battle, 'しかし失敗した！'); return false; }
    defender.item = attacker.item; attacker.item = null;
    return true;
  }
  if (id === 'recycle') {
    if (!attacker.item && attacker.lastItem) { attacker.item = attacker.lastItem; logLine(battle, `${nameOf(attacker)}は${itemName(data, attacker.item)}を拾った！`); return true; }
    logLine(battle, 'しかし失敗した！'); return false;
  }
  if (id === 'courtchange') {
    [battle.field.sides[0], battle.field.sides[1]] = [battle.field.sides[1], battle.field.sides[0]];
    logLine(battle, '場の効果が入れ替わった！');
    return true;
  }
  if (id === 'tidyup') {
    for (const s of battle.field.sides) { s.stealthRock = false; s.spikes = 0; s.toxicSpikes = 0; s.stickyWeb = false; }
    applyBoosts(battle, attacker, { atk: 1, spe: 1 }, attacker);
    return true;
  }
  if (id === 'defog') {
    for (const s of battle.field.sides) {
      s.stealthRock = false; s.spikes = 0; s.toxicSpikes = 0; s.stickyWeb = false;
      s.reflect = 0; s.lightScreen = 0; s.auroraVeil = 0;
    }
    applyBoosts(battle, defender, { eva: -1 }, attacker);
    return true;
  }
  if (move.weather) { setWeather(battle, move.weather === 'sunnyday' ? 'sun' : move.weather === 'raindance' ? 'rain' : move.weather === 'sandstorm' ? 'sand' : 'snow', attacker); return true; }
  if (move.terrain) { setTerrain(battle, move.terrain.replace('terrain', ''), attacker); return true; }
  if (move.pseudoWeather === 'trickroom') {
    battle.field.trickRoom = battle.field.trickRoom ? 0 : 5;
    logLine(battle, battle.field.trickRoom ? 'トリックルームになった！' : 'トリックルームが消えた！');
    return true;
  }
  if (move.pseudoWeather === 'gravity') { battle.field.gravity = 5; logLine(battle, '重力が強くなった！'); return true; }
  if (move.pseudoWeather === 'magicroom') { battle.field.magicRoom = 5; logLine(battle, 'マジックルームになった！'); return true; }
  if (move.pseudoWeather === 'wonderroom') { battle.field.wonderRoom = 5; logLine(battle, 'ワンダールームになった！'); return true; }
  if (move.sideCondition) {
    const key = move.sideCondition;
    const turns = attacker.item?.id === 'lightclay' && ['reflect','lightscreen','auroraveil'].includes(key) ? 8 : 5;
    if (key === 'reflect') side.reflect = turns;
    else if (key === 'lightscreen') side.lightScreen = turns;
    else if (key === 'auroraveil') {
      if (weatherOf(battle, attacker) !== 'snow') { logLine(battle, 'しかし失敗した！'); return false; }
      side.auroraVeil = turns;
    }
    else if (key === 'tailwind') side.tailwind = 4;
    else if (key === 'safeguard') side.safeguard = 5;
    else if (key === 'mist') side.mist = 5;
    else if (key === 'luckychant') side.luckyChant = 5;
    else if (key === 'stealthrock') foeSide.stealthRock = true;
    else if (key === 'spikes') foeSide.spikes = Math.min(3, foeSide.spikes + 1);
    else if (key === 'toxicspikes') foeSide.toxicSpikes = Math.min(2, foeSide.toxicSpikes + 1);
    else if (key === 'stickyweb') foeSide.stickyWeb = true;
    logLine(battle, `${moveName(data, move)}の効果が場に残った！`);
    return true;
  }
  if (['healbell','aromatherapy'].includes(id)) { cureStatus(battle, attacker); return true; }
  if (id === 'refresh') { cureStatus(battle, attacker, ['brn','par','psn','tox']); return true; }
  if (id === 'safeguard' || id === 'mist') { /* handled by sideCondition */ }
  if (['roar','whirlwind'].includes(id)) { logLine(battle, 'しかし交代先がいない！'); return false; }
  if (['batonpass','teleport','healingwish','lunardance'].includes(id)) {
    logLine(battle, 'しかし交代先がいない！');
    if (id === 'healingwish' || id === 'lunardance') { attacker.hp = 0; checkFaint(battle, attacker, attacker); }
    return false;
  }
  if (id === 'memento') {
    applyBoosts(battle, defender, { atk: -2, spa: -2 }, attacker);
    attacker.hp = 0; checkFaint(battle, attacker, attacker);
    return true;
  }
  if (id === 'partingshot') { applyBoosts(battle, defender, { atk: -1, spa: -1 }, attacker); logLine(battle, '（交代先がいない）'); return true; }
  if (['helpinghand','allyswitch','followme','ragepowder','spotlight','instruct','decorate','coaching','lifedew','junglehealing','floralhealing','healpulse','pollenpuff'].includes(id)) {
    logLine(battle, '味方がいないため効果がなかった！');
    return false;
  }
  if (id === 'sleeptalk' || id === 'copycat' || id === 'mirrormove' || id === 'metronome' || id === 'assist' || id === 'mimic' || id === 'sketch') {
    return executeCalledMove(battle, attacker, defender, move);
  }
  if (id === 'naturepower') {
    const terrain = battle.field.terrain?.id;
    const called = terrain === 'electric' ? 'thunderbolt' : terrain === 'grassy' ? 'energyball' :
      terrain === 'misty' ? 'moonblast' : terrain === 'psychic' ? 'psychic' : 'triattack';
    return executeMoveById(battle, attacker, defender, called, { called: true });
  }
  if (id === 'shellsidearm') { /* damaging, handled elsewhere */ }
  // Generic: status, boosts, volatile
  let did = false;
  if (move.status) {
    const target = ['self','allySide','allyTeam'].includes(move.target) ? attacker : defender;
    did = applyStatus(battle, target, move.status, attacker) || did;
  }
  if (move.boosts) {
    const target = ['self','allySide','allyTeam'].includes(move.target) ? attacker : defender;
    did = applyBoosts(battle, target, move.boosts, attacker) || did;
  }
  if (move.volatileStatus === 'confusion' && defender.abilityId !== 'owntempo') {
    defender.volatile.confusion = 2 + Math.floor(battle.rng() * 4);
    logLine(battle, `${nameOf(defender)}は混乱した！`);
    did = true;
  }
  if (move.self?.boosts) did = applyBoosts(battle, attacker, move.self.boosts, attacker) || did;
  if (!did) logLine(battle, 'しかし何も起こらなかった！');
  return did;
}

function executeCalledMove(battle, attacker, defender, move) {
  const data = battle.data;
  let calledId = null;
  if (move.id === 'sleeptalk') {
    const options = battlerMoves(attacker).filter(id => id && id !== 'sleeptalk' && data.moves[id]);
    if (attacker.status !== 'slp' || !options.length) { logLine(battle, 'しかし失敗した！'); return false; }
    calledId = options[Math.floor(battle.rng() * options.length)];
  } else if (move.id === 'copycat') calledId = battle.lastMoveUsed;
  else if (move.id === 'mirrormove') calledId = defender.lastMove;
  else if (move.id === 'assist') {
    const options = battlerMoves(attacker).filter(id => id && id !== 'assist');
    calledId = options[Math.floor(battle.rng() * options.length)];
  } else if (move.id === 'metronome') {
    const all = Object.keys(data.moves).filter(id => !['metronome','struggle','sketch','mimic'].includes(id));
    calledId = all[Math.floor(battle.rng() * all.length)];
  } else if (move.id === 'mimic' || move.id === 'sketch') {
    if (!defender.lastMove) { logLine(battle, 'しかし失敗した！'); return false; }
    const idx = battlerMoves(attacker).indexOf(move.id);
    attacker.movesOverride = [...battlerMoves(attacker)];
    attacker.movesOverride[idx] = defender.lastMove;
    attacker.pp[defender.lastMove] = data.moves[defender.lastMove].pp;
    logLine(battle, `${nameOf(attacker)}は${moveName(data, data.moves[defender.lastMove])}を覚えた！`);
    return true;
  }
  if (!calledId || !data.moves[calledId]) { logLine(battle, 'しかし失敗した！'); return false; }
  logLine(battle, `${moveName(data, data.moves[calledId])}が出た！`);
  return executeMoveById(battle, attacker, defender, calledId, { called: true });
}

function executeMoveById(battle, attacker, defender, moveId, opts = {}) {
  const data = battle.data;
  let move = data.moves[moveId];
  if (!move) move = { id: 'struggle', nameJa: 'わるあがき', nameEn: 'Struggle', type: 'Normal', category: 'Physical', power: 50, accuracy: null, pp: 1, priority: 0, target: 'normal', flags: {} };
  if (attacker.fainted || battle.finished) return false;
  if (defender.fainted && !['self','allySide','allyTeam'].includes(move.target)) return false;

  if (!opts.called) {
    if (!canAct(battle, attacker, move)) { attacker.lastMoveFailed = true; return false; }
    // Choice lock / encore
    if (attacker.volatile.encore && attacker.volatile.encore.move !== moveId) {
      moveId = attacker.volatile.encore.move;
      move = data.moves[moveId];
    }
    if (attacker.choiceLock && attacker.choiceLock !== moveId) {
      moveId = attacker.choiceLock;
      move = data.moves[moveId];
    }
    if ((attacker.pp[moveId] ?? 1) <= 0) {
      logLine(battle, `${nameOf(attacker)}の${moveName(data, move)}はPPが切れている！`);
      moveId = 'struggle';
      move = { id: 'struggle', nameJa: 'わるあがき', nameEn: 'Struggle', type: 'Normal', category: 'Physical', power: 50, accuracy: null, pp: 1, priority: 0, target: 'normal', flags: {} };
    } else {
      attacker.pp[moveId] = (attacker.pp[moveId] ?? move.pp) - 1;
      if (defender.abilityId === 'pressure') attacker.pp[moveId] = Math.max(0, attacker.pp[moveId] - 1);
    }
    if (['choiceband','choicespecs','choicescarf'].includes(attacker.item?.id) && !attacker.choiceLock) {
      attacker.choiceLock = moveId;
    }
  }
  logLine(battle, `${nameOf(attacker)}の${moveName(data, move)}！`);
  attacker.lastMove = moveId;
  battle.lastMoveUsed = moveId;
  attacker.volatile.lastMoveContact = !!move.flags.contact;
  if (move.flags.contact) defender.volatile.tookContact = true;
  setStance(battle, attacker, move.category === 'Status' && move.id !== 'kingsshield' ? attacker.stance : 'blade');
  if (move.id === 'kingsshield') setStance(battle, attacker, 'shield');
  if (attacker.abilityId === 'protean' || attacker.abilityId === 'libero') {
    if (!attacker.volatile.proteanUsed) {
      attacker.volatile.proteanUsed = true;
      attacker.typesOverride = [moveTypeOf(battle, attacker, move)];
      logLine(battle, `${nameOf(attacker)}は${TYPE_JA[attacker.typesOverride[0]]}タイプになった！`);
    }
  }
  // First-turn-only moves
  if (['fakeout','firstimpression'].includes(move.id) && attacker.turnsActive > 1) {
    logLine(battle, 'しかし失敗した！');
    attacker.lastMoveFailed = true;
    return false;
  }
  if (move.id === 'suckerpunch' || move.id === 'thunderclap' || move.id === 'upperhand') {
    const foeMove = defender.volatile.selectedMove ? data.moves[defender.volatile.selectedMove] : null;
    const foeAttacking = foeMove && foeMove.category !== 'Status' && !defender.volatile.acted;
    const foePriority = foeMove && movePriority(battle, defender, foeMove) > 0;
    if ((move.id === 'upperhand' && !foePriority) || (move.id !== 'upperhand' && !foeAttacking)) {
      logLine(battle, 'しかし失敗した！');
      attacker.lastMoveFailed = true;
      return false;
    }
  }
  if (move.id === 'dreameater' && defender.status !== 'slp') {
    logLine(battle, 'しかし失敗した！');
    attacker.lastMoveFailed = true;
    return false;
  }
  if (move.id === 'snore' && attacker.status !== 'slp') {
    logLine(battle, 'しかし失敗した！');
    return false;
  }
  if (move.id === 'steelroller' && !battle.field.terrain) {
    logLine(battle, 'しかし失敗した！');
    return false;
  }
  if (move.id === 'expandingforce' || move.id === 'mistyexplosion') { /* power handled */ }
  // Charge moves
  if (CHARGE_MOVES.includes(move.id) && !attacker.volatile.charging) {
    const weather = weatherOf(battle, attacker);
    const instant = (['solarbeam','solarblade'].includes(move.id) && weather === 'sun') ||
      attacker.item?.id === 'powerherb';
    if (!instant) {
      attacker.volatile.charging = move.id;
      logLine(battle, `${nameOf(attacker)}は力をためている！`);
      if (move.id === 'meteorbeam') applyBoosts(battle, attacker, { spa: 1 }, attacker);
      if (move.id === 'electroshot') applyBoosts(battle, attacker, { spa: 1 }, attacker);
      if (move.id === 'skullbash') applyBoosts(battle, attacker, { def: 1 }, attacker);
      return true;
    }
    if (attacker.item?.id === 'powerherb') consumeItem(battle, attacker);
  }
  if (attacker.volatile.charging === move.id) delete attacker.volatile.charging;

  const targetsFoe = !['self','allySide','allyTeam'].includes(move.target);
  // Protect
  if (targetsFoe && defender.volatile.protect && !BYPASS_PROTECT.includes(move.id)) {
    const piercing = (attacker.abilityId === 'piercingdrill' || attacker.abilityId === 'unseenfist') && move.flags.contact;
    if (!piercing) {
      logLine(battle, `${nameOf(defender)}は攻撃を防いだ！`);
      attacker.lastMoveFailed = true;
      if (move.id === 'feint') delete defender.volatile.protect;
      return false;
    }
    defender.volatile.protectBroken = true;
    logLine(battle, `${nameOf(attacker)}の攻撃は守りを貫いた！`);
  }
  if (move.id === 'feint') delete defender.volatile.protect;
  // Magic Bounce / Magic Coat
  if (targetsFoe && move.category === 'Status' && move.flags.reflectable &&
      (defender.abilityId === 'magicbounce' || defender.volatile.magiccoat) &&
      attacker.abilityId !== 'moldbreaker') {
    logLine(battle, `${nameOf(defender)}の${defender.abilityId === 'magicbounce' ? abilityName(data, 'magicbounce') : 'マジックコート'}！`);
    return executeMoveById(battle, defender, attacker, moveId, { called: true });
  }
  if (move.id === 'magiccoat') { attacker.volatile.magiccoat = true; logLine(battle, `${nameOf(attacker)}はマジックコートを張った！`); return true; }
  // Prankster vs Dark
  if (attacker.abilityId === 'prankster' && move.category === 'Status' && targetsFoe &&
      has(battlerTypes(defender), 'Dark')) {
    logLine(battle, `${nameOf(defender)}には効かなかった！`);
    attacker.lastMoveFailed = true;
    return false;
  }
  // Accuracy
  if (targetsFoe && !accuracyCheck(battle, attacker, defender, move)) {
    logLine(battle, `${nameOf(defender)}には当たらなかった！`);
    attacker.lastMoveFailed = true;
    if (move.id === 'jumpkick' || move.id === 'highjumpkick' || move.id === 'axekick' || move.id === 'supercellslam') {
      dealDamage(battle, attacker, attacker, Math.floor(attacker.maxHp / 2), null, { indirect: true });
      logLine(battle, `${nameOf(attacker)}は跳び蹴りを外してダメージを受けた！`);
    }
    return false;
  }
  attacker.lastMoveFailed = false;
  // Ability blocks
  if (targetsFoe) {
    const blocked = abilityBlocksMove(battle, attacker, defender, move, moveTypeOf(battle, attacker, move));
    if (blocked) {
      logLine(battle, `${nameOf(defender)}の${blocked}！効かなかった！`);
      return false;
    }
  }
  let success = true;
  if (move.category === 'Status') {
    success = executeStatusMove(battle, attacker, defender, move);
  } else {
    const dealt = executeDamagingMove(battle, attacker, defender, move);
    success = dealt > 0;
    if (move.selfSwitch && success) logLine(battle, '（交代先がいない）');
    if (move.forceSwitch && success && !defender.fainted) logLine(battle, '（交代先がいない）');
    if (move.id === 'struggle') {
      dealDamage(battle, attacker, attacker, Math.floor(attacker.maxHp / 4), null, { indirect: true });
    }
    if (SELF_KO_MOVES.includes(move.id) && move.category !== 'Status') {
      attacker.hp = 0;
      checkFaint(battle, attacker, attacker);
    }
    if (RECHARGE_MOVES.includes(move.id) && success) attacker.volatile.recharge = true;
    if (attacker.charged && moveTypeOf(battle, attacker, move) === 'Electric') attacker.charged = false;
  }
  // Throat Spray / Room Service / Eject Button etc.
  if (success && SOUND_MOVES.includes(move.id) && attacker.item?.id === 'throatspray') {
    logLine(battle, `${nameOf(attacker)}の${itemName(data, attacker.item)}！`);
    consumeItem(battle, attacker);
    applyBoosts(battle, attacker, { spa: 1 }, attacker);
  }
  if (battle.field.trickRoom && defender.item?.id === 'roomservice') {
    consumeItem(battle, defender);
    applyBoosts(battle, defender, { spe: -1 }, defender);
  }
  attacker.volatile.acted = true;
  return success;
}

function residualDamage(battle, b, amount, label) {
  if (b.fainted || amount <= 0) return;
  if (b.abilityId === 'magicguard') return;
  logLine(battle, `${nameOf(b)}は${label}でダメージを受けた！`);
  dealDamage(battle, b, b, Math.max(1, Math.floor(amount)), null, { indirect: true });
}

function endOfTurn(battle) {
  const data = battle.data;
  const order = [...battle.battlers].sort((x, y) => effectiveStat(battle, y, 'spe') - effectiveStat(battle, x, 'spe'));
  for (const b of order) {
    if (b.fainted) continue;
    const foe = opponentOf(battle, b);
    // Wish
    if (b.wish) {
      b.wish.turns--;
      if (b.wish.turns <= 0) { heal(battle, b, b.wish.amount, 'ねがいごと'); b.wish = null; }
    }
    // Weather damage / healing
    const weather = weatherOf(battle, b);
    if (weather === 'sand' && !has(battlerTypes(b), 'Rock') && !has(battlerTypes(b), 'Ground') &&
        !has(battlerTypes(b), 'Steel') && b.abilityId !== 'sandrush' && b.abilityId !== 'sandforce' &&
        b.abilityId !== 'sandveil' && b.item?.id !== 'safetygoggles') {
      residualDamage(battle, b, b.maxHp / 16, 'すなあらし');
    }
    if (weather === 'rain' && b.abilityId === 'raindish') heal(battle, b, b.maxHp / 16, 'あめうけざら');
    if (weather === 'snow' && b.abilityId === 'icebody') heal(battle, b, b.maxHp / 16, 'アイスボディ');
    if (weather === 'sun' && b.abilityId === 'solarpower') residualDamage(battle, b, b.maxHp / 8, 'サンパワー');
    if (weather === 'sun' && b.abilityId === 'dryskin') residualDamage(battle, b, b.maxHp / 8, 'かんそうはだ');
    if (weather === 'rain' && b.abilityId === 'dryskin') heal(battle, b, b.maxHp / 8, 'かんそうはだ');
    // Terrain
    if (battle.field.terrain?.id === 'grassy' && isGrounded(b, battle.field)) {
      heal(battle, b, b.maxHp / 16, 'グラスフィールド');
    }
    // Status residual
    if (b.status === 'brn' && b.abilityId !== 'heatproof') residualDamage(battle, b, b.maxHp / 16, 'やけど');
    if (b.status === 'psn') {
      if (b.abilityId === 'poisonheal') heal(battle, b, b.maxHp / 8, 'ポイズンヒール');
      else residualDamage(battle, b, b.maxHp / 8, 'どく');
    }
    if (b.status === 'tox') {
      if (b.abilityId === 'poisonheal') heal(battle, b, b.maxHp / 8, 'ポイズンヒール');
      else {
        residualDamage(battle, b, b.maxHp * b.toxicCounter / 16, 'もうどく');
        b.toxicCounter++;
      }
    }
    if (b.status === 'slp' && foe.abilityId === 'baddreams') residualDamage(battle, b, b.maxHp / 8, 'ナイトメア');
    if (b.volatile.nightmare && b.status === 'slp') residualDamage(battle, b, b.maxHp / 4, 'あくむ');
    if (b.volatile.leechseed && !foe.fainted) {
      const amount = Math.max(1, Math.floor(b.maxHp / 8));
      logLine(battle, `${nameOf(b)}はやどりぎのタネでHPを吸われた！`);
      dealDamage(battle, foe, b, amount, null, { indirect: true });
      heal(battle, foe, amount);
    }
    if (b.volatile.curse) residualDamage(battle, b, b.maxHp / 4, 'のろい');
    if (b.volatile.saltcure) {
      const mult = has(battlerTypes(b), 'Water') || has(battlerTypes(b), 'Steel') ? 1/4 : 1/8;
      residualDamage(battle, b, b.maxHp * mult, 'しおづけ');
    }
    if (b.volatile.trapped) {
      residualDamage(battle, b, b.maxHp / 8, '締め付け');
      b.volatile.trapped.turns--;
      if (b.volatile.trapped.turns <= 0) { delete b.volatile.trapped; logLine(battle, `${nameOf(b)}は締め付けから解放された！`); }
    }
    if (b.volatile.octolock) applyBoosts(battle, b, { def: -1, spd: -1 }, foe);
    if (b.volatile.syrupbomb) {
      applyBoosts(battle, b, { spe: -1 }, foe);
      if (--b.volatile.syrupbomb <= 0) delete b.volatile.syrupbomb;
    }
    if (b.volatile.ingrain) heal(battle, b, b.maxHp / 16, 'ねをはる');
    if (b.volatile.aquaring) heal(battle, b, b.maxHp / 16, 'アクアリング');
    if (b.item?.id === 'leftovers') heal(battle, b, b.maxHp / 16, 'たべのこし');
    if (b.item?.id === 'blacksludge') {
      if (has(battlerTypes(b), 'Poison')) heal(battle, b, b.maxHp / 16, 'くろいヘドロ');
      else residualDamage(battle, b, b.maxHp / 8, 'くろいヘドロ');
    }
    if (b.abilityId === 'speedboost') {
      logLine(battle, `${nameOf(b)}の${abilityName(data, 'speedboost')}！`);
      applyBoosts(battle, b, { spe: 1 }, b);
    }
    if (b.abilityId === 'moody') {
      const stats = ['atk','def','spa','spd','spe','acc','eva'];
      const up = stats[Math.floor(battle.rng() * stats.length)];
      let down = stats[Math.floor(battle.rng() * stats.length)];
      if (down === up) down = stats[(stats.indexOf(up) + 1) % stats.length];
      logLine(battle, `${nameOf(b)}の${abilityName(data, 'moody')}！`);
      applyBoosts(battle, b, { [up]: 2, [down]: -1 }, b);
    }
    if (b.abilityId === 'harvest' && !b.item && b.lastItem?.id.endsWith('berry') &&
        (weather === 'sun' || battle.rng() < 0.5)) {
      b.item = b.lastItem;
      logLine(battle, `${nameOf(b)}は${itemName(data, b.item)}を収穫した！`);
    }
    if (b.abilityId === 'pickup' && !b.item && foe.lastItem) {
      b.item = foe.lastItem;
      logLine(battle, `${nameOf(b)}は${itemName(data, b.item)}を拾った！`);
    }
    if (b.volatile.yawn) {
      b.volatile.yawn--;
      if (b.volatile.yawn <= 0) { delete b.volatile.yawn; applyStatus(battle, b, 'slp', foe); }
    }
    if (b.perish) {
      b.perish--;
      logLine(battle, `${nameOf(b)}のほろびのカウントは${b.perish}！`);
      if (b.perish <= 0) { b.hp = 0; checkFaint(battle, b, foe); }
    }
    // Volatile timers
    for (const key of ['taunt','healblock','embargo','magnetrise','telekinesis']) {
      if (b.volatile[key]) { b.volatile[key]--; if (b.volatile[key] <= 0) delete b.volatile[key]; }
    }
    if (b.volatile.encore) { b.volatile.encore.turns--; if (b.volatile.encore.turns <= 0) delete b.volatile.encore; }
    if (b.volatile.disabled) { b.volatile.disabled.turns--; if (b.volatile.disabled.turns <= 0) delete b.volatile.disabled; }
    delete b.volatile.protect;
    delete b.volatile.kingsshield; delete b.volatile.spikyshield; delete b.volatile.banefulbunker;
    delete b.volatile.obstruct; delete b.volatile.silktrap; delete b.volatile.burningbulwark;
    delete b.volatile.endure; delete b.volatile.magiccoat; delete b.volatile.destinybond;
    delete b.volatile.roost; delete b.volatile.acted; delete b.volatile.tookDamage;
    delete b.volatile.statDropped; delete b.volatile.movedSecond; delete b.volatile.lockon;
    delete b.volatile.laserfocus; delete b.volatile.protectBroken;
    b.turnsActive++;
    if (b.abilityId === 'slowstart') b.slowStartTurns++;
    if (b.pokemon.dex === 877) b.volatile.hangry = !b.volatile.hangry;
    pinchBerryCheck(battle, b);
    cureWithBerry(battle, b);
    if (b.abilityId === 'shedskin' && b.status && battle.rng() < 1/3) cureStatus(battle, b);
    if (b.abilityId === 'hydration' && weather === 'rain' && b.status) cureStatus(battle, b);
    if (b.abilityId === 'healer' && b.status && battle.rng() < 0.3) cureStatus(battle, b);
  }
  // Field timers
  const tick = (obj, label) => {
    if (!obj) return null;
    obj.turns--;
    if (obj.turns <= 0) { logLine(battle, `${label}が終わった！`); return null; }
    return obj;
  };
  battle.field.weather = tick(battle.field.weather, '天候');
  battle.field.terrain = tick(battle.field.terrain, 'フィールド');
  if (battle.field.trickRoom && --battle.field.trickRoom <= 0) logLine(battle, 'トリックルームが終わった！');
  if (battle.field.gravity && --battle.field.gravity <= 0) logLine(battle, '重力が元に戻った！');
  if (battle.field.magicRoom && --battle.field.magicRoom <= 0) logLine(battle, 'マジックルームが終わった！');
  if (battle.field.wonderRoom && --battle.field.wonderRoom <= 0) logLine(battle, 'ワンダールームが終わった！');
  for (const side of battle.field.sides) {
    for (const key of ['tailwind','reflect','lightScreen','auroraVeil','safeguard','mist','luckyChant']) {
      if (side[key] && --side[key] <= 0) logLine(battle, '場の効果が消えた！');
    }
  }
  for (const b of battle.battlers) updateCastform(battle, b);
}

function stepBattle(battle, moveAId, moveBId) {
  if (battle.finished) return [];
  const start = battle.log.length;
  battle.turn++;
  logLine(battle, `―― ${battle.turn}ターン目 ――`);
  const [a, b] = battle.battlers;
  // Mega Evolution happens before moves.
  for (const battler of battle.battlers) {
    if (battler.config.megaFirstTurn && battler.megaForm && !battler.megaEvolved) {
      megaEvolve(battle, battler);
    }
  }
  const chosen = [moveAId, moveBId].map((id, i) => {
    const battler = battle.battlers[i];
    if (battler.volatile.charging) return battler.volatile.charging;
    if (battler.volatile.encore) return battler.volatile.encore.move;
    if (battler.choiceLock) return battler.choiceLock;
    return id || battlerMoves(battler).find(Boolean) || 'struggle';
  });
  a.volatile.selectedMove = chosen[0];
  b.volatile.selectedMove = chosen[1];
  const actions = speedOrder(battle, [
    { battler: a, move: battle.data.moves[chosen[0]] || { priority: 0 } },
    { battler: b, move: battle.data.moves[chosen[1]] || { priority: 0 } },
  ]);
  actions.forEach((action, idx) => {
    if (idx === 1) action.battler.volatile.movedSecond = true;
  });
  for (const action of actions) {
    if (battle.finished) break;
    const attacker = action.battler;
    const defender = opponentOf(battle, attacker);
    if (attacker.fainted) continue;
    const moveId = chosen[attacker.side];
    executeMoveById(battle, attacker, defender, moveId);
    if (defender.fainted && defender.volatile.destinybond && !attacker.fainted) {
      logLine(battle, `${nameOf(defender)}は${nameOf(attacker)}を道連れにした！`);
      attacker.hp = 0;
      checkFaint(battle, attacker, defender);
    }
  }
  if (!battle.finished) endOfTurn(battle);
  if (battle.turn >= 100 && !battle.finished) {
    battle.finished = true;
    battle.winner = a.hp / a.maxHp === b.hp / b.maxHp ? null : (a.hp / a.maxHp > b.hp / b.maxHp ? 0 : 1);
    logLine(battle, '100ターン経過したため判定で終了した！');
  }
  if (battle.finished) {
    logLine(battle, battle.winner === null ? '引き分け！' : `${nameOf(battle.battlers[battle.winner])}の勝ち！`);
  }
  return battle.log.slice(start);
}

function chooseAiMove(battle, side) {
  const data = battle.data;
  const attacker = battle.battlers[side];
  const defender = opponentOf(battle, attacker);
  if (attacker.volatile.charging) return attacker.volatile.charging;
  if (attacker.volatile.encore) return attacker.volatile.encore.move;
  if (attacker.choiceLock) return attacker.choiceLock;
  const options = battlerMoves(attacker).filter(id => id && data.moves[id] && (attacker.pp[id] ?? 1) > 0);
  if (!options.length) return 'struggle';
  let best = options[0], bestScore = -Infinity;
  for (const id of options) {
    const move = data.moves[id];
    let score = battle.rng() * 4;
    if (move.category !== 'Status') {
      const range = damageRange(battle, attacker, defender, move);
      if (range) {
        const acc = move.accuracy === null ? 1 : move.accuracy / 100;
        score += ((range.min + range.max) / 2) / defender.maxHp * 100 * acc;
        if (range.min >= defender.hp) score += 60;
        else if (range.max >= defender.hp) score += 25 * range.koChance;
        if (range.effectiveness === 0) score -= 80;
      }
      if (move.priority > 0 && defender.hp < defender.maxHp * 0.35) score += 12;
      if (move.recoil) score -= 6;
    } else {
      if (move.heal) score += attacker.hp < attacker.maxHp * 0.55 ? 42 : -25;
      else if (move.boosts) {
        const targetSelf = ['self','allySide','allyTeam'].includes(move.target);
        const positive = Object.values(move.boosts).some(v => v > 0);
        score += targetSelf && positive ? (battle.turn < 3 ? 30 : 12) : 22;
      } else if (move.status) score += defender.status ? -30 : 34;
      else if (PROTECT_MOVES.includes(id)) score += defender.volatile.yawn || defender.perish ? 30 : 2;
      else if (move.sideCondition || move.weather || move.terrain || move.pseudoWeather) score += 18;
      else score += 8;
      if (attacker.volatile.taunt) score -= 100;
      if (attacker.item?.id === 'assaultvest') score -= 100;
    }
    if (score > bestScore) { bestScore = score; best = id; }
  }
  return best;
}

/* Battle prepared for damage preview: switch-in abilities and planned
 * Mega Evolution already applied, without consuming the real battle. */
function previewBattle(data, configA, configB, fieldOpts = {}) {
  const battle = createBattle(data, configA, configB, fieldOpts, () => 0.5);
  for (const b of battle.battlers) {
    if (b.config.megaFirstTurn && b.megaForm) megaEvolve(battle, b);
  }
  applySwitchIns(battle);
  battle.log = [];
  return battle;
}
function startBattle(data, configA, configB, fieldOpts = {}, rng = Math.random) {
  const battle = createBattle(data, configA, configB, fieldOpts, rng);
  logLine(battle, `${nameOf(battle.battlers[0])} 対 ${nameOf(battle.battlers[1])}！`);
  applySwitchIns(battle);
  return battle;
}

const api = {
  TYPES, TYPE_JA, TYPE_COLORS, TYPE_CHART, STATS, STAT_JA, STATUS_JA,
  generationOf, typeEffectiveness, realStats, stageMult,
  createBattle, startBattle, previewBattle, stepBattle, chooseAiMove,
  calculateDamage, damageRange, effectiveStat, battlerTypes, battlerMoves,
  moveTypeOf, movePriority, findPokemon, findNature, findItem, megaFormFor,
  PROTECT_MOVES,
};
global.ChampionsEngine = api;
if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
