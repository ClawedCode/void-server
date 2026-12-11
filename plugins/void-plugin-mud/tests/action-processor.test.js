const test = require('node:test')
const assert = require('node:assert/strict')
const processor = require('../server/engine/action-processor')
const dice = require('../server/engine/dice')

const quiet = (t) => {
  t.mock.method(console, 'log', () => {})
  t.after(() => dice.seed(null))
}

const makeMap = (encounters) => ({
  level: {
    areas: {
      R1: { name: 'Start', rect: { x: 0, y: 0, w: 4, h: 4 }, metadata: { encounters } },
      R2: { name: 'Hall', rect: { x: 5, y: 0, w: 4, h: 4 }, metadata: {} }
    },
    navigation: { R1: { east: 'R2' }, R2: { west: 'R1' } }
  }
})

const makeState = () => ({
  currentAreaId: 'R1',
  turn: 1,
  map: {},
  hero: { hp: { current: 10, max: 10 }, xp: 0, level: 1, stats: { strength: 10 }, inventory: [], equipment: {} }
})

test('action-processor: move through exit updates location', (t) => {
  quiet(t)
  const res = processor.processAction('move east', makeState(), makeMap([]), { encounters: {}, items: {} })
  assert.equal(res.newAreaId, 'R2')
  assert.equal(res.stateChanges.movedTo, 'R2')
  assert.equal(res.narrationContext.newLocationName, 'Hall')
})

test('action-processor: move without an exit does not change location', (t) => {
  quiet(t)
  const res = processor.processAction('go north', makeState(), makeMap([]), { encounters: {}, items: {} })
  assert.equal(res.newAreaId, 'R1')
  assert.equal(res.stateChanges.movedTo, null)
})

test('action-processor: attack applies damage and defeat', (t) => {
  quiet(t)
  // Guaranteed hit with fixed damage
  t.mock.method(dice, 'rollAttack', () => ({ hit: true, roll: 15, total: 15, critical: false, advantage: true, advantageRolls: [15, 3] }))
  t.mock.method(dice, 'rollDamage', () => ({ damage: 4, rolls: [4], modifier: 0, critical: false }))
  const encounters = [{ id: 'rat', defeated: false }]
  const map = makeMap(encounters)
  const assets = { encounters: { rat: { id: 'rat', name: 'Rat', hp: 6, ac: 10, xp: 25 } }, items: {} }
  const state = makeState()

  const first = processor.processAction('attack the rat', state, map, assets)
  assert.equal(first.stateChanges.encounterDefeated, null)
  assert.equal(encounters[0].currentHP, 2)

  const second = processor.processAction('attack the rat', state, map, assets)
  assert.equal(second.stateChanges.encounterDefeated, 'rat')
  assert.equal(second.stateChanges.xpGained, 25)
  assert.equal(encounters[0].defeated, true)
  assert.equal(encounters[0].currentHP, 0)
})

test('action-processor: active encounter blocks movement', (t) => {
  quiet(t)
  const res = processor.processAction('move east', makeState(), makeMap([{ id: 'rat', defeated: false }]), { encounters: {}, items: {} })
  assert.equal(res.stateChanges.movedTo, null)
})

test('action-processor: tolerates unknown loot item ids', (t) => {
  quiet(t)
  const map = makeMap([{ id: 'rat', defeated: true, looted: false }])
  const assets = { encounters: { rat: { id: 'rat', name: 'Rat', loot: { items: [{ id: 'no_such_item', chance: 1 }], currency: { id: 'no_such_currency', min: 1, max: 2 } } } }, items: {} }
  assert.doesNotThrow(() => processor.processAction('loot the corpse', makeState(), map, assets))
})

test('action-processor: rest in a safe room restores full HP', (t) => {
  quiet(t)
  const state = makeState()
  state.hero.hp.current = 3
  const res = processor.processAction('rest for a while', state, makeMap([]), { encounters: {}, items: {} })
  assert.equal(res.stateChanges.hpChange, 7)
  assert.equal(res.narrationContext.rest.hpAfter, 10)
})

test('action-processor: loot drops and enemy attack picks follow the seeded dice', (t) => {
  quiet(t)
  const assets = {
    encounters: {
      rat: { id: 'rat', name: 'Rat', hp: 50, ac: 30, damage: '1d2', attacks: ['Bite', 'Scratch', 'Gnaw'], loot: { items: ['a', 'b', 'c'], currency: { id: 'bits', min: 1, max: 1000 } } }
    },
    items: { a: { id: 'a', name: 'A' }, b: { id: 'b', name: 'B' }, c: { id: 'c', name: 'C' }, bits: { id: 'bits', name: 'Bits' } }
  }
  const once = () => {
    dice.seed(42)
    const loot = processor.processAction('loot the corpse', makeState(), makeMap([{ id: 'rat', defeated: true, looted: false }]), assets)
    const fight = processor.processAction('attack the rat', makeState(), makeMap([{ id: 'rat', defeated: false }]), assets)
    return [loot.stateChanges.itemsGained, fight.rolls.map(r => r.attackName || r.result)]
  }
  assert.deepEqual(once(), once())
})

test('action-processor: quietly() silences engine logs for the call and returns its result', (t) => {
  const log = t.mock.method(console, 'log', () => {})
  const res = processor.quietly(() => processor.processAction('move east', makeState(), makeMap([{ id: 'rat', defeated: false }]), { encounters: {}, items: {} }))
  assert.equal(res.stateChanges.movedTo, null)
  assert.equal(log.mock.callCount(), 0)
  processor.processAction('move east', makeState(), makeMap([{ id: 'rat', defeated: false }]), { encounters: {}, items: {} })
  assert.ok(log.mock.callCount() > 0, 'logs again after quietly() returns')
})

test('action-processor: a navigation item reveals the neighbouring rooms', (t) => {
  quiet(t)
  const state = makeState()
  state.map = makeMap([])
  state.hero.inventory.push({ id: 'compass', name: 'Compass', type: 'tool', effect: 'navigation' })
  const res = processor.processAction('use compass', state, state.map, { encounters: {}, items: {} })
  assert.deepEqual(res.stateChanges.navigationRevealed.map(r => [r.direction, r.name]), [['east', 'Hall']])
})

test('a used item leaves the inventory, one copy per use', (t) => {
  quiet(t)
  const potion = () => ({ id: 'potion', name: 'Potion', type: 'consumable' })
  const hero = { level: 1, xp: 0, hp: { current: 5, max: 10 }, inventory: [potion(), potion(), { id: 'key', name: 'Key', type: 'key' }] }
  processor.applyStateChanges(hero, { itemsUsed: [{ id: 'potion', name: 'Potion' }] })
  assert.deepEqual(hero.inventory.map(i => i.id), ['potion', 'key'])
})
