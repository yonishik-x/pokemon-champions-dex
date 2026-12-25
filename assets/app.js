/* UI for the Pokémon Champions dex + battle simulator. */
(function () {
'use strict';
const DATA = window.CHAMPIONS_DATA;
const E = window.ChampionsEngine;
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
const byId = new Map(DATA.pokemon.map(p => [p.id, p]));
const totalOf = (p) => E.STATS.reduce((s, k) => s + p.baseStats[k], 0);

function normalize(s) {
  return String(s ?? '').toLowerCase()
    .replace(/[\u3041-\u3096]/g, c => String.fromCharCode(c.charCodeAt(0) + 0x60))
    .replace(/[\s・\-_'.]/g, '');
}
function typeBadge(type) {
  return `<span class="type-badge" style="background:${E.TYPE_COLORS[type]}">${E.TYPE_JA[type]}</span>`;
}
function avatarHtml(p, sizeClass = '') {
  const [t1, t2] = p.types;
  const bg = t2 ? `linear-gradient(135deg, ${E.TYPE_COLORS[t1]} 50%, ${E.TYPE_COLORS[t2]} 50%)` : E.TYPE_COLORS[t1];
  return `<div class="avatar ${sizeClass}" style="background:${bg}" aria-hidden="true">${esc(p.nameJa.replace(/^メガ/, '').slice(0, 1))}</div>`;
}
function statColor(v) {
  return v >= 140 ? '#51cf66' : v >= 110 ? '#94d82d' : v >= 90 ? '#ffd43b' : v >= 70 ? '#ffa94d' : '#ff8787';
}
function statBars(p) {
  return `<div class="stat-bars">${E.STATS.map(s => `
    <div class="stat-bar-row"><span>${E.STAT_JA[s]}</span><span class="val">${p.baseStats[s]}</span>
    <span class="bar"><i style="width:${Math.min(100, p.baseStats[s] / 200 * 100)}%;background:${statColor(p.baseStats[s])}"></i></span></div>`).join('')}</div>`;
}

/* ---------------- header / tabs ---------------- */
$('#metaLine').textContent =
  `レギュレーション${DATA.meta.regulation} / ポケモン${DATA.meta.counts.pokemon}件（姿・メガシンカ含む）・技${DATA.meta.counts.moves}件・特性${DATA.meta.counts.abilities}件・持ち物${DATA.meta.counts.items}件`;
$('#dataNote').textContent =
  `データ確認日: ${DATA.meta.checkedOn}（生成 ${DATA.meta.generatedAt}）。姿違いとメガシンカを別々に数えています（メガニャオニクス♂♀・メガシャリタツ3種を含む）。`;

function showTab(name) {
  $$('.tabs [data-tab]').forEach(btn => btn.setAttribute('aria-selected', String(btn.dataset.tab === name)));
  for (const panel of ['dex', 'battle', 'catalog']) {
    $(`#tab-${panel}`).hidden = panel !== name;
  }
  history.replaceState(null, '', `#${name}`);
  window.scrollTo({ top: 0 });
}
$$('.tabs [data-tab]').forEach(btn => btn.addEventListener('click', () => showTab(btn.dataset.tab)));

/* ---------------- dex filters ---------------- */
const favorites = new Set(JSON.parse(localStorage.getItem('champions-dex-favorites') || '[]'));
let compareIds = [];
let viewMode = 'grid';

function fillTypeSelect(sel, placeholder) {
  sel.innerHTML = `<option value="">${placeholder}</option>` +
    E.TYPES.map(t => `<option value="${t}">${E.TYPE_JA[t]}</option>`).join('');
}
fillTypeSelect($('#fType1'), '指定なし');
fillTypeSelect($('#fType2'), '指定なし');
fillTypeSelect($('#fMoveType'), '指定なし');
fillTypeSelect($('#fWeak'), '指定なし');
fillTypeSelect($('#fResist'), '指定なし');
fillTypeSelect($('#cMoveType'), 'タイプすべて');
$('#fGen').innerHTML = '<option value="">すべて</option>' +
  [1,2,3,4,5,6,7,8,9].map(g => `<option value="${g}">第${g}世代</option>`).join('');
$('#abilityList').innerHTML = Object.values(DATA.abilities)
  .sort((a, b) => a.nameJa.localeCompare(b.nameJa, 'ja'))
  .map(a => `<option value="${esc(a.nameJa)}">`).join('');
$('#moveList').innerHTML = Object.values(DATA.moves)
  .sort((a, b) => a.nameJa.localeCompare(b.nameJa, 'ja'))
  .map(m => `<option value="${esc(m.nameJa)}">`).join('');
$('#statFilterRows').innerHTML = E.STATS.map(s => `
  <div class="stat-filter-row"><span>${E.STAT_JA[s]}</span>
    <input type="range" id="fStat-${s}" min="0" max="200" step="5" value="0">
    <output id="fStatOut-${s}">0</output></div>`).join('');
$('#fSort').innerHTML = [
  ['dex', '図鑑No.'], ['name', '名前'], ['total', '種族値合計'],
  ...E.STATS.map(s => [s, E.STAT_JA[s]]),
  ['speedMax', '最速実数値'], ['bulk', '耐久指数（HP×防御+特防）'],
].map(([v, label]) => `<option value="${v}">${label}</option>`).join('');

function findAbilityByName(name) {
  const n = normalize(name);
  return Object.values(DATA.abilities).find(a => normalize(a.nameJa) === n || normalize(a.nameEn) === n);
}
function findMoveByName(name) {
  const n = normalize(name);
  return Object.values(DATA.moves).find(m => normalize(m.nameJa) === n || normalize(m.nameEn) === n);
}
function matchupMult(p, attackType) {
  return E.typeEffectiveness(attackType, p.types);
}
function filteredPokemon() {
  const q = normalize($('#fSearch').value);
  const type1 = $('#fType1').value, type2 = $('#fType2').value;
  const typeMode = $('#fTypeMode').value;
  const ability = findAbilityByName($('#fAbility').value.trim());
  const move = findMoveByName($('#fMove').value.trim());
  const moveType = $('#fMoveType').value;
  const form = $('#fForm').value;
  const gen = $('#fGen').value;
  const weak = $('#fWeak').value, resist = $('#fResist').value;
  const totalMin = Number($('#fTotalMin').value) || 0;
  const totalMax = Number($('#fTotalMax').value) || 800;
  const statMins = Object.fromEntries(E.STATS.map(s => [s, Number($(`#fStat-${s}`).value) || 0]));
  const favOnly = $('#fFavOnly').checked;
  const hiddenOnly = $('#fHiddenAbility').checked;

  let list = DATA.pokemon.filter(p => {
    if (q) {
      const hay = normalize(`${p.nameJa}${p.nameEn}${p.dex}${p.id}`);
      if (!hay.includes(q) && String(p.dex) !== q) return false;
    }
    const wanted = [type1, type2].filter(Boolean);
    if (typeMode === 'single' && p.types.length !== 1) return false;
    if (typeMode === 'dual' && p.types.length !== 2) return false;
    if (wanted.length) {
      if (typeMode === 'any' && !wanted.some(t => p.types.includes(t))) return false;
      if (typeMode === 'all' && !wanted.every(t => p.types.includes(t))) return false;
      if (typeMode === 'exact' && !(p.types.length === wanted.length && wanted.every(t => p.types.includes(t)))) return false;
    }
    if ($('#fAbility').value.trim() && (!ability || !p.abilities.some(a => a.id === ability.id))) return false;
    if ($('#fMove').value.trim() && (!move || !p.learnset.includes(move.id))) return false;
    if (moveType && !p.learnset.some(id => DATA.moves[id]?.type === moveType)) return false;
    if (form === 'mega' && !p.mega) return false;
    if (form === 'base' && p.mega) return false;
    if (gen && E.generationOf(p.dex) !== Number(gen)) return false;
    if (weak && matchupMult(p, weak) <= 1) return false;
    if (resist && matchupMult(p, resist) >= 1) return false;
    const total = totalOf(p);
    if (total < totalMin || total > totalMax) return false;
    for (const s of E.STATS) if (p.baseStats[s] < statMins[s]) return false;
    if (favOnly && !favorites.has(p.id)) return false;
    if (hiddenOnly && !p.abilities.some(a => a.hidden)) return false;
    return true;
  });

  const sortKey = $('#fSort').value;
  const dir = $('#fSortDir').value === 'desc' ? -1 : 1;
  const valueOf = (p) => {
    if (sortKey === 'dex') return p.dex;
    if (sortKey === 'name') return p.nameJa;
    if (sortKey === 'total') return totalOf(p);
    if (sortKey === 'speedMax') return Math.floor((p.baseStats.spe + 52) * 1.1);
    if (sortKey === 'bulk') return p.baseStats.hp * (p.baseStats.def + p.baseStats.spd);
    return p.baseStats[sortKey];
  };
  list.sort((x, y) => {
    const vx = valueOf(x), vy = valueOf(y);
    const cmp = typeof vx === 'string' ? vx.localeCompare(vy, 'ja') : vx - vy;
    return cmp * dir || x.dex - y.dex || x.nameJa.localeCompare(y.nameJa, 'ja');
  });
  return list;
}

function cardHtml(p) {
  const fav = favorites.has(p.id);
  const inCompare = compareIds.includes(p.id);
  return `<article class="poke-card card" data-id="${p.id}">
    <div class="poke-head">
      ${avatarHtml(p)}
      <div>
        <div class="poke-name">${esc(p.nameJa)}</div>
        <div class="poke-sub">No.${p.dex} / ${esc(p.nameEn)} / 第${E.generationOf(p.dex)}世代</div>
        <div class="type-badges">${p.types.map(typeBadge).join('')}${p.mega ? '<span class="type-badge mega-badge">メガシンカ</span>' : ''}</div>
      </div>
      <button class="fav-btn" data-action="fav" aria-pressed="${fav}" title="お気に入り">${fav ? '★' : '☆'}</button>
    </div>
    <div class="ability-line">特性: ${p.abilities.map(a => `<b>${esc(a.nameJa)}</b>${a.hidden ? '（隠れ）' : ''}`).join(' / ')}</div>
    ${statBars(p)}
    <div class="total-line"><span>種族値合計</span><b>${totalOf(p)}</b></div>
    <div class="card-actions">
      <button class="btn small" data-action="detail">詳細</button>
      <button class="btn small" data-action="compare" aria-pressed="${inCompare}">比較</button>
      <button class="btn small" data-action="setA">対戦A</button>
      <button class="btn small" data-action="setB">対戦B</button>
    </div>
  </article>`;
}

function renderDex() {
  const list = filteredPokemon();
  $('#resultCount').textContent = list.length;
  $('#results').className = `results ${viewMode}`;
  $('#results').innerHTML = list.map(cardHtml).join('');
  $('#noResults').hidden = list.length > 0;
  renderCompare();
}
function renderCompare() {
  const bar = $('#compareBar');
  const pokes = compareIds.map(id => byId.get(id)).filter(Boolean);
  if (pokes.length < 2) {
    bar.hidden = pokes.length === 0;
    if (pokes.length === 1) {
      bar.innerHTML = `<h2>比較</h2><p class="hint">${esc(pokes[0].nameJa)} を選択中。もう1匹選ぶと比較表が出ます。
        <button class="btn small ghost" id="compareClear">クリア</button></p>`;
      $('#compareClear').addEventListener('click', () => { compareIds = []; renderDex(); });
    }
    return;
  }
  bar.hidden = false;
  const rows = [
    ['タイプ', p => p.types.map(t => E.TYPE_JA[t]).join('・')],
    ['特性', p => p.abilities.map(a => a.nameJa + (a.hidden ? '（隠れ）' : '')).join(' / ')],
    ...E.STATS.map(s => [E.STAT_JA[s], p => p.baseStats[s], s]),
    ['合計', p => totalOf(p), 'total'],
    ['最速', p => Math.floor((p.baseStats.spe + 52) * 1.1), 'spe'],
    ['弱点', p => E.TYPES.filter(t => matchupMult(p, t) > 1).map(t => E.TYPE_JA[t]).join('・') || 'なし'],
    ['半減・無効', p => E.TYPES.filter(t => matchupMult(p, t) < 1).map(t => E.TYPE_JA[t]).join('・') || 'なし'],
  ];
  bar.innerHTML = `<h2>比較 <button class="btn small ghost" id="compareClear">クリア</button></h2>
    <div class="table-wrap"><table class="data-table">
      <tr><th></th>${pokes.map(p => `<th>${esc(p.nameJa)}</th>`).join('')}</tr>
      ${rows.map(([label, fn, key]) => {
        const values = pokes.map(fn);
        const numeric = values.every(v => typeof v === 'number');
        const best = numeric ? Math.max(...values) : null;
        return `<tr><th>${label}</th>${values.map(v =>
          `<td class="${numeric ? 'num' : ''} ${numeric && v === best ? 'best' : ''}">${esc(v)}</td>`).join('')}</tr>`;
      }).join('')}
    </table></div>`;
  $('#compareClear').addEventListener('click', () => { compareIds = []; renderDex(); });
}

$('#results').addEventListener('click', (ev) => {
  const btn = ev.target.closest('[data-action]');
  if (!btn) return;
  const card = ev.target.closest('[data-id]');
  const p = byId.get(card.dataset.id);
  const action = btn.dataset.action;
  if (action === 'fav') {
    favorites.has(p.id) ? favorites.delete(p.id) : favorites.add(p.id);
    localStorage.setItem('champions-dex-favorites', JSON.stringify([...favorites]));
    renderDex();
  } else if (action === 'detail') openDetail(p);
  else if (action === 'compare') {
    compareIds = compareIds.includes(p.id)
      ? compareIds.filter(id => id !== p.id)
      : [...compareIds.slice(-3), p.id];
    renderDex();
  } else if (action === 'setA' || action === 'setB') {
    setBattlePokemon(action === 'setA' ? 0 : 1, p.id);
    showTab('battle');
  }
});
$('#viewGrid').addEventListener('click', () => { viewMode = 'grid'; $('#viewGrid').setAttribute('aria-pressed', 'true'); $('#viewList').setAttribute('aria-pressed', 'false'); renderDex(); });
$('#viewList').addEventListener('click', () => { viewMode = 'list'; $('#viewList').setAttribute('aria-pressed', 'true'); $('#viewGrid').setAttribute('aria-pressed', 'false'); renderDex(); });
for (const id of ['fSearch','fType1','fType2','fTypeMode','fAbility','fMove','fMoveType','fForm','fGen','fWeak','fResist','fTotalMin','fTotalMax','fSort','fSortDir','fFavOnly','fHiddenAbility']) {
  $(`#${id}`).addEventListener('input', renderDex);
  $(`#${id}`).addEventListener('change', renderDex);
}
for (const s of E.STATS) {
  $(`#fStat-${s}`).addEventListener('input', (ev) => {
    $(`#fStatOut-${s}`).textContent = ev.target.value;
    renderDex();
  });
}
$('#resetFilters').addEventListener('click', () => {
  for (const id of ['fSearch','fAbility','fMove']) $(`#${id}`).value = '';
  for (const id of ['fType1','fType2','fMoveType','fWeak','fResist','fGen']) $(`#${id}`).value = '';
  $('#fTypeMode').value = 'any'; $('#fForm').value = 'all';
  $('#fTotalMin').value = 0; $('#fTotalMax').value = 800;
  $('#fSort').value = 'dex'; $('#fSortDir').value = 'asc';
  $('#fFavOnly').checked = false; $('#fHiddenAbility').checked = false;
  for (const s of E.STATS) { $(`#fStat-${s}`).value = 0; $(`#fStatOut-${s}`).textContent = '0'; }
  renderDex();
});

/* ---------------- detail modal ---------------- */
function openDetail(p) {
  const modal = $('#detailModal');
  const groups = [[4, '×4'], [2, '×2'], [0.5, '×1/2'], [0.25, '×1/4'], [0, '無効']];
  const matchupHtml = groups.map(([mult, label]) => {
    const types = E.TYPES.filter(t => matchupMult(p, t) === mult);
    return types.length ? `<div class="matchup"><span class="mult">${label}</span>${types.map(typeBadge).join('')}</div>` : '';
  }).join('');
  const related = DATA.pokemon.filter(x => x.dex === p.dex && x.id !== p.id);
  const realRow = (s) => {
    const base = p.baseStats[s];
    if (s === 'hp') return `<tr><td>${E.STAT_JA[s]}</td><td class="num">${base}</td><td class="num">${base + 75}</td><td class="num">${base + 107}</td><td class="num">—</td></tr>`;
    return `<tr><td>${E.STAT_JA[s]}</td><td class="num">${base}</td><td class="num">${base + 20}</td>
      <td class="num">${base + 52}</td><td class="num">${Math.floor((base + 52) * 1.1)}</td></tr>`;
  };
  $('#detailBody').innerHTML = `
    <div class="poke-head">${avatarHtml(p)}
      <div>
        <h2 id="detailTitle" style="margin:0">${esc(p.nameJa)}</h2>
        <div class="poke-sub">No.${p.dex} / ${esc(p.nameEn)} / 第${E.generationOf(p.dex)}世代
          ${p.height ? ` / ${p.height}m` : ''}${p.weight ? ` / ${p.weight}kg` : ''}</div>
        <div class="type-badges">${p.types.map(typeBadge).join('')}${p.mega ? '<span class="type-badge mega-badge">メガシンカ</span>' : ''}</div>
      </div>
    </div>
    <div class="card-actions" style="margin:12px 0">
      <button class="btn small" data-detail="setA">対戦Aに設定</button>
      <button class="btn small" data-detail="setB">対戦Bに設定</button>
      <button class="btn small" data-detail="compare">比較に追加</button>
    </div>
    <div class="detail-grid">
      <div>
        <h3>種族値とLv.50実数値</h3>
        <div class="table-wrap"><table class="data-table">
          <tr><th>能力</th><th class="num">種族値</th><th class="num">無振り</th><th class="num">32振り</th><th class="num">32振り+性格</th></tr>
          ${E.STATS.map(realRow).join('')}
          <tr><th>合計</th><th class="num">${totalOf(p)}</th><th colspan="3"></th></tr>
        </table></div>
        <h3>特性</h3>
        <ul>${p.abilities.map(a => `<li><b>${esc(a.nameJa)}</b>${a.hidden ? '（隠れ特性）' : ''} <span class="hint">${esc(a.nameEn)}</span></li>`).join('')}</ul>
        ${related.length ? `<h3>同じ図鑑No.の姿</h3><p>${related.map(x =>
          `<button class="linklike" data-related="${x.id}">${esc(x.nameJa)}</button>`).join(' / ')}</p>` : ''}
      </div>
      <div>
        <h3>タイプ相性（受ける側）</h3>
        ${matchupHtml || '<p class="hint">弱点・半減なし</p>'}
        <h3>覚える技（${p.learnset.length}件）</h3>
        <input id="detailMoveSearch" type="search" placeholder="技名で絞り込み" style="width:100%;background:var(--bg2);border:1px solid var(--line);border-radius:10px;padding:9px 11px;margin-bottom:8px">
        <div class="table-wrap" style="max-height:46vh"><table class="data-table" id="detailMoveTable"></table></div>
      </div>
    </div>`;
  const renderMoves = () => {
    const q = normalize($('#detailMoveSearch').value);
    const moves = p.learnset.map(id => DATA.moves[id]).filter(Boolean)
      .filter(m => !q || normalize(m.nameJa).includes(q) || normalize(m.nameEn).includes(q))
      .sort((x, y) => (y.power || 0) - (x.power || 0) || x.nameJa.localeCompare(y.nameJa, 'ja'));
    $('#detailMoveTable').innerHTML = `<tr><th>技</th><th>タイプ</th><th>分類</th><th class="num">威力</th><th class="num">命中</th><th class="num">PP</th><th class="num">優先度</th></tr>` +
      moves.map(m => `<tr><td><b>${esc(m.nameJa)}</b></td><td>${typeBadge(m.type)}</td>
        <td>${{ Physical: '物理', Special: '特殊', Status: '変化' }[m.category]}</td>
        <td class="num">${m.power || '—'}</td><td class="num">${m.accuracy ?? '必中'}</td>
        <td class="num">${m.pp}</td><td class="num">${m.priority > 0 ? '+' + m.priority : m.priority}</td></tr>`).join('');
  };
  renderMoves();
  $('#detailMoveSearch').addEventListener('input', renderMoves);
  $$('#detailBody [data-detail]').forEach(btn => btn.addEventListener('click', () => {
    if (btn.dataset.detail === 'compare') {
      if (!compareIds.includes(p.id)) compareIds = [...compareIds.slice(-3), p.id];
      renderDex();
    } else {
      setBattlePokemon(btn.dataset.detail === 'setA' ? 0 : 1, p.id);
      showTab('battle');
    }
    modal.hidden = true;
  }));
  $$('#detailBody [data-related]').forEach(btn => btn.addEventListener('click', () => openDetail(byId.get(btn.dataset.related))));
  modal.hidden = false;
}
$$('#detailModal [data-close]').forEach(el => el.addEventListener('click', () => { $('#detailModal').hidden = true; }));
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') $('#detailModal').hidden = true; });

/* ---------------- catalog ---------------- */
function renderCatalog() {
  const mq = normalize($('#cMoveSearch').value);
  const mType = $('#cMoveType').value;
  const mCat = $('#cMoveCategory').value;
  const powerMin = Number($('#cMovePowerMin').value) || 0;
  const priorityOnly = $('#cMovePriority').checked;
  const learners = {};
  for (const p of DATA.pokemon) for (const id of p.learnset) learners[id] = (learners[id] || 0) + 1;
  const moves = Object.values(DATA.moves)
    .filter(m => (!mq || normalize(m.nameJa).includes(mq) || normalize(m.nameEn).includes(mq)) &&
      (!mType || m.type === mType) && (!mCat || m.category === mCat) &&
      (m.power || 0) >= powerMin && (!priorityOnly || m.priority > 0))
    .sort((x, y) => x.nameJa.localeCompare(y.nameJa, 'ja'));
  $('#cMoveCount').textContent = `${moves.length}件（技名を押すと覚えるポケモンで図鑑を絞り込みます）`;
  $('#moveTable').innerHTML = `<tr><th>技</th><th>タイプ</th><th>分類</th><th class="num">威力</th><th class="num">命中</th><th class="num">PP</th><th class="num">優先度</th><th class="num">覚える数</th></tr>` +
    moves.map(m => `<tr><td><button class="linklike" data-catalog-move="${esc(m.nameJa)}">${esc(m.nameJa)}</button>
      <span class="hint">${esc(m.nameEn)}</span></td><td>${typeBadge(m.type)}</td>
      <td>${{ Physical: '物理', Special: '特殊', Status: '変化' }[m.category]}</td>
      <td class="num">${m.power || '—'}</td><td class="num">${m.accuracy ?? '必中'}</td>
      <td class="num">${m.pp}</td><td class="num">${m.priority > 0 ? '+' + m.priority : m.priority}</td>
      <td class="num">${learners[m.id] || 0}</td></tr>`).join('');

  const aq = normalize($('#cAbilitySearch').value);
  const holders = {};
  for (const p of DATA.pokemon) for (const a of p.abilities) holders[a.id] = (holders[a.id] || 0) + 1;
  const abilities = Object.values(DATA.abilities)
    .filter(a => !aq || normalize(a.nameJa).includes(aq) || normalize(a.nameEn).includes(aq))
    .sort((x, y) => x.nameJa.localeCompare(y.nameJa, 'ja'));
  $('#cAbilityCount').textContent = `${abilities.length}件（特性名を押すと図鑑を絞り込みます）`;
  $('#abilityTable').innerHTML = `<tr><th>特性</th><th class="num">持つ数</th></tr>` +
    abilities.map(a => `<tr><td><button class="linklike" data-catalog-ability="${esc(a.nameJa)}">${esc(a.nameJa)}</button>
      <span class="hint">${esc(a.nameEn)}</span></td><td class="num">${holders[a.id] || 0}</td></tr>`).join('');

  const iq = normalize($('#cItemSearch').value);
  const megaOnly = $('#cItemMega').checked;
  const items = DATA.items
    .filter(i => (!iq || normalize(i.nameJa).includes(iq) || normalize(i.nameEn).includes(iq)) &&
      (!megaOnly || i.megaStone))
    .sort((x, y) => x.nameJa.localeCompare(y.nameJa, 'ja'));
  $('#cItemCount').textContent = `${items.length}件`;
  $('#itemTable').innerHTML = `<tr><th>持ち物</th><th>種別</th></tr>` +
    items.map(i => `<tr><td><b>${esc(i.nameJa)}</b> <span class="hint">${esc(i.nameEn)}</span></td>
      <td>${i.megaStone ? 'メガストーン' : '通常'}</td></tr>`).join('');
}
for (const id of ['cMoveSearch','cMoveType','cMoveCategory','cMovePowerMin','cMovePriority','cAbilitySearch','cItemSearch','cItemMega']) {
  $(`#${id}`).addEventListener('input', renderCatalog);
  $(`#${id}`).addEventListener('change', renderCatalog);
}
$('#tab-catalog').addEventListener('click', (ev) => {
  const moveBtn = ev.target.closest('[data-catalog-move]');
  const abilityBtn = ev.target.closest('[data-catalog-ability]');
  if (moveBtn) { $('#fMove').value = moveBtn.dataset.catalogMove; renderDex(); showTab('dex'); }
  if (abilityBtn) { $('#fAbility').value = abilityBtn.dataset.catalogAbility; renderDex(); showTab('dex'); }
});

/* ---------------- battle UI ---------------- */
const battleState = {
  configs: [
    { pokemonId: 'garchomp', natureId: 'jolly', abilityId: 'roughskin', itemId: 'lifeorb',
      sp: { hp: 2, atk: 32, def: 0, spa: 0, spd: 0, spe: 32 },
      moves: ['earthquake', 'dragonclaw', 'swordsdance', 'protect'], megaFirstTurn: true },
    { pokemonId: 'incineroar', natureId: 'adamant', abilityId: 'intimidate', itemId: 'sitrusberry',
      sp: { hp: 32, atk: 32, def: 2, spa: 0, spd: 0, spe: 0 },
      moves: ['fakeout', 'flareblitz', 'knockoff', 'partingshot'], megaFirstTurn: true },
  ],
  battle: null,
  autoTimer: null,
};
const savedSets = JSON.parse(localStorage.getItem('champions-dex-sets') || '[]');

function pokemonDatalist() {
  return DATA.pokemon.map(p => `<option value="${esc(p.nameJa)}">`).join('');
}
function itemDatalist() {
  return `<option value="なし">` + DATA.items.map(i => `<option value="${esc(i.nameJa)}">`).join('');
}
function findPokemonByName(name) {
  const n = normalize(name);
  return DATA.pokemon.find(p => normalize(p.nameJa) === n || normalize(p.nameEn) === n || p.id === name);
}
function findItemByName(name) {
  const n = normalize(name);
  if (!name || name === 'なし') return null;
  return DATA.items.find(i => normalize(i.nameJa) === n || normalize(i.nameEn) === n || i.id === name);
}
function recommendedMoves(p) {
  const moves = p.learnset.map(id => DATA.moves[id]).filter(Boolean);
  const damaging = moves.filter(m => m.category !== 'Status')
    .sort((x, y) => {
      const score = (m) => (m.power || 0) * (p.types.includes(m.type) ? 1.5 : 1) * ((m.accuracy ?? 100) / 100);
      return score(y) - score(x);
    });
  const picks = [];
  const add = (m) => { if (m && !picks.includes(m.id) && picks.length < 4) picks.push(m.id); };
  add(moves.find(m => m.id === 'fakeout'));
  add(damaging[0]);
  add(damaging.find(m => !p.types.includes(m.type)));
  add(moves.find(m => m.id === 'protect'));
  add(damaging[1]);
  for (const m of damaging) add(m);
  for (const m of moves) add(m);
  while (picks.length < 4) picks.push(moves[picks.length]?.id || 'protect');
  return picks.slice(0, 4);
}
function defaultConfigFor(pokemonId) {
  const p = byId.get(pokemonId);
  const physical = p.baseStats.atk >= p.baseStats.spa;
  const fast = p.baseStats.spe >= 90;
  return {
    pokemonId,
    natureId: physical ? (fast ? 'jolly' : 'adamant') : (fast ? 'timid' : 'modest'),
    abilityId: p.abilities[0]?.id,
    itemId: null,
    sp: physical
      ? { hp: 2, atk: 32, def: 0, spa: 0, spd: 0, spe: 32 }
      : { hp: 2, atk: 0, def: 0, spa: 32, spd: 0, spe: 32 },
    moves: recommendedMoves(p),
    megaFirstTurn: true,
  };
}
function stoneForMega(p) {
  if (!p.mega) return null;
  return DATA.items.find(i => i.megaStone && Object.values(i.megaStone).some(t =>
    normalize(t) === normalize(p.nameEn)));
}

function configHtml(side) {
  const cfg = battleState.configs[side];
  const p = byId.get(cfg.pokemonId);
  const label = side === 0 ? 'A' : 'B';
  const natureOptions = DATA.natures.map(n => {
    const mod = n.plus ? `（${E.STAT_JA[n.plus]}↑ ${E.STAT_JA[n.minus]}↓）` : '（補正なし）';
    return `<option value="${n.id}" ${n.id === cfg.natureId ? 'selected' : ''}>${n.nameJa}${mod}</option>`;
  }).join('');
  const abilityOptions = p.abilities.map(a =>
    `<option value="${a.id}" ${a.id === cfg.abilityId ? 'selected' : ''}>${esc(a.nameJa)}${a.hidden ? '（隠れ）' : ''}</option>`).join('');
  const item = cfg.itemId ? DATA.items.find(i => i.id === cfg.itemId) : null;
  const moveOptions = (selected) => {
    const moves = p.learnset.map(id => DATA.moves[id]).filter(Boolean)
      .sort((x, y) => x.nameJa.localeCompare(y.nameJa, 'ja'));
    return moves.map(m => `<option value="${m.id}" ${m.id === selected ? 'selected' : ''}>
      ${esc(m.nameJa)}｜${E.TYPE_JA[m.type]}・${{ Physical: '物理', Special: '特殊', Status: '変化' }[m.category]}${m.power ? `・威力${m.power}` : ''}・命中${m.accuracy ?? '必中'}・PP${m.pp}</option>`).join('');
  };
  const spTotal = E.STATS.reduce((s, k) => s + (cfg.sp[k] || 0), 0);
  const megaForm = E.megaFormFor(DATA, p, item);
  return `<div class="card config-card" data-side="${side}">
    <h2>${label}側 <span class="type-badges">${p.types.map(typeBadge).join('')}</span></h2>
    <label class="field"><span>ポケモン</span>
      <input data-cfg="pokemon" list="pokemonList${side}" value="${esc(p.nameJa)}" autocomplete="off">
      <datalist id="pokemonList${side}">${pokemonDatalist()}</datalist>
    </label>
    <div class="field-row">
      <label class="field"><span>性格</span><select data-cfg="nature">${natureOptions}</select></label>
      <label class="field"><span>特性</span><select data-cfg="ability">${abilityOptions}</select></label>
    </div>
    <label class="field"><span>持ち物</span>
      <input data-cfg="item" list="itemList${side}" value="${esc(item ? item.nameJa : 'なし')}" autocomplete="off" ${p.mega ? 'disabled title="メガシンカ後の姿のためメガストーン固定"' : ''}>
      <datalist id="itemList${side}">${itemDatalist()}</datalist>
    </label>
    ${p.mega ? '<p class="hint">メガシンカ後の姿で開始します（持ち物は対応メガストーン固定）。</p>' : ''}
    ${megaForm ? `<label class="check"><input type="checkbox" data-cfg="megaFirst" ${cfg.megaFirstTurn ? 'checked' : ''}>
      初手で${esc(megaForm.nameJa)}にメガシンカする</label>` : ''}
    <div class="preset-row" role="group" aria-label="能力ポイント配分プリセット">
      <button class="btn small" data-preset="physical">物理アタッカー</button>
      <button class="btn small" data-preset="special">特殊アタッカー</button>
      <button class="btn small" data-preset="bulky">耐久</button>
      <button class="btn small" data-preset="speed">最速</button>
      <button class="btn small" data-preset="clear">クリア</button>
    </div>
    <p class="sp-total ${spTotal > 66 ? 'over' : ''}">能力ポイント合計 <span data-sp-total>${spTotal}</span> / 66（各32まで）</p>
    <div class="sp-grid">
      ${E.STATS.map(s => `<div class="sp-cell"><label>${E.STAT_JA[s]}</label>
        <input type="number" min="0" max="32" step="1" value="${cfg.sp[s] || 0}" data-sp="${s}">
        <div class="real" data-real="${s}"></div></div>`).join('')}
    </div>
    <div class="real-stats" data-real-stats></div>
    <h3>技（覚える技から選択）</h3>
    <div class="move-selects">
      ${cfg.moves.map((moveId, i) => `<select data-move="${i}">${moveOptions(moveId)}</select>`).join('')}
    </div>
    <label class="field" style="margin-top:12px"><span>次のターンに使う技</span>
      <select data-cfg="nextMove">${cfg.moves.filter(Boolean).map(id =>
        `<option value="${id}">${esc(DATA.moves[id]?.nameJa || id)}</option>`).join('')}</select>
    </label>
    <div class="preset-row">
      <button class="btn small" data-set="save">この型を保存</button>
      <select data-set="load" aria-label="保存した型">
        <option value="">保存した型…</option>
        ${savedSets.map((s, i) => `<option value="${i}">${esc(s.name)}</option>`).join('')}
      </select>
    </div>
  </div>`;
}

function renderConfigs() {
  $('#configA').innerHTML = configHtml(0);
  $('#configB').innerHTML = configHtml(1);
  for (const side of [0, 1]) bindConfig(side);
  updateRealStats();
}
function readConfigFromDom(side) {
  const root = $(`.config-card[data-side="${side}"]`);
  const cfg = battleState.configs[side];
  const pokemon = findPokemonByName($('[data-cfg="pokemon"]', root).value.trim());
  if (pokemon && pokemon.id !== cfg.pokemonId) {
    battleState.configs[side] = { ...defaultConfigFor(pokemon.id), itemId: cfg.itemId, megaFirstTurn: cfg.megaFirstTurn };
    if (pokemon.mega) battleState.configs[side].itemId = stoneForMega(pokemon)?.id || null;
    renderConfigs();
    resetBattle();
    return;
  }
  cfg.natureId = $('[data-cfg="nature"]', root).value;
  cfg.abilityId = $('[data-cfg="ability"]', root).value;
  const p = byId.get(cfg.pokemonId);
  if (!p.mega) {
    const item = findItemByName($('[data-cfg="item"]', root).value.trim());
    cfg.itemId = item ? item.id : null;
  }
  const megaCheck = $('[data-cfg="megaFirst"]', root);
  if (megaCheck) cfg.megaFirstTurn = megaCheck.checked;
  for (const s of E.STATS) {
    cfg.sp[s] = clampInt($(`[data-sp="${s}"]`, root).value, 0, 32);
  }
  cfg.moves = $$('[data-move]', root).map(sel => sel.value);
  const next = $('[data-cfg="nextMove"]', root);
  if (next) {
    const current = next.value;
    next.innerHTML = cfg.moves.filter(Boolean).map(id =>
      `<option value="${id}">${esc(DATA.moves[id]?.nameJa || id)}</option>`).join('');
    if (cfg.moves.includes(current)) next.value = current;
  }
  updateRealStats();
  resetBattle();
}
function clampInt(v, lo, hi) { return Math.max(lo, Math.min(hi, Math.floor(Number(v) || 0))); }
function bindConfig(side) {
  const root = $(`.config-card[data-side="${side}"]`);
  root.addEventListener('change', (ev) => {
    if (ev.target.matches('[data-set="load"]')) {
      const idx = ev.target.value;
      if (idx !== '' && savedSets[idx]) {
        battleState.configs[side] = JSON.parse(JSON.stringify(savedSets[idx].config));
        renderConfigs();
        resetBattle();
      }
      return;
    }
    readConfigFromDom(side);
    // Item change may reveal the Mega checkbox.
    if (ev.target.matches('[data-cfg="item"]')) renderConfigs(), resetBattle();
  });
  root.addEventListener('input', (ev) => {
    if (ev.target.matches('[data-sp]')) readConfigFromDom(side);
  });
  $$('[data-preset]', root).forEach(btn => btn.addEventListener('click', () => {
    const cfg = battleState.configs[side];
    const presets = {
      physical: { hp: 2, atk: 32, def: 0, spa: 0, spd: 0, spe: 32 },
      special: { hp: 2, atk: 0, def: 0, spa: 32, spd: 0, spe: 32 },
      bulky: { hp: 32, atk: 0, def: 17, spa: 0, spd: 17, spe: 0 },
      speed: { hp: 2, atk: 16, def: 0, spa: 16, spd: 0, spe: 32 },
      clear: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
    };
    cfg.sp = { ...presets[btn.dataset.preset] };
    renderConfigs();
    resetBattle();
  }));
  $('[data-set="save"]', root).addEventListener('click', () => {
    const cfg = battleState.configs[side];
    const name = prompt('型の名前', byId.get(cfg.pokemonId).nameJa);
    if (!name) return;
    savedSets.push({ name, config: JSON.parse(JSON.stringify(cfg)) });
    localStorage.setItem('champions-dex-sets', JSON.stringify(savedSets));
    renderConfigs();
    resetBattle();
  });
}
function updateRealStats() {
  for (const side of [0, 1]) {
    const cfg = battleState.configs[side];
    const p = byId.get(cfg.pokemonId);
    const nature = E.findNature(DATA, cfg.natureId);
    const item = cfg.itemId ? DATA.items.find(i => i.id === cfg.itemId) : null;
    const mega = cfg.megaFirstTurn ? E.megaFormFor(DATA, p, item) : null;
    const shown = mega || p;
    const stats = E.realStats(shown, nature, cfg.sp);
    const root = $(`.config-card[data-side="${side}"]`);
    if (!root) continue;
    for (const s of E.STATS) {
      const el = $(`[data-real="${s}"]`, root);
      if (el) el.textContent = `実数値 ${stats[s]}`;
    }
    const totalEl = $('[data-sp-total]', root);
    const total = E.STATS.reduce((sum, k) => sum + (cfg.sp[k] || 0), 0);
    if (totalEl) {
      totalEl.textContent = total;
      totalEl.parentElement.classList.toggle('over', total > 66);
    }
    const statsEl = $('[data-real-stats]', root);
    if (statsEl) {
      statsEl.innerHTML = E.STATS.map(s =>
        `<div><span>${E.STAT_JA[s]}</span><b>${stats[s]}</b></div>`).join('');
    }
  }
  renderDamagePreview();
}
function setBattlePokemon(side, pokemonId) {
  battleState.configs[side] = defaultConfigFor(pokemonId);
  const p = byId.get(pokemonId);
  if (p.mega) battleState.configs[side].itemId = stoneForMega(p)?.id || null;
  renderConfigs();
  resetBattle();
}
function fieldOpts() {
  return {
    weather: $('#fieldWeather').value || null,
    terrain: $('#fieldTerrain').value || null,
    trickRoom: $('#fieldTrickRoom').checked,
    tailwind0: $('#fieldTailwindA').checked,
    tailwind1: $('#fieldTailwindB').checked,
    reflect0: $('#fieldReflectA').checked,
    reflect1: $('#fieldReflectB').checked,
    lightScreen0: $('#fieldLightA').checked,
    lightScreen1: $('#fieldLightB').checked,
  };
}
function seededRng(seed) {
  let t = seed >>> 0;
  return () => {
    t += 0x6D2B79F5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}
function resetBattle() {
  stopAuto();
  const rng = $('#battleSeedFixed').checked ? seededRng(42) : Math.random;
  battleState.battle = E.startBattle(DATA, battleState.configs[0], battleState.configs[1], fieldOpts(), rng);
  renderArena();
  renderLog();
  renderDamagePreview();
}
function fighterHtml(b) {
  const pct = Math.max(0, b.hp / b.maxHp * 100);
  const hpClass = pct <= 25 ? 'low' : pct <= 50 ? 'mid' : '';
  const stages = Object.entries(b.stages).filter(([, v]) => v !== 0)
    .map(([s, v]) => `<span class="status-chip stage-chip">${E.STAT_JA[s]}${v > 0 ? '+' : ''}${v}</span>`).join('');
  return `<div class="fighter ${b.fainted ? 'fainted' : ''}">
    ${avatarHtml(b.pokemon)}
    <div class="poke-name">${esc(b.pokemon.nameJa)}</div>
    <div class="type-badges" style="justify-content:center">${E.battlerTypes(b).map(typeBadge).join('')}</div>
    <div class="hp-bar"><i class="${hpClass}" style="width:${pct}%"></i></div>
    <div class="hp-text">HP ${Math.max(0, b.hp)} / ${b.maxHp}（${pct.toFixed(1)}%）</div>
    <div>${b.status ? `<span class="status-chip">${E.STATUS_JA[b.status]}</span>` : ''}${stages}</div>
    <div class="hint">${esc(DATA.abilities[b.abilityId]?.nameJa || '')}${b.item ? ` / ${esc(b.item.nameJa)}` : ''}</div>
  </div>`;
}
function renderArena() {
  const battle = battleState.battle;
  if (!battle) return;
  const field = battle.field;
  const fieldText = [
    field.weather ? { sun: 'にほんばれ', rain: 'あめ', sand: 'すなあらし', snow: 'ゆき' }[field.weather.id] : null,
    field.terrain ? { electric: 'エレキフィールド', grassy: 'グラスフィールド', misty: 'ミストフィールド', psychic: 'サイコフィールド' }[field.terrain.id] : null,
    field.trickRoom ? 'トリックルーム' : null,
  ].filter(Boolean).join(' / ');
  $('#arena').innerHTML = `
    <div class="turn-line">${battle.turn}ターン目${fieldText ? ` ・ ${fieldText}` : ''}${battle.finished ? ' ・ 終了' : ''}</div>
    <div class="arena">${fighterHtml(battle.battlers[0])}<div class="vs">VS</div>${fighterHtml(battle.battlers[1])}</div>`;
  $('#btnStep').disabled = battle.finished;
  $('#btnAuto').disabled = battle.finished;
}
function renderLog() {
  const battle = battleState.battle;
  $('#battleLog').innerHTML = battle.log.map(line =>
    line.startsWith('――') ? `<li class="turn-head">${esc(line)}</li>` : `<li>${esc(line)}</li>`).join('');
  const logEl = $('#battleLog');
  logEl.scrollTop = logEl.scrollHeight;
}
function renderDamagePreview() {
  const el = $('#damagePreview');
  if (!el) return;
  const preview = E.previewBattle(DATA, battleState.configs[0], battleState.configs[1], fieldOpts());
  const [a, b] = preview.battlers;
  const speedA = E.effectiveStat(preview, a, 'spe');
  const speedB = E.effectiveStat(preview, b, 'spe');
  const rowsFor = (attacker, defender) => battleState.configs[attacker.side].moves
    .filter(Boolean).map(id => {
      const move = DATA.moves[id];
      if (!move) return '';
      if (move.category === 'Status') {
        return `<tr><td>${esc(attacker.pokemon.nameJa)}</td><td>${esc(move.nameJa)}</td><td colspan="3" class="hint">変化技</td></tr>`;
      }
      const range = E.damageRange(preview, attacker, defender, move);
      if (!range) return '';
      const ko = range.min >= defender.hp ? '<span class="ko">確定1発</span>'
        : range.max >= defender.hp ? `<span class="ko">乱数1発 ${(range.koChance * 100).toFixed(1)}%</span>`
        : `確定${Math.ceil(defender.hp / Math.max(1, range.min))}発`;
      const eff = range.effectiveness === 0 ? '無効' : `×${range.effectiveness}`;
      return `<tr><td>${esc(attacker.pokemon.nameJa)}</td><td><b>${esc(move.nameJa)}</b> <span class="hint">${eff}</span></td>
        <td class="num">${range.min}〜${range.max}</td>
        <td class="num">${range.minPct.toFixed(1)}〜${range.maxPct.toFixed(1)}%</td>
        <td>${ko}</td></tr>`;
    }).join('');
  el.innerHTML = `<p class="hint">すばやさ実数値: ${esc(a.pokemon.nameJa)} <b>${speedA}</b> / ${esc(b.pokemon.nameJa)} <b>${speedB}</b>
    （${speedA === speedB ? '同速' : (speedA > speedB) !== !!preview.field.trickRoom ? `${esc(a.pokemon.nameJa)}が先手` : `${esc(b.pokemon.nameJa)}が先手`}）</p>
    <table class="damage-table"><tr><th>攻撃側</th><th>技</th><th>ダメージ</th><th>割合</th><th>目安</th></tr>
    ${rowsFor(a, b)}${rowsFor(b, a)}</table>
    <p class="hint">登場時特性（いかく等）と初手メガシンカを反映した目安です。急所・追加効果は含みません。</p>`;
}
function nextMoveFor(side) {
  const root = $(`.config-card[data-side="${side}"]`);
  return $('[data-cfg="nextMove"]', root)?.value || battleState.configs[side].moves[0];
}
function doStep(auto = false) {
  const battle = battleState.battle;
  if (!battle || battle.finished) { stopAuto(); return; }
  const moveA = auto ? E.chooseAiMove(battle, 0) : nextMoveFor(0);
  const moveB = auto ? E.chooseAiMove(battle, 1) : nextMoveFor(1);
  E.stepBattle(battle, moveA, moveB);
  renderArena();
  renderLog();
  if (battle.finished) stopAuto();
}
function stopAuto() {
  if (battleState.autoTimer) {
    clearInterval(battleState.autoTimer);
    battleState.autoTimer = null;
    $('#btnAuto').textContent = '自動対戦';
  }
}
$('#btnStep').addEventListener('click', () => doStep(false));
$('#btnAuto').addEventListener('click', () => {
  if (battleState.autoTimer) { stopAuto(); return; }
  $('#btnAuto').textContent = '自動対戦を止める';
  battleState.autoTimer = setInterval(() => doStep(true), 900);
});
$('#btnResetBattle').addEventListener('click', resetBattle);
for (const id of ['fieldWeather','fieldTerrain','fieldTrickRoom','fieldTailwindA','fieldTailwindB','fieldReflectA','fieldReflectB','fieldLightA','fieldLightB','battleSeedFixed']) {
  $(`#${id}`).addEventListener('change', resetBattle);
}

/* ---------------- init ---------------- */
const params = new URLSearchParams(location.search);
for (const [key, side] of [['a', 0], ['b', 1]]) {
  const id = params.get(key);
  if (id && byId.has(id)) battleState.configs[side] = defaultConfigFor(id);
}
renderDex();
renderCatalog();
renderConfigs();
resetBattle();
const initialTab = location.hash.replace('#', '');
if (['dex', 'battle', 'catalog'].includes(initialTab)) showTab(initialTab);
})();
