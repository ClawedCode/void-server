const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  findTurn, latestTurnNumber, viewedTurnNumber, mapAtTurn, areaIdAtTurn, heroAtTurn,
  discoveredAreaIds, discoveredLevel, navigationPath, splitMarkup, withCardCsp
} = require('../client/lib/gameView.js')

const game = {
  metadata: { gameId: 'mud_terminal_1' },
  map: {
    metadata: { startArea: 'A1' },
    level: {
      areas: {
        A1: { id: 'A1', name: 'Gate', metadata: {} },
        A2: { id: 'A2', name: 'Hall', metadata: { encounters: [{ id: 'rat', defeated: false }], items: [{ id: 'key', taken: false }] } },
        A3: { id: 'A3', name: 'Vault', metadata: {} }
      },
      corridors: {
        c1: { fromArea: 'A1', toArea: 'A2' },
        c2: { fromArea: 'A2', toArea: 'A3' }
      }
    }
  },
  turns: [
    { turn: 1, areaId: 'A1', heroState: { hp: { current: 20 } }, heroStateAfter: { hp: { current: 20 } } },
    {
      turn: 2,
      areaId: 'A2',
      heroStateAfter: { hp: { current: 14 } },
      discoveryState: { encounters: { A2: [{ id: 'rat', defeated: true, currentHP: 0 }] }, items: { A2: [{ id: 'key', taken: true }] } }
    }
  ]
}

test('turn lookup clamps the viewed turn to existing turns', () => {
  assert.equal(findTurn(game, 2).areaId, 'A2')
  assert.equal(findTurn(game, 5), null)
  assert.equal(latestTurnNumber(game), 2)
  assert.equal(viewedTurnNumber(game, undefined), 2)
  assert.equal(viewedTurnNumber(game, 9), 2)
  assert.equal(viewedTurnNumber(game, 0), 0)
  assert.equal(latestTurnNumber({ turns: [] }), 0)
})

test('mapAtTurn applies the discovery state of the last turn up to n without mutating the map', () => {
  const after = mapAtTurn(game, 2).level.areas.A2.metadata
  assert.deepEqual(after.encounters, [{ id: 'rat', defeated: true, looted: false, currentHP: 0 }])
  assert.deepEqual(after.items, [{ id: 'key', taken: true }])
  assert.equal(game.map.level.areas.A2.metadata.encounters[0].defeated, false)
  assert.equal(mapAtTurn(game, 1).level.areas.A2.metadata.encounters[0].defeated, false)
})

test('hero, area and discovered areas follow the turns up to n', () => {
  assert.equal(heroAtTurn(game, 0), null)
  assert.equal(heroAtTurn(game, 2).hp.current, 14)
  assert.equal(areaIdAtTurn(game, 0), 'A1')
  assert.equal(areaIdAtTurn(game, 2), 'A2')
  assert.deepEqual(discoveredAreaIds(game, 0), [])
  assert.deepEqual(discoveredAreaIds(game, 2), ['A1', 'A2'])
  assert.deepEqual(navigationPath(game, 2), ['Gate', 'Hall'])
})

test('discoveredLevel keeps only known areas and corridors between them', () => {
  const level = discoveredLevel(game.map.level, ['A1', 'A2', 'constructor'])
  assert.deepEqual(Object.keys(level.areas), ['A1', 'A2'])
  assert.deepEqual(Object.keys(level.corridors), ['c1'])
})

test('splitMarkup turns [[name]] markers into highlighted text parts', () => {
  assert.deepEqual(splitMarkup('You find a [[Boot Disk]] here. <b>'), [
    { highlight: false, text: 'You find a ' },
    { highlight: true, text: 'Boot Disk' },
    { highlight: false, text: ' here. <b>' }
  ])
  assert.deepEqual(splitMarkup(null), [])
})

test('withCardCsp adds the card policy inside <head>', () => {
  const html = withCardCsp('<!DOCTYPE html><html><head><title>x</title></head><body></body></html>')
  assert.match(html, /^<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none';/)
  assert.match(withCardCsp('<p>hi</p>'), /^<meta http-equiv="Content-Security-Policy"/)
})
