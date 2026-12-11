// Static progression analysis of a world under the engine's rules, without playing it:
// - a player walks only north/south/east/west exits (the action parser knows no other direction);
// - an undefeated encounter blocks every exit of its room until it is defeated (fleeing goes back only);
// - an encounter missing from the library can never be defeated, and a light-vulnerable one only with a
//   light source in hand; items can be searched up in any room the player can enter.
// - the game ends on entering an exit room or beating a boss, so rooms only reachable past one are dead content.
// Loot drops are random, so they never count as a way to meet a requirement.
const {
  roomIds, roomOf, own, exitsOf, walkableExits, startOf, placed, goalRoomIds, isLightSource, walk, partition
} = require('./world-model')

/**
 * @param {{ map: object, assets: { items?: object, encounters?: object } }} world
 * @returns {{
 *   start: string|null, reachable: string[], unreachable: string[],
 *   structural: { reachable: string[], unreachable: string[] },
 *   goals: string[], goalReachable: boolean,
 *   gates: { room: string, encounter: string, reason: 'needs-light'|'unknown-encounter' }[],
 *   deadEndRequirements: { room: string, encounter: string, requirement: 'light', sources: string[] }[],
 *   softlockRooms: string[], beyondGoal: string[], lightReachable: boolean
 * }}
 */
const analyzeProgression = ({ map, assets = {} }) => {
  const all = roomIds(map)
  const start = startOf(map)
  const items = assets.items || {}
  const encounters = assets.encounters || {}

  // First encounter in the room the hero cannot defeat, or null when every exit can be opened
  const blockerOf = (id, hasLight) => {
    for (const enc of placed(roomOf(map, id), 'encounters').filter(e => !e.defeated)) {
      const data = own(encounters, enc.id)
      if (!data) return { encounter: enc.id, reason: 'unknown-encounter' }
      if (data.vulnerableToLight && !hasLight) return { encounter: enc.id, reason: 'needs-light' }
    }
    return null
  }
  const holdsLight = (id) => placed(roomOf(map, id), 'items').some(item => isLightSource(own(items, item.id)))

  // Fixpoint: walk with what the hero can carry; picking up light may open more rooms (at most twice)
  let hasLight = false
  let entered = new Set()
  for (;;) {
    const light = hasLight
    entered = walk(start, id => (blockerOf(id, light) ? [] : walkableExits(map, id).map(exit => exit.to)))
    const found = [...entered].some(holdsLight)
    if (found === hasLight) break
    hasLight = found
  }

  const [reachable, unreachable] = partition(all, entered)
  const structuralSet = walk(start, id => exitsOf(map, id).filter(exit => roomOf(map, exit.to)).map(exit => exit.to))
  const [structuralReachable, structuralUnreachable] = partition(all, structuralSet)

  const gates = reachable
    .map(room => ({ room, blocker: blockerOf(room, hasLight) }))
    .filter(({ blocker }) => blocker)
    .map(({ room, blocker }) => ({ room, ...blocker }))
  const lightSources = all.filter(holdsLight)
  const deadEndRequirements = gates
    .filter(gate => gate.reason === 'needs-light')
    .map(({ room, encounter }) => ({ room, encounter, requirement: 'light', sources: lightSources }))

  // Goals that end the game when reached: any exit, or a boss room whose boss can be beaten
  const goals = goalRoomIds(map)
  const finishing = goals.filter(id => entered.has(id) && (roomOf(map, id).type === 'exit' || !blockerOf(id, hasLight)))
  const goalReachable = finishing.length > 0

  // Rooms reachable only by passing through a room that ends the game
  const beforeGoal = walk(start, id => (finishing.includes(id) || blockerOf(id, hasLight) ? [] : walkableExits(map, id).map(exit => exit.to)))
  const beyondGoal = reachable.filter(id => !beforeGoal.has(id))

  // Rooms the player can enter but never leave towards a goal. From a blocked room only a retreat is
  // possible, back through an exit that has a way in from the other side.
  const softlockRooms = []
  if (goalReachable) {
    const canFinish = new Set(finishing)
    const leadsBack = (from, to) => walkableExits(map, to).some(exit => exit.to === from)
    for (let changed = true; changed;) {
      changed = false
      for (const id of reachable.filter(room => !canFinish.has(room))) {
        const blocked = Boolean(blockerOf(id, hasLight))
        if (walkableExits(map, id).some(exit => canFinish.has(exit.to) && (!blocked || leadsBack(id, exit.to)))) {
          canFinish.add(id)
          changed = true
        }
      }
    }
    softlockRooms.push(...reachable.filter(id => !canFinish.has(id)))
  }

  return {
    start,
    reachable,
    unreachable,
    structural: { reachable: structuralReachable, unreachable: structuralUnreachable },
    goals,
    goalReachable,
    gates,
    deadEndRequirements,
    softlockRooms,
    beyondGoal,
    lightReachable: hasLight
  }
}

module.exports = { analyzeProgression }
