const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createValidator } = require('../server/engine/validator')
const { PROMPTS_DIR } = require('../server/ai/run-stage')

const map = {
  level: {
    areas: {
      R1: { id: 'R1', name: 'Entry', metadata: {} },
      R2: { id: 'R2', name: 'Vault', metadata: { encounters: [{ id: 'rat' }] } }
    },
    navigation: { R1: { east: 'R2', secret: 'R9' }, R2: { west: 'R1' } }
  }
}

const spyRunStage = (reply = { valid: true, issues: [] }) => {
  const calls = []
  const runStage = async (stage, vars) => {
    calls.push({ stage, vars })
    return typeof reply === 'function' ? reply() : reply
  }
  return { calls, runStage }
}

const errors = (result) => result.issues.filter(issue => issue.type === 'error').map(issue => issue.message)

test('validator flags move through non-existent exit without LLM', async () => {
  const { calls, runStage } = spyRunStage()
  const validator = createValidator({ runStage, promptsDir: PROMPTS_DIR })
  const result = await validator.validatePlayerAction('move west into the dark hallway', 'R1', map)
  assert.equal(result.passed, false)
  assert.match(errors(result).join(' '), /WEST.*only EAST/)
  assert.equal(calls.length, 0)
})

test('validator uses the LLM stage for exploration actions through a real exit', async () => {
  const { calls, runStage } = spyRunStage({ valid: true, issues: [] })
  const validator = createValidator({ runStage, promptsDir: PROMPTS_DIR })
  const result = await validator.validatePlayerAction('move east toward the humming vault', 'R1', map)
  assert.deepEqual(result, { passed: true, issues: [] })
  assert.equal(calls[0].stage, 'mudActionValidator')
  assert.equal(calls[0].vars.action, 'move east toward the humming vault')
  assert.equal(calls[0].vars.exits, 'EAST')
  assert.equal(calls[0].vars.inCombat, false)
})

test('validator turns LLM issues into errors when the action is invalid', async () => {
  const { runStage } = spyRunStage({ valid: false, issues: ['There is no enemy to attack'] })
  const validator = createValidator({ runStage, promptsDir: PROMPTS_DIR })
  const result = await validator.validatePlayerAction('attack the wall furiously', 'R1', map)
  assert.equal(result.passed, false)
  assert.deepEqual(errors(result), ['There is no enemy to attack'])
})

test('validator treats unparseable LLM output as a failed validation, but propagates provider errors', async () => {
  const badJson = createValidator({
    runStage: async () => { throw Object.assign(new Error('AI returned invalid JSON'), { status: 502 }) },
    promptsDir: PROMPTS_DIR
  })
  const result = await badJson.validatePlayerAction('examine the terminal panel', 'R1', map)
  assert.equal(result.passed, false)
  assert.match(errors(result)[0], /invalid format/)

  const down = createValidator({
    runStage: async () => { throw Object.assign(new Error('AI provider unavailable: down'), { status: 503 }) },
    promptsDir: PROMPTS_DIR
  })
  await assert.rejects(down.validatePlayerAction('examine the terminal panel', 'R1', map), { status: 503 })
})

test('validator skips LLM stages whose prompt file is a trivial stub', async (t) => {
  const promptsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-validator-'))
  t.after(() => fs.rmSync(promptsDir, { recursive: true, force: true }))
  fs.writeFileSync(path.join(promptsDir, 'mudActionValidator.md'), '{{validationPrompt}}')
  fs.writeFileSync(path.join(promptsDir, 'mudTurnValidator.md'), '{{validationPrompt}}\n')
  const { calls, runStage } = spyRunStage()
  const validator = createValidator({ runStage, promptsDir })
  assert.deepEqual(await validator.validatePlayerAction('examine the terminal panel', 'R1', map), { passed: true, issues: [] })
  const turn = await validator.validateCompleteTurn({ playerAction: 'look', narration: 'Dust.' })
  assert.equal(turn.passed, true)
  assert.equal(calls.length, 0)
})

test('validator: combat, rest and death rules are deterministic', async () => {
  const { calls, runStage } = spyRunStage()
  const validator = createValidator({ runStage, promptsDir: PROMPTS_DIR })
  assert.equal((await validator.validatePlayerAction('rest and catch my breath', 'R2', map, true)).passed, false)
  assert.deepEqual(await validator.validatePlayerAction('rest and catch my breath', 'R1', map), { passed: true, issues: [] })
  assert.equal((await validator.validatePlayerAction('swing at the rat with my sword', 'R2', map, false, 0)).passed, false)
  assert.deepEqual(await validator.validatePlayerAction('I make a death save, clinging on', 'R2', map, true, 0), { passed: true, issues: [] })
  assert.equal((await validator.validatePlayerAction('go', 'R1', map)).passed, false)
  assert.equal((await validator.validatePlayerAction('x'.repeat(281), 'R1', map)).passed, false)
  assert.equal(calls.length, 0)
})

test('validator: narration exits, victory and XP checks', () => {
  const validator = createValidator({ runStage: async () => ({}), promptsDir: PROMPTS_DIR })
  const good = validator.validateNarration('Dust drifts through the entry hall. A corridor leads EAST toward a faint hum.', 'R1', map)
  assert.equal(good.passed, true)

  const invalid = validator.validateNarration('Dust drifts through the entry hall. Paths lead EAST and NORTH into the gloom.', 'R1', map)
  assert.match(errors(invalid)[0], /invalid exits: NORTH/)

  const negated = validator.validateNarration('Dust drifts through the entry hall. There is no path north; only EAST remains open.', 'R1', map)
  assert.equal(negated.passed, true)

  const missing = validator.validateNarration('Dust drifts through the entry hall, thick and grey and silent as a tomb.', 'R1', map)
  assert.match(errors(missing)[0], /missing required exits: EAST/)
  const opening = validator.validateNarration('Dust drifts through the entry hall, thick and grey and silent as a tomb.', 'R1', map, false, null, null, { isOpeningNarration: true })
  assert.equal(opening.passed, true)

  const noXp = validator.validateNarration('The rat collapses in a heap, defeated at last. The way WEST is clear.', 'R2', map, true, null, { encounterDefeated: 'rat', xpGained: 50 })
  assert.match(errors(noXp).join(' '), /XP gained \(50 XP\)/)
  const victory = validator.validateNarration('The rat collapses in a heap, defeated at last. +50 XP. The way WEST is clear.', 'R2', map, true, null, { encounterDefeated: 'rat', xpGained: 50 })
  assert.equal(victory.passed, true)

  const unknown = validator.validateNarration('Anything at all goes here.', 'R404', map)
  assert.match(errors(unknown)[0], /Area R404 not found/)
})

test('validator: invitation response must accept with substance', () => {
  const validator = createValidator({ runStage: async () => ({}), promptsDir: PROMPTS_DIR })
  assert.equal(validator.validateInvitationResponse('Count me in, lantern lit and boots laced!').passed, true)
  assert.equal(validator.validateInvitationResponse('Nope, I will pass on this one.').passed, false)
  assert.equal(validator.validateInvitationResponse('ok').passed, false)
  const meta = validator.validateInvitationResponse("Here's a reply: count me in, lantern lit!")
  assert.equal(meta.passed, true)
  assert.equal(meta.issues[0].type, 'warning')
})

test('validator: complete turn maps LLM issues and stays permissive when the LLM fails', async () => {
  const { calls, runStage } = spyRunStage({ valid: false, issues: ['[repetition] Same line as last turn'] })
  const validator = createValidator({ runStage, promptsDir: PROMPTS_DIR })
  const turn = { playerAction: 'look around', narration: 'Dust.' }
  const result = await validator.validateCompleteTurn(turn, [{ playerAction: 'look around' }], { playerHP: 5, playerMaxHP: 10 })
  assert.equal(result.passed, false)
  assert.deepEqual(result.issues, [{ type: 'error', message: '[repetition] Same line as last turn' }])
  assert.equal(calls[0].stage, 'mudTurnValidator')
  assert.equal(calls[0].vars.recentActions, 'look around')
  assert.equal(calls[0].vars.playerHP, 5)

  const warnOnly = createValidator({ runStage: async () => ({ valid: true, issues: ['[progression] A bit slow'] }), promptsDir: PROMPTS_DIR })
  assert.deepEqual(await warnOnly.validateCompleteTurn(turn), { passed: true, issues: [{ type: 'warning', message: '[progression] A bit slow' }] })

  const failing = createValidator({ runStage: async () => { throw new Error('down') }, promptsDir: PROMPTS_DIR })
  const permissive = await failing.validateCompleteTurn(turn)
  assert.equal(permissive.passed, true)
  assert.match(permissive.issues[0].message, /unavailable/)
})

test('validator: hasActiveEncounter prefers discovery state over map metadata', () => {
  const validator = createValidator({ runStage: async () => ({}), promptsDir: PROMPTS_DIR })
  assert.equal(validator.hasActiveEncounter('R2', map), true)
  assert.equal(validator.hasActiveEncounter('R2', map, { encounters: { R2: [{ id: 'rat', defeated: true }] } }), false)
  assert.equal(validator.hasActiveEncounter('R1', map), false)
  assert.deepEqual(validator.getExitsFromLevel('R1', map.level), ['east'])
})
