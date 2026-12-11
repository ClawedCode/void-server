// Headless play-throughs for balance testing: a scripted or seeded-random policy drives the real engine
// (engine/action-processor) through a world, with no AI and no narration. A run is synchronous and
// deterministic for its seed: the dice are seeded for the run and restored afterwards, and the policy
// draws from its own seeded generator.
//
// Policies (each sees the whole map, as a tester would):
//   explorer       visit every room it can reach, then head for the nearest goal
//   completionist  also search every room, loot every fallen NPC, then head for the nearest goal
//   speedrunner    shortest path to the nearest goal; searches rooms only when the way is blocked
//   random         seeded random walk: moves, searches, rests, fights or flees
const engine = require('../engine/action-processor')
const dice = require('../engine/dice')
const { createSeededRNG } = require('../mapgen/core/rng')
const { createHero } = require('../services/game-factory')
const { HttpError } = require('../lib/json-store')
const { analyzeProgression } = require('./progression')
const { roomIds, roomOf, own, walkableExits, startOf, placed, goalRoomIds } = require('./world-model')

const POLICIES = ['explorer', 'completionist', 'speedrunner', 'random']
const MOVE_LOG_LIMIT = 300
const MAX_STEPS = 2000
const DEFAULT_STEPS = 500
// A scripted policy that sees nothing new for this many steps is going round in circles
const STALL_LIMIT = 60

// ---- what a policy can see ----

const activeEncounter = (map, id) => placed(roomOf(map, id), 'encounters').find(e => !e.defeated) || null
const untakenItems = (map, id, items) => placed(roomOf(map, id), 'items').filter(item => !item.taken && own(items, item.id))
const lootable = (map, id) => placed(roomOf(map, id), 'encounters').find(e => e.defeated && !e.looted) || null
const inventoryKey = (hero) => hero.inventory.map(item => item.id).sort().join(',')

// First step of a shortest walk from `from` to a room matching isTarget; avoided rooms are never entered
// unless they are the target. Returns { target, direction } or null.
const route = (map, from, isTarget, avoid = () => false) => {
  const prev = new Map([[from, null]])
  const queue = [from]
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]
    if (id !== from && isTarget(id)) {
      let step = id
      while (prev.get(step).from !== from) step = prev.get(step).from
      return { target: id, direction: prev.get(step).direction }
    }
    for (const { direction, to } of walkableExits(map, id)) {
      if (prev.has(to) || (avoid(to) && !isTarget(to))) continue
      prev.set(to, { from: id, direction })
      queue.push(to)
    }
  }
  return null
}

const move = (step) => (step ? `move ${step.direction}` : null)

// Fight the room's NPC: light a light source first when it needs one, heal when low, flee when it can't be
// beaten (the room is then avoided until the inventory changes)
const fight = (view) => {
  const encounter = activeEncounter(view.map, view.room)
  if (!encounter) return null
  const { hero } = view
  const data = own(view.assets.encounters, encounter.id)
  const flee = () => {
    view.memory.blocked.set(view.room, inventoryKey(hero))
    return 'flee'
  }
  if (!data) return flee()
  const healing = hero.inventory.find(item => item.effect === 'heal' || item.healing)
  if (hero.hp.current <= hero.hp.max * 0.3 && healing) return `use ${healing.name}`
  if (data.vulnerableToLight && !hero.activeLight) {
    const light = hero.inventory.find(item => item.effect === 'light')
    return light ? `use ${light.name}` : flee()
  }
  return 'attack it'
}

// Resting heals fully and costs nothing but a step, so scripted policies rest whenever hurt and safe
const restIfHurt = ({ hero }) => (hero.hp.current < hero.hp.max ? 'rest' : null)

// Rooms to keep out of: blocked ones (until the inventory changes) and, unless allowed, goals
const avoider = (view, { goals = true } = {}) => (id) =>
  (view.memory.blocked.has(id) && view.memory.blocked.get(id) === inventoryKey(view.hero)) || (goals && view.goals.has(id))

const toGoal = (view) => move(route(view.map, view.room, id => view.goals.has(id), avoider(view, { goals: false })))

// Way out when the plan is blocked: search the rooms that still hold items
const forage = (view) => {
  if (untakenItems(view.map, view.room, view.assets.items).length && !view.hero.exploredAreas?.includes(view.room)) return 'search the room'
  return move(route(view.map, view.room, id => untakenItems(view.map, id, view.assets.items).length > 0, avoider(view)))
}

const POLICY_STEPS = {
  explorer: (view) => fight(view) || restIfHurt(view) ||
    move(route(view.map, view.room, id => !view.visited.has(id), avoider(view))) ||
    toGoal(view) || forage(view),

  completionist: (view) => {
    const corpse = lootable(view.map, view.room)
    return fight(view) ||
      (corpse ? 'loot the body' : null) ||
      (view.hero.exploredAreas?.includes(view.room) ? null : 'search the room') ||
      restIfHurt(view) ||
      move(route(view.map, view.room, id => !view.visited.has(id) || untakenItems(view.map, id, view.assets.items).length > 0 ||
        Boolean(lootable(view.map, id)), avoider(view))) ||
      toGoal(view) || forage(view)
  },

  speedrunner: (view) => fight(view) || restIfHurt(view) || toGoal(view) || forage(view),

  random: (view) => {
    const pick = (options) => options[Math.floor(view.rng() * options.length)]
    if (activeEncounter(view.map, view.room)) return view.rng() < 0.75 ? fight(view) : 'flee'
    const exits = walkableExits(view.map, view.room).map(exit => `move ${exit.direction}`)
    return pick([...exits, 'search the room', ...(view.hero.hp.current < view.hero.hp.max ? ['rest'] : [])])
  }
}

// ---- endings and bookkeeping ----

// Same endings as a real game (services/orchestrator.js)
const endingOf = (map, roomId, hero, changes) => {
  if (hero.hp.current <= 0) return { outcome: 'death', reason: 'Hero died' }
  if (changes.adventureComplete) return { outcome: 'victory', reason: 'Logged out at the exit' }
  const room = roomOf(map, roomId)
  if (room?.type === 'exit') return { outcome: 'victory', reason: `Reached exit ${roomId}` }
  if (room?.type === 'boss' && !activeEncounter(map, roomId)) return { outcome: 'victory', reason: `Defeated the boss in ${roomId}` }
  return null
}

const eventOf = (result, fled) => {
  const changes = result.stateChanges
  const ctx = result.narrationContext
  if (changes.encounterDefeated) return `defeated ${changes.encounterDefeated}`
  if (changes.movedTo) return fled ? 'fled' : 'moved'
  if (ctx.movementBlocked) return 'blocked'
  if (ctx.combat) return ctx.combat.noLightWeapon ? 'no effect (needs light)' : 'combat'
  const gained = (changes.itemsGained || []).map(item => item.name)
  if (gained.length) return `found ${gained.join(', ')}`
  if (ctx.itemUsed && !ctx.itemUsed.noItem) return `used ${ctx.itemUsed.itemName}`
  if (ctx.rest?.success || ctx.autoRest) return 'rested'
  return 'nothing'
}

const stateKey = (map, roomId, hero) => [
  roomId,
  hero.hp.current,
  inventoryKey(hero),
  (hero.exploredAreas || []).length,
  roomIds(map).reduce((n, id) => n + placed(roomOf(map, id), 'encounters').filter(e => e.defeated).length, 0)
].join('|')

const checkOptions = ({ policy, seed, maxSteps }) => {
  if (!POLICIES.includes(policy)) throw new HttpError(400, `policy must be one of ${POLICIES.join(', ')}`)
  if (!Number.isSafeInteger(seed)) throw new HttpError(400, 'seed must be an integer')
  if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > MAX_STEPS) throw new HttpError(400, `maxSteps must be an integer from 1 to ${MAX_STEPS}`)
}

const play = ({ world, policy, seed, maxSteps }) => {
  const map = structuredClone(world.map)
  const assets = { items: {}, encounters: {}, clues: {}, ...structuredClone(world.assets || {}) }
  const start = startOf(map)
  if (!start) throw new HttpError(400, 'World has no start room')
  const analysis = analyzeProgression({ map, assets })

  const hero = createHero(null, assets.items)
  const startHero = structuredClone(hero)
  const state = { hero, currentAreaId: start, lastVisitedAreaId: null, lastEnemyAttack: null, turn: 1, history: [], map }
  const view = {
    map,
    assets,
    hero,
    room: start,
    goals: new Set(goalRoomIds(map)),
    visited: new Map([[start, 1]]),
    memory: { blocked: new Map() },
    rng: createSeededRNG(seed + 1)
  }

  const economy = { xpGained: 0, currency: 0, itemsCollected: 0, itemsUsed: 0, damageTaken: 0, healing: 0, combatRounds: 0, encountersDefeated: 0 }
  const moveLog = []
  const softlocks = []
  const seen = new Set([stateKey(map, start, hero)])
  let repeatedStates = 0
  let stall = 0
  let steps = 0
  let ending = endingOf(map, start, hero, {})

  while (!ending && steps < maxSteps) {
    const step = steps + 1
    const from = state.currentAreaId
    view.room = from
    const action = POLICY_STEPS[policy](view)
    if (!action) {
      softlocks.push({ step, room: from, reason: 'no-way-forward' })
      ending = { outcome: 'softlock', reason: `No way forward from ${from}` }
      break
    }
    steps = step

    const result = engine.processAction(action, state, map, assets)
    const changes = result.stateChanges
    engine.applyStateChanges(hero, changes)
    const to = result.newAreaId || from
    if (to !== from) {
      state.lastVisitedAreaId = from
      state.currentAreaId = to
      view.visited.set(to, (view.visited.get(to) || 0) + 1)
    }
    state.lastEnemyAttack = (result.rolls || []).find(roll => roll.attackName)?.attackName || null
    state.history = [...state.history, { areaId: to, stateChanges: changes }].slice(-3)
    state.turn++

    const gained = changes.itemsGained || []
    economy.currency += (changes.currencyGained?.bits || 0) + gained.filter(i => i.type === 'currency').reduce((n, i) => n + (i.quantity || 1), 0)
    economy.itemsCollected += gained.filter(i => i.type !== 'currency').length
    economy.itemsUsed += (changes.itemsUsed || []).length
    economy.damageTaken += Math.max(0, -(changes.hpChange || 0))
    economy.healing += Math.max(0, changes.hpChange || 0)
    economy.combatRounds += result.narrationContext.combat ? 1 : 0
    economy.encountersDefeated += changes.encounterDefeated ? 1 : 0

    const entry = { step, room: from, action, event: eventOf(result, changes.encounterFled), hp: hero.hp.current }
    if (to !== from) entry.to = to
    if (moveLog.length < MOVE_LOG_LIMIT) moveLog.push(entry)

    const key = stateKey(map, to, hero)
    if (seen.has(key)) {
      repeatedStates++
      stall++
    } else {
      seen.add(key)
      stall = 0
    }

    ending = endingOf(map, to, hero, changes)
    if (!ending && !walkableExits(map, to).length) {
      softlocks.push({ step, room: to, reason: 'no-exits' })
      ending = { outcome: 'softlock', reason: `Room ${to} has no way out` }
    } else if (!ending && policy !== 'random' && stall > STALL_LIMIT) {
      softlocks.push({ step, room: to, reason: 'loop' })
      ending = { outcome: 'softlock', reason: `Nothing new for ${STALL_LIMIT} steps` }
    }
  }
  ending = ending || { outcome: 'max-steps', reason: `Stopped after ${maxSteps} steps` }

  const all = roomIds(map)
  const [mostVisitedRoom, maxRoomVisits] = [...view.visited.entries()].reduce((best, entry) => (entry[1] > best[1] ? entry : best), [null, 0])
  const placedEncounters = all.reduce((n, id) => n + placed(roomOf(map, id), 'encounters').length, 0)

  return {
    policy,
    seed,
    maxSteps,
    outcome: ending.outcome,
    endReason: ending.reason,
    steps,
    stepsToCompletion: ending.outcome === 'victory' ? steps : null,
    rooms: {
      total: all.length,
      reached: view.visited.size,
      unvisited: all.filter(id => !view.visited.has(id)),
      unreachable: analysis.unreachable,
      beyondGoal: analysis.beyondGoal
    },
    softlocks,
    staticSoftlockRooms: analysis.softlockRooms,
    deadEndRequirements: analysis.deadEndRequirements,
    loops: { repeatedStates, maxRoomVisits, mostVisitedRoom },
    economy: {
      ...economy,
      xpGained: hero.xp - startHero.xp,
      finalLevel: hero.level,
      hpEnd: hero.hp.current,
      hpMax: hero.hp.max,
      itemsPlaced: all.reduce((n, id) => n + placed(roomOf(map, id), 'items').length, 0),
      encountersTotal: placedEncounters
    },
    moveLog,
    moveLogTruncated: steps - moveLog.length
  }
}

/**
 * @param {{ world: { map: object, assets: object }, policy: string, seed: number, maxSteps?: number }} options
 * @returns {object} run result (no id or timestamps: same inputs, same result)
 */
const runPlaythrough = ({ world, policy, seed, maxSteps = DEFAULT_STEPS }) => {
  checkOptions({ policy, seed, maxSteps })
  const previous = dice.rng
  dice.seed(seed)
  try {
    return engine.quietly(() => play({ world, policy, seed, maxSteps }))
  } finally {
    dice.rng = previous
  }
}

// ---- comparing two runs ----

const COMPARED = [
  ['outcome', 'Outcome', run => run.outcome],
  ['steps', 'Steps', run => run.steps],
  ['stepsToCompletion', 'Steps to completion', run => run.stepsToCompletion],
  ['roomsReached', 'Rooms reached', run => run.rooms.reached],
  ['roomsTotal', 'Rooms in world', run => run.rooms.total],
  ['unreachable', 'Unreachable rooms', run => run.rooms.unreachable.length],
  ['softlocks', 'Softlocks', run => run.softlocks.length],
  ['deadEnds', 'Dead-end requirements', run => run.deadEndRequirements.length],
  ['repeatedStates', 'Repeated states (loops)', run => run.loops.repeatedStates],
  ['xpGained', 'XP gained', run => run.economy.xpGained],
  ['currency', 'Currency gained', run => run.economy.currency],
  ['itemsCollected', 'Items collected', run => run.economy.itemsCollected],
  ['encountersDefeated', 'NPCs defeated', run => run.economy.encountersDefeated],
  ['damageTaken', 'Damage taken', run => run.economy.damageTaken],
  ['hpEnd', 'HP at the end', run => run.economy.hpEnd]
]

// Rows of { key, label, a, b, delta }; delta is b - a for numbers, null otherwise
const compareRuns = (a, b) => COMPARED.map(([key, label, pick]) => {
  const va = pick(a)
  const vb = pick(b)
  return { key, label, a: va, b: vb, delta: typeof va === 'number' && typeof vb === 'number' ? vb - va : null }
})

module.exports = { runPlaythrough, compareRuns, POLICIES, MOVE_LOG_LIMIT }
