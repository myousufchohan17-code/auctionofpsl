import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { analyzeSquadStandings, SQUAD_SCORE_WEIGHTS, squadHighlights } from '../src/squadAnalysis.js';

const teamNames = [
  'Karachi Kings', 'Lahore Qalandars', 'Islamabad United', 'Peshawar Zalmi',
  'Quetta Gladiators', 'Multan Sultans', 'Hyderabad Kingsmen', 'Rawalpindi Pindiz',
];
const roster = JSON.parse(readFileSync(new URL('../data/psl-auction-players.json', import.meta.url), 'utf8')).players;
const rosterStandings = teamNames.map((team, index) => ({
  team,
  squadLimit: 20,
  overseasLimit: 6,
  players: roster.slice(index * 20, (index + 1) * 20).map((player) => ({ ...player, price: player.basePrice })),
}));

test('scores and ranks all eight PSL teams from real roster records deterministically', () => {
  const firstRun = analyzeSquadStandings(rosterStandings);
  const secondRun = analyzeSquadStandings(rosterStandings);

  assert.equal(firstRun.length, 8);
  assert.deepEqual(firstRun.map(({ team, aiScore, aiRank }) => [team, aiScore, aiRank]),
    secondRun.map(({ team, aiScore, aiRank }) => [team, aiScore, aiRank]));
  assert.deepEqual([...firstRun].sort((a, b) => a.aiRank - b.aiRank).map((team) => team.aiRank), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.ok(firstRun.every((team) => Number.isFinite(team.aiScore) && team.aiScore >= 0 && team.aiScore <= 100));
  assert.ok(firstRun.every((team) => team.aiAnalysis.confidence === 'Low'));
  assert.ok(firstRun.every((team) => team.aiAnalysis.bestPlayer === null));
  assert.ok(firstRun.every((team) => team.aiAnalysis.dataNotes.includes('were not inferred')));
});

test('uses the requested category weights and keeps price points out of performance scores', () => {
  assert.equal(Object.values(SQUAD_SCORE_WEIGHTS).reduce((sum, weight) => sum + weight, 0), 1);
  const team = analyzeSquadStandings([{ team: 'Test XI', squadLimit: 11, players: roster.slice(0, 11) }])[0];
  const expected = Math.round(Object.entries(SQUAD_SCORE_WEIGHTS)
    .reduce((sum, [key, weight]) => sum + team.aiAnalysis[key] * weight, 0));
  assert.equal(team.aiScore, expected);
  assert.equal(team.aiAnalysis.confidence, 'Low');
  assert.equal(team.aiAnalysis.bestPlayer, null);
});

test('uses supplied player ratings and returns the highest rated supported player', () => {
  const players = roster.slice(0, 11).map((player) => ({ ...player, rating: 88 }));
  const ranked = analyzeSquadStandings([{ team: 'Rated XI', squadLimit: 11, players }])[0];
  assert.equal(ranked.aiAnalysis.confidence, 'High');
  assert.ok(players.some((player) => player.name === ranked.aiAnalysis.bestPlayer));
  assert.equal(ranked.aiAnalysis.batting, 88);
});

test('auction price tiers change value scores but never role-based skill scores', () => {
  const players = roster.slice(0, 11).map((player, index) => ({
    ...player,
    price: 1,
    basePrice: index % 2 ? 2 : 0.2,
  }));
  const expensiveTiers = players.map((player) => ({ ...player, basePrice: 2 }));
  const first = analyzeSquadStandings([{ team: 'Value XI', squadLimit: 11, players }])[0];
  const second = analyzeSquadStandings([{ team: 'Value XI', squadLimit: 11, players: expensiveTiers }])[0];
  for (const category of ['batting', 'bowling', 'allRounders', 'overseasBalance', 'squadDepth', 'wicketkeeper']) {
    assert.equal(first.aiAnalysis[category], second.aiAnalysis[category]);
  }
  assert.notEqual(first.aiAnalysis.auctionValue, second.aiAnalysis.auctionValue);
  assert.ok(first.aiAnalysis.auctionValueDetails.bestValuePick);
  assert.ok(first.aiAnalysis.auctionValueDetails.highestAcquisition);
});

test('handles empty, malformed, and duplicate player data without throwing', () => {
  assert.deepEqual(analyzeSquadStandings(null), []);
  assert.equal(squadHighlights([]).strongestOverall, null);

  const [team] = analyzeSquadStandings([{
    team: 'Partial XI',
    players: [
      { name: '  Same Player ', role: 'Batter', country: 'Pakistan', basePrice: 1 },
      { name: 'same player', role: 'Bowler', country: 'Pakistan', basePrice: 1 },
      null,
      {},
    ],
  }]);
  assert.equal(team.players.length, 1);
  assert.equal(team.aiAnalysis.playerCount, 1);
  assert.ok(Number.isFinite(team.aiScore));
  assert.equal(team.aiAnalysis.confidence, 'Low');
});

test('selects highlights from the computed ranking without mutating standings', () => {
  const input = rosterStandings.slice(0, 3);
  const original = JSON.stringify(input);
  const highlights = squadHighlights(input);
  assert.ok(teamNames.slice(0, 3).includes(highlights.strongestOverall));
  assert.ok(teamNames.slice(0, 3).includes(highlights.strongestBatting));
  assert.ok(teamNames.slice(0, 3).includes(highlights.strongestBowling));
  assert.equal(JSON.stringify(input), original);
});
