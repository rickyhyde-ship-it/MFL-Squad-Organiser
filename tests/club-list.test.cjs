const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const directory = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(directory, 'index.html'), 'utf8');

function functionSource(name) {
  const start = html.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists in the builder`);
  const declarationStart = html.slice(start - 6, start) === 'async ' ? start - 6 : start;
  const bodyStart = html.indexOf('{', start);
  let depth = 0;
  for (let index = bodyStart; index < html.length; index++) {
    if (html[index] === '{') depth++;
    if (html[index] === '}' && --depth === 0) return html.slice(declarationStart, index + 1);
  }
  throw new Error(`${name} has a complete function body`);
}

function harness(globals = {}) {
  const context = vm.createContext(globals);
  vm.runInContext([
    html.slice(html.indexOf('const ARENA_DIVISION='), html.indexOf('const viewerParams=')),
    functionSource('normalizeDivision'),
    functionSource('isArenaClub'),
    functionSource('mapOwnedClub'),
    functionSource('fetchOwnedClubs'),
    functionSource('fetchLatestClubNames'),
    functionSource('createSquadForClub'),
    functionSource('sortSquads'),
    functionSource('mergeOwnedClubs'),
    functionSource('updateClubs'),
    functionSource('divisionOptions'),
    functionSource('squadCompletionStage'),
    functionSource('advanceSquadCompletionStage'),
    functionSource('divisionClubCounts'),
    functionSource('divisionCountEntries'),
    functionSource('normalizeCollapsedDivisions'),
    functionSource('toggleDivisionGroup'),
  ].join('\n'), context);
  return context;
}

test('club tick cycles unmarked to orange to green and back to unmarked', () => {
  const context = harness();
  const squad = {};
  assert.equal(context.squadCompletionStage(squad), 0);
  assert.equal(context.advanceSquadCompletionStage(squad), 1);
  assert.equal(squad.completed, false);
  assert.equal(context.advanceSquadCompletionStage(squad), 2);
  assert.equal(squad.completed, true);
  assert.equal(context.advanceSquadCompletionStage(squad), 0);
  assert.equal(squad.completed, false);
});

test('legacy completed clubs remain green after the three-state upgrade', () => {
  const context = harness();
  assert.equal(context.squadCompletionStage({ completed: true }), 2);
  assert.equal(context.squadCompletionStage({ completed: false }), 0);
  assert.equal(context.squadCompletionStage({ completionStage: 1, completed: true }), 1);
});

test('division club counters include every division and normalize invalid values', () => {
  const context = harness();
  const counts = context.divisionClubCounts([
    { division: 1 }, { division: '1' }, { division: 4 }, { division: 10 }, { division: 99 },
  ]);
  assert.equal(counts[1], 2);
  assert.equal(counts[4], 1);
  assert.equal(counts[10], 2);
  assert.equal(counts[0], 0);
  assert.equal(Object.keys(counts).length, 11);
});

test('header counter entries omit divisions with no clubs', () => {
  const context = harness();
  const entries = context.divisionCountEntries([
    { division: 1 }, { division: 1 }, { division: 4 }, { division: 10 },
  ]);
  assert.equal(entries.length, 3);
  assert.deepEqual(Array.from(entries, entry => entry.division), [1, 4, 10]);
  assert.deepEqual(Array.from(entries, entry => entry.count), [2, 1, 1]);
});

test('collapsed division state restores Arena and rejects invalid values', () => {
  const context = harness();
  const collapsed = context.normalizeCollapsedDivisions([1, '4', 10, 0, 11, 'bad', 4, null, '']);
  assert.deepEqual([...collapsed], [1, 4, 10, 0]);
  assert.equal(context.normalizeCollapsedDivisions(null).size, 0);
});

test('Arena club IDs override saved league divisions and sort above Diamond', () => {
  const diamond = { id: 'club_40001', clubId: '40001', division: 1, name: 'Diamond Club' };
  const arena = { id: 'club_5000123', clubId: 5000123, division: 4, divisionManual: true, name: 'Arena Club' };
  const context = harness({ squads: [diamond, arena], activeSquadId: arena.id });

  context.sortSquads();

  assert.equal(context.squads[0], arena);
  assert.equal(arena.division, 0);
  assert.equal(arena.divisionManual, false);
  assert.equal(diamond.division, 1);
  assert.deepEqual(Array.from(context.divisionCountEntries(), entry => entry.division), [0, 1]);
  assert.match(context.divisionOptions(0), /^<option value="0" selected>Arena<\/option><option value="1">Diamond<\/option>/);
  const ownedArena = context.mapOwnedClub({ title: 'MFL_OWNER', club: { id: '5000999', division: 4 } });
  assert.equal(ownedArena.division, 0);
  assert.equal(context.mapOwnedClub({ title: 'MFL_OWNER', club: { id: 450001, division: 4 } }).division, 4);
});

test('Update Clubs refreshes names by club ID and keeps saved squads on a partial API failure', async () => {
  const starters = [{ playerId: 7 }];
  const renamed = { id: 'club_42', clubId: 42, name: 'Old Name', division: 3, divisionManual: true, starters };
  const unavailable = { id: 'club_43', clubId: '43', name: 'Saved Name', division: 5 };
  const button = {};
  const calls = [];
  const statuses = [];
  let selected;
  let saved = 0;
  const context = harness({
    API_BASE: 'https://example.test',
    URLSearchParams,
    squads: [renamed, unavailable],
    clubsInitialized: true,
    activeSquadId: renamed.id,
    localStorage: { getItem: () => 'test-wallet' },
    document: { getElementById: () => button },
    setClubSyncStatus: (status, isError) => statuses.push([status, isError]),
    renderSquadList() {},
    renderPoolSummary() {},
    selectSquad: id => { selected = id; },
    autoSave: () => { saved++; },
    fetch: async (url, options) => {
      calls.push([new URL(url).pathname, options.cache]);
      if (url.includes('/clubs?')) {
        return { ok: true, json: async () => ({ value: [
          { title: 'MFL_OWNER', club: { id: 42, name: 'Old Name', division: 2 } },
          { title: 'MFL_OWNER', club: { id: 43, name: 'Outdated List Name', division: 5 } },
        ] }) };
      }
      if (url.endsWith('/42')) return { ok: true, json: async () => ({ id: 42, name: 'New Name' }) };
      return { ok: false, status: 503 };
    },
  });

  await context.updateClubs();

  assert.deepEqual(calls, [['/clubs', 'no-store'], ['/clubs/42', 'no-store'], ['/clubs/43', 'no-store']]);
  assert.equal(renamed.name, 'New Name');
  assert.equal(renamed.starters, starters);
  assert.equal(renamed.division, 3);
  assert.equal(unavailable.name, 'Saved Name');
  assert.equal(selected, renamed.id);
  assert.equal(saved, 1);
  assert.deepEqual(statuses.at(-1), ['2 owned clubs synced. 1 renamed. Could not check 1 club name.', true]);
  assert.deepEqual(button, { disabled: false, textContent: 'Update Clubs' });
});

test('division toggles collapse, expand, rerender and persist once per click', () => {
  const context = harness();
  vm.runInContext(`
    let collapsedDivisions=new Set(),renders=0,saves=0;
    function renderSquadList(){renders++;}
    function autoSave(){saves++;}
  `, context);
  context.toggleDivisionGroup(4);
  assert.deepEqual(Array.from(vm.runInContext('collapsedDivisions', context)), [4]);
  context.toggleDivisionGroup(4);
  assert.deepEqual(Array.from(vm.runInContext('collapsedDivisions', context)), []);
  assert.equal(vm.runInContext('renders', context), 2);
  assert.equal(vm.runInContext('saves', context), 2);
});

test('club list includes grouped counter and both visual status treatments', () => {
  assert.match(html, /id="headerDivisionCounts"/);
  assert.match(html, /class="header-division-count"/);
  assert.match(html, /class="division-list-count"/);
  assert.match(html, /class="division-list-toggle" aria-expanded=/);
  assert.match(html, /className='division-list-group'/);
  assert.match(html, /\.squad-list-item\.in-progress/);
  assert.match(html, /data-stage="\$\{stageName\}"/);
  assert.match(html, /aria-pressed="\$\{pressed\}"/);
});
