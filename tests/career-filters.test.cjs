const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
function source(name) {
  const start = html.indexOf(`function ${name}(`);
  const end = html.indexOf('\nfunction ', start + 1);
  assert.ok(start >= 0 && end > start);
  return html.slice(start, end);
}
function harness(nextSeason = false) {
  const context = vm.createContext({ isNextSeasonMode: () => nextSeason });
  vm.runInContext(['projectSeasonValue', 'projectedPlayerSeasons', 'playerProgression', 'matchesCareerFilters'].map(source).join('\n'), context);
  return context.matchesCareerFilters;
}
const player = (seasons, progression = 0) => ({ seasonsInGame: seasons, careerProgression: { overall: progression } });
test('checkboxes alone select any combination of the first three seasons', () => {
  const match = harness();
  const cases = [
    [false, false, false, [1, 2, 3, 4]],
    [true, false, false, [1]],
    [false, true, false, [2]],
    [false, false, true, [3]],
    [true, true, false, [1, 2]],
    [true, false, true, [1, 3]],
    [false, true, true, [2, 3]],
    [true, true, true, [1, 2, 3]],
  ];
  for (const [first, second, third, expected] of cases) {
    assert.deepEqual([1, 2, 3, 4].filter(season => match(player(season),null,null,null,null,first,second,third)), expected);
  }
});
test('selected seasons are added to season and progression range matches', () => {
  const match = harness();
  const cases = [[4,5,null,null], [null,null,4,8], [4,5,4,8]];
  for (const ranges of cases) {
    assert.equal(match(player(1,0),...ranges,true,false), true);
    assert.equal(match(player(2,0),...ranges,false,true), true);
    assert.equal(match(player(3,0),...ranges,false,false,true), true);
    assert.equal(match(player(4,6),...ranges,true,true), true);
    assert.equal(match(player(6,9),...ranges,true,true), false);
  }
  assert.equal(match(player(4,0),3,5,4,8,true,true), false);
  assert.equal(match(player(6,6),3,5,4,8,true,true), false);
});
test('unchecked options preserve range filtering and unknown seasons do not match a checkbox', () => {
  const match = harness();
  assert.equal(match(player(1),3,null,null,null,false,false), false);
  assert.equal(match(player(null),null,null,null,null,true,true), false);
  assert.equal(match(player(null,5),null,null,4,null,true,true), true);
  assert.equal(match(player(null,5),1,null,4,null,true,true), false);
  assert.equal(match({seasonsInGame:1},3,null,4,null,true,false), true);
});
test('checkboxes use displayed next-season projection', () => {
  const match = harness(true);
  assert.equal(match(player(1),null,null,null,null,true,false), false);
  assert.equal(match(player(1),null,null,null,null,false,true), true);
  assert.equal(match(player(2),null,null,null,null,false,true), false);
  assert.equal(match(player(2),null,null,null,null,false,false,true), true);
  assert.equal(match(player(3),null,null,null,null,false,false,true), false);
});
test('Add Player shows and filters Wayne Stevens at the age and career season for the selected season', () => {
  const wayne = { id:'402188', name:'Wayne Stevens', ovr:60, age:23, positions:'CB, RB, LB' };
  const elements = new Map();
  const element = id => {
    if(!elements.has(id)) elements.set(id,{value:'',classList:{contains:()=>id==='addPlayerModal'},addEventListener(){}});
    return elements.get(id);
  };
  const body = element('playerListBody');
  let rows = [];
  Object.defineProperty(body,'innerHTML',{set(){rows=[];}});
  body.appendChild = row => rows.push(row.innerHTML);
  const context = vm.createContext({
    allPlayers:[wayne], addPlayerTarget:'starters', nextSeasonMode:false, viewerMode:false, upgradeFilterOn:false,
    playerSortKey:'age', playerSortDirection:'asc', SQUAD_PLAYER_LIMIT:25,
    document:{getElementById:element,createElement:()=>({addEventListener(){}})},
    activeSquad:()=>({}), squadPlayerCount:()=>0, playerCanBeSelectedForTarget:()=>true,
    updateNextSeasonToggle(){}, renderPoolSummary(){}, renderSquadList(){}, renderPitch(){}, renderSubstitutes(){},
    renderSquadPlayerList(){}, updateEnergyPoolScanPanel(){}, updatePlayerSortHeaders(){},
    altUpgradeThresholdPercent:()=>95, retirementNoticeLevel:()=>'none', getRetireIcon:()=>'',
    modalPlayerLowStartCount:()=>null, modalEnergyPositionFor:()=>'', renderProgressionBadge:()=>'',
    escHtml:value=>value, escAttr:value=>value, formatNat:()=>'', getOvrColor:()=>'',
  });
  vm.runInContext([
    'applyCareerCache', 'renderCareerSeasonBadge', 'isNextSeasonMode', 'isPlayerIgnoredNextSeason', 'toggleNextSeason',
    'getPosOvr', 'readOptionalNumber', 'projectSeasonValue', 'projectedPlayerAge', 'projectedPlayerSeasons',
    'playerProgression', 'playerSortValue', 'sortPlayersForModal', 'matchesCareerFilters', 'applyFilters',
  ].map(source).join('\n'),context);
  context.applyCareerCache('wallet',{initialAges:{[wayne.id]:22}});
  assert.equal(context.playerSortValue(wayne,'seasons'),2);
  wayne.age = 24;
  context.applyFilters();
  assert.match(rows[0],/class="pr-seasons"[^>]+>3<\/span>/);
  assert.match(rows[0],/class="pr-age">24<\/div>/);
  context.toggleNextSeason();
  assert.equal(context.playerSortValue(wayne,'age'),25);
  assert.equal(context.playerSortValue(wayne,'seasons'),4);
  assert.match(rows[0],/class="pr-seasons"[^>]+>4<\/span>/);
  assert.match(rows[0],/class="pr-age">25<\/div>/);
  for (const [id, value] of [['filterAgeMax','24'],['filterSeasonsMax','2'],['filterSeasonsMax','3']]) {
    element(id).value = value;
    context.applyFilters();
    assert.deepEqual(rows,[]);
    element(id).value = '';
  }
  element('filterAgeMin').value = '25';
  element('filterSeasonsMin').value = '4';
  context.applyFilters();
  assert.equal(rows.length,1);
  context.toggleNextSeason();
  assert.deepEqual(rows,[]);
});
test('clear all filters resets all season checkboxes', () => {
  const elements = {};
  let applied = false;
  const context = vm.createContext({ document: {getElementById: id => elements[id] ||= {checked:true,value:'5'}}, ALT_UPGRADE_DEFAULT_THRESHOLD:95, updateUpgradeFilterButton(){}, applyFilters(){applied=true;} });
  vm.runInContext(source('clearPlayerFilters'),context);
  context.clearPlayerFilters();
  assert.equal(elements.filterFirstSeason.checked,false);
  assert.equal(elements.filterSecondSeason.checked,false);
  assert.equal(elements.filterThirdSeason.checked,false);
  assert.equal(applied,true);
});
test('both published HTML entry points stay identical', () => {
  assert.equal(html,fs.readFileSync(path.join(__dirname,'..','mfl-squad-organiser.html'),'utf8'));
});
