import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analyzeAuctionRoom } from '../src/auctionAssistant.js'
import { validatePlayingXI } from '../src/playingXI.js'

const roomWithPlayers = () => ({
  squadLimit: 3,
  teamStats: [{
    name: 'Karachi Kings',
    budget: 90,
    spent: 3,
    remaining: 12,
    players: [{ id: 'owned-1', name: 'Existing Batter', role: 'Batter', price: 3, country: 'Pakistan' }],
  }],
  auctionQueue: [
    { id: 'available-bowler', name: 'Available Bowler', role: 'Bowler', category: 'Local', country: 'Pakistan', basePrice: 1, sold: false, status: 'available' },
    { id: 'available-batter', name: 'Available Batter', role: 'Batter', category: 'Local', country: 'Pakistan', basePrice: 2, sold: false, status: 'available' },
    { id: 'sold-bowler', name: 'Sold Bowler', role: 'Bowler', category: 'Local', country: 'Pakistan', basePrice: 2, sold: true, status: 'sold' },
    { id: 'unsold-bowler', name: 'Unsold Bowler', role: 'Bowler', category: 'Local', country: 'Pakistan', basePrice: 2, sold: true, status: 'unsold' },
  ],
})

test('assistant recommendations use only available room players and label unsupported statistics', () => {
  const result = analyzeAuctionRoom(roomWithPlayers(), 'Karachi Kings', 'Need a fast bowler')
  assert.equal(result.mode, 'basic')
  assert.equal(result.recommendedRole, 'bowler')
  assert.deepEqual(result.recommendations.map((player) => player.id), ['available-bowler'])
  assert.equal(result.recommendations[0].suggestedOpeningBid, 1)
  assert.ok(result.recommendations[0].recommendedMaximumBid <= result.purse)
  assert.equal(result.recommendations[0].statsAvailable, false)
  assert.match(result.dataNotice, /no verified performance statistics/i)
})

test('assistant does not recommend players when the configured squad is full', () => {
  const room = roomWithPlayers()
  room.teamStats[0].players = [...room.teamStats[0].players, { id: 'owned-2', role: 'Bowler' }, { id: 'owned-3', role: 'All-Rounder' }]
  assert.equal(analyzeAuctionRoom(room, 'Karachi Kings').recommendations.length, 0)
})

test('Playing XI validator rejects duplicates and players outside the purchased squad', () => {
  const squad = [{ id: 'p1', role: 'Batter' }, { id: 'p2', role: 'Wicketkeeper-Batter' }]
  assert.match(validatePlayingXI({ playerIds: ['p1', 'p1'] }, squad).error, /only appear once/i)
  assert.match(validatePlayingXI({ playerIds: ['other'] }, squad).error, /purchased squad/i)
})

test('Playing XI validator checks leadership, verified wicketkeeper, and complete XI size', () => {
  const squad = Array.from({ length: 11 }, (_, index) => ({
    id: `p${index + 1}`,
    role: index === 10 ? 'Wicketkeeper-Batter' : 'Batter',
  }))
  const playerIds = squad.map((player) => player.id)
  const invalid = validatePlayingXI({ playerIds, captainId: 'p1', viceCaptainId: 'p1', wicketkeeperId: 'p11', complete: true }, squad)
  assert.match(invalid.error, /different players/i)

  const valid = validatePlayingXI({ playerIds, captainId: 'p1', viceCaptainId: 'p2', wicketkeeperId: 'p11', complete: true }, squad)
  assert.equal(valid.error, undefined)
  assert.equal(valid.lineup.complete, true)
  assert.equal(valid.lineup.playerIds.length, 11)
})
