// Test seam for batch world generation, loaded only when VOID_MUD_FAKE_AI=1 (off unless set): an `ai`
// stand-in whose generate() answers the mudWorldDress prompt with a fixed, schema-valid dressing for the
// rooms named in the prompt. It never calls a model; the World Lab page shows a badge while it is on.
const ROOM = /\{"id":"(R\d+)","type":"([a-z]*)"/g

const generate = async (prompt) => {
  const rooms = [...String(prompt).matchAll(ROOM)].map(([, id, type]) => ({ id, type }))
  const quiet = rooms.filter(room => !['start', 'exit', 'boss'].includes(room.type))
  const itemRoom = (quiet[0] || rooms[0]).id
  const npcRoom = (quiet.at(-1) || rooms.at(-1)).id
  return JSON.stringify({
    rooms: rooms.map(({ id }, i) => ({ id, name: `Test Hall ${i + 1}`, description: `A quiet test hall, number ${i + 1}, swept clean.` })),
    items: [{ id: 'test_lantern', name: 'Test Lantern', type: 'light_source', description: 'A lantern used for testing.', room: itemRoom, effect: 'light' }],
    npcs: [{ id: 'test_warden', name: 'Test Warden', description: 'A patient warden made for tests.', room: npcRoom, hp: 6, ac: 8, damage: '1d3', attacks: ['Prod'], xp: 15, loot: ['test_lantern'] }]
  })
}

module.exports = { generate }
