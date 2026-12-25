import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

globalThis.window = globalThis;
const require = createRequire(import.meta.url);
require('../assets/data.js');
const E = require('../assets/engine.js');
const DATA = globalThis.CHAMPIONS_DATA;
const byId = new Map(DATA.pokemon.map(p => [p.id, p]));

function cfg(pokemonId, overrides = {}) {
  const p = byId.get(pokemonId);
  return {
    pokemonId, natureId: 'serious', abilityId: p.abilities[0].id, itemId: null,
    sp: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    moves: p.learnset.slice(0, 4), megaFirstTurn: true, ...overrides,
  };
}
function seeded(seed) {
  let t = seed >>> 0;
  return () => {
    t += 0x6D2B79F5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

test('data integrity', () => {
  assert.equal(DATA.pokemon.length, 378);
  assert.equal(Object.keys(DATA.moves).length, 520);
  assert.equal(Object.keys(DATA.abilities).length, 228);
  assert.equal(DATA.items.length, 178);
  for (const p of DATA.pokemon) {
    assert.ok(p.nameJa && !/[A-Za-z]/.test(p.nameJa.replace(/[XYZ]$/, '')), p.id);
    assert.ok(p.types.length >= 1 && p.types.length <= 2, p.id);
    assert.ok(p.abilities.length >= 1, p.id);
    assert.ok(p.learnset.length >= 1, p.id);
    for (const id of p.learnset) assert.ok(DATA.moves[id], `${p.id} -> ${id}`);
  }
  for (const m of Object.values(DATA.moves)) assert.ok(m.nameJa, m.id);
  for (const i of DATA.items) assert.ok(i.nameJa && !/[A-Za-z]/.test(i.nameJa.replace(/[XYZ]$/, '')), i.id);
  // Spot checks
  assert.equal(byId.get('venusaur').nameJa, 'フシギバナ');
  assert.deepEqual(byId.get('charizard-mega-x').types, ['Fire', 'Dragon']);
  assert.equal(byId.get('regieleki').baseStats.spe, 200);
  assert.equal(byId.get('meowstic-male-mega').baseStats.spa, 143);
  assert.equal(byId.get('tatsugiri-droopy-mega').abilities[0].nameJa, 'とくじょう');
  assert.equal(DATA.moves.protect.pp, 8);
  assert.equal(DATA.moves.rockslide.accuracy, 95);
  assert.equal(DATA.moves.screech.accuracy, 100);
});

test('champions stat formula', () => {
  const garchomp = byId.get('garchomp');
  const jolly = E.findNature(DATA, 'jolly');
  const stats = E.realStats(garchomp, jolly, { hp: 2, atk: 32, spe: 32 });
  assert.equal(stats.spe, 169); // known benchmark: Jolly 32 Spe Garchomp
  assert.equal(stats.hp, 185);
  assert.equal(stats.atk, 182);
  const neutral = E.realStats(garchomp, E.findNature(DATA, 'serious'), {});
  assert.deepEqual(neutral, { hp: 183, atk: 150, def: 115, spa: 100, spd: 105, spe: 122 });
});

test('damage: STAB, effectiveness, intimidate in preview', () => {
  const a = cfg('garchomp', { natureId: 'jolly', abilityId: 'roughskin', itemId: 'lifeorb',
    sp: { hp: 2, atk: 32, spe: 32 }, moves: ['earthquake'] });
  const b = cfg('incineroar', { natureId: 'adamant', abilityId: 'intimidate', itemId: 'sitrusberry',
    sp: { hp: 32, atk: 32, def: 2 }, moves: ['flareblitz'] });
  const preview = E.previewBattle(DATA, a, b, {});
  assert.equal(preview.battlers[0].stages.atk, -1);
  const range = E.damageRange(preview, preview.battlers[0], preview.battlers[1], DATA.moves.earthquake);
  assert.equal(range.effectiveness, 2);
  assert.ok(range.min > 140 && range.max < 210, JSON.stringify(range));
});

test('mega evolution on first turn', () => {
  const a = cfg('charizard', { itemId: 'charizarditex', moves: ['flareblitz', 'dragonclaw', 'protect', 'roost'] });
  const b = cfg('venusaur', { moves: ['gigadrain', 'sludgebomb', 'protect', 'sleeppowder'] });
  const battle = E.startBattle(DATA, a, b, {}, seeded(7));
  E.stepBattle(battle, 'flareblitz', 'protect');
  assert.equal(battle.battlers[0].pokemon.id, 'charizard-mega-x');
  assert.equal(battle.battlers[0].abilityId, 'toughclaws');
  assert.ok(battle.log.some(l => l.includes('メガシンカ')));
});

test('protect blocks, status and residual damage work', () => {
  const a = cfg('gengar', { moves: ['willowisp', 'shadowball', 'protect', 'hex'] });
  const b = cfg('snorlax', { moves: ['bodyslam', 'rest', 'protect', 'curse'] });
  const battle = E.startBattle(DATA, a, b, {}, seeded(3));
  E.stepBattle(battle, 'willowisp', 'protect');
  assert.equal(battle.battlers[1].status, null);
  // Force the burn to land by removing protect from the sequence.
  let guard = 0;
  while (!battle.battlers[1].status && guard++ < 10 && !battle.finished) {
    E.stepBattle(battle, 'willowisp', 'curse');
  }
  assert.equal(battle.battlers[1].status, 'brn');
});

test('levitate immunity and choice lock', () => {
  const a = cfg('garchomp', { itemId: 'choiceband', moves: ['earthquake', 'dragonclaw', 'protect', 'stoneedge'] });
  const b = cfg('rotom-wash', { abilityId: 'levitate', moves: ['hydropump', 'voltswitch', 'protect', 'willowisp'] });
  const battle = E.startBattle(DATA, a, b, {}, seeded(11));
  const hpBefore = battle.battlers[1].hp;
  E.stepBattle(battle, 'earthquake', 'protect');
  assert.equal(battle.battlers[1].hp, hpBefore);
  assert.equal(battle.battlers[0].choiceLock, 'earthquake');
});

test('AI battles finish without crashing (fuzz)', () => {
  const rng = seeded(20261225);
  for (let i = 0; i < 60; i++) {
    const pick = () => DATA.pokemon[Math.floor(rng() * DATA.pokemon.length)];
    const pa = pick(), pb = pick();
    const mk = (p) => ({
      pokemonId: p.id,
      natureId: DATA.natures[Math.floor(rng() * DATA.natures.length)].id,
      abilityId: p.abilities[Math.floor(rng() * p.abilities.length)].id,
      itemId: rng() < 0.7 ? DATA.items[Math.floor(rng() * DATA.items.length)].id : null,
      sp: { hp: 32, atk: 17, def: 0, spa: 17, spd: 0, spe: 0 },
      moves: [...p.learnset].sort(() => rng() - 0.5).slice(0, 4),
      megaFirstTurn: true,
    });
    const battle = E.startBattle(DATA, mk(pa), mk(pb), {}, seeded(i + 1));
    let turns = 0;
    while (!battle.finished && turns++ < 100) {
      E.stepBattle(battle, E.chooseAiMove(battle, 0), E.chooseAiMove(battle, 1));
    }
    assert.ok(battle.finished, `${pa.id} vs ${pb.id} did not finish`);
    for (const b of battle.battlers) {
      assert.ok(Number.isFinite(b.hp) && b.hp >= 0 && b.hp <= b.maxHp, `${pa.id} vs ${pb.id}`);
    }
  }
});
