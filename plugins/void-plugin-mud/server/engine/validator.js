/**
 * MUD Game Validator
 * Deterministic rule checks on generated invitations, actions and narration, plus optional
 * LLM checks (mudActionValidator / mudTurnValidator) that run only when their prompt file
 * holds a real prompt rather than a stub.
 */
const { getArea, getExitDirections } = require('./map-helpers')
const { readPrompt, PROMPTS_DIR } = require('../ai/run-stage')

const MIN_LLM_PROMPT_CHARS = 200
const DIRECTIONS = ['north', 'south', 'east', 'west']
const OPPOSITE = { north: 'south', south: 'north', east: 'west', west: 'east' }

// LLM meta-commentary that should never reach a player-facing message
const META_PATTERNS = [
  /I understand (this|that|the)/i,
  /I'll (craft|create|generate|write)/i,
  /Let me/i,
  /\bHere's a/i,
  /\bHere is a/i,
  /Looking at this/i,
  /Based on/i,
  /I've (created|crafted)/i,
  /requires me to/i,
  /I should/i,
  /I need to/i,
  /^```[\s\S]*```$/m
]

const metaCommentaryIssue = (text) => {
  const hits = META_PATTERNS.filter(pattern => pattern.test(text))
  return hits.length
    ? [{ type: 'warning', message: 'Contains meta-commentary', details: hits.map(p => `Contains invalid pattern: ${p}`) }]
    : []
}

const hasWord = (words, text, { wholeWord = false } = {}) =>
  words.some(word => new RegExp(`\\b${word}${wholeWord ? '\\b' : ''}`, 'i').test(text))

const result = (issues) => ({ passed: !issues.some(issue => issue.type === 'error'), issues })

// Invitation reply: an acceptance with some personality
const validateInvitationResponse = (text) => {
  const issues = []
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (hasWord(['no', 'nope', 'nah', 'decline', 'pass', "can't", 'cannot', 'refuse'], text, { wholeWord: true })) {
    issues.push({ type: 'error', message: 'Response appears to decline/reject the invitation' })
  }
  if (text.length < 10 || words.length < 3) {
    issues.push({ type: 'error', message: 'Response needs more personality and voice (at least 10 chars, 3 words)' })
  }
  if (text.length > 280) issues.push({ type: 'error', message: `Too long: ${text.length}/280 characters` })
  issues.push(...metaCommentaryIssue(text))
  return result(issues)
}

const VICTORY_WORDS = ['defeat', 'destroy', 'kill', 'victory', 'triumph', 'vanquish', 'shatter', 'eliminate', 'fall', 'collapse', 'explode', 'die', 'slay', 'dismantle', 'deactivate', 'shutdown', 'terminate', 'crumble', 'dissipate']
const COUNTER_ATTACK_WORDS = ['retaliate', 'counter', 'strikes back', 'attacks back', 'lashes out', 'responds with']
const ACTIVE_ENCOUNTER_WORDS = ['block', 'attack', 'threaten', 'guard', 'enemy', 'creature', 'daemon', 'process', 'entity', 'lurk', 'await', 'patrol', 'danger', 'hostile', 'face', 'confront', 'battle', 'strike', 'hit', 'miss', 'damage', 'fight', 'combat', 'clash', 'spark', 'clang']
const NEGATED_EXIT = ['no exit', 'no path', 'no way', 'not', "can't go", 'cannot go', 'blocked', 'no passage', 'no corridor', 'no route']
const BACKWARD_PHRASES = ['back', 'behind', 'return', 'way you came', 'came from', 'retreat', 'passage back', 'exit back', 'hall back']

// Directions mentioned in the narration that are not exits (negated mentions and the way the player came are allowed)
const invalidExitMentions = (text, exits, incomingDirection) => DIRECTIONS.filter(dir =>
  !exits.includes(dir) &&
  new RegExp(`\\b${dir}\\b`, 'i').test(text) &&
  dir !== incomingDirection?.toLowerCase() &&
  !NEGATED_EXIT.some(prefix => new RegExp(`${prefix} ${dir}`, 'i').test(text)))

// Narration that describes the incoming direction as the way back
const describesWrongWayBack = (text, incomingDirection) => {
  const incoming = incomingDirection.toLowerCase()
  const correct = OPPOSITE[incoming]
  const lower = text.toLowerCase()
  const incomingPattern = new RegExp(`\\b${incoming}\\b`, 'i')
  if (!BACKWARD_PHRASES.some(phrase => lower.includes(phrase))) return false
  if (!incomingPattern.test(text) || new RegExp(`\\b${correct}\\b`, 'i').test(text)) return false
  return BACKWARD_PHRASES.some(phrase => {
    const at = lower.indexOf(phrase)
    return at !== -1 && incomingPattern.test(lower.substring(Math.max(0, at - 50), at + phrase.length + 50))
  })
}

/**
 * Narration rules: no invalid exits, all exits mentioned when exploring, victory + XP when an
 * encounter was defeated, a consistent way back.
 */
const validateNarration = (text, areaId, map, hasActiveEncounter = false, incomingDirection = null, stateChanges = null, options = {}) => {
  if (!getArea(areaId, map.level)) return { passed: false, issues: [{ type: 'error', message: `Area ${areaId} not found in map` }] }
  const issues = []
  const exits = getExitDirections(areaId, map.level).map(dir => dir.toLowerCase())
  const upper = (dirs) => dirs.map(dir => dir.toUpperCase()).join(', ')

  if (stateChanges?.encounterDefeated && stateChanges?.xpGained) {
    const xp = stateChanges.xpGained
    if (!hasWord(VICTORY_WORDS, text)) {
      issues.push({ type: 'error', message: 'Encounter was defeated but narration doesn\'t celebrate victory (must use words like: defeat, destroy, victory, etc.)' })
    }
    const xpMentioned = [`\\b${xp}\\s*(xp|experience|exp)`, `\\b(xp|experience|exp)[:\\s]+${xp}`, `\\bgains?\\s+${xp}`]
      .some(pattern => new RegExp(pattern, 'i').test(text))
    if (!xpMentioned) {
      issues.push({ type: 'error', message: `Encounter was defeated but narration doesn't mention XP gained (${xp} XP)` })
    }
    if (hasWord(COUNTER_ATTACK_WORDS, text)) {
      issues.push({ type: 'error', message: 'Encounter was defeated but narration describes a counter-attack (encounter can\'t attack after being defeated)' })
    }
  }

  const invalid = invalidExitMentions(text, exits, incomingDirection)
  if (invalid.length) {
    issues.push({ type: 'error', message: `Narration mentions invalid exits: ${upper(invalid)}. Valid exits are: ${upper(exits)}` })
  }

  if (hasActiveEncounter) {
    if (!hasWord(ACTIVE_ENCOUNTER_WORDS, text) && !hasWord(VICTORY_WORDS, text)) {
      issues.push({ type: 'warning', message: 'Encounter present but narrative could be more explicit about combat/threat (this is OK if context is clear)' })
    }
  } else {
    const missing = exits.filter(exit => !new RegExp(`\\b${exit}\\b`, 'i').test(text))
    if (missing.length) {
      issues.push({
        type: options.isOpeningNarration ? 'warning' : 'error',
        message: `Narration missing required exits: ${upper(missing)}. Available exits: ${upper(exits)}`
      })
    }
  }

  if (incomingDirection && Object.hasOwn(OPPOSITE, incomingDirection.toLowerCase()) && describesWrongWayBack(text, incomingDirection)) {
    const incoming = incomingDirection.toUpperCase()
    issues.push({
      type: 'error',
      message: `Directional inconsistency: Player moved ${incoming} to get here, so the way back is ${OPPOSITE[incomingDirection.toLowerCase()].toUpperCase()}, not ${incoming}`
    })
  }

  if (text.length < 50) issues.push({ type: 'warning', message: 'Narration seems too short (< 50 chars)' })
  issues.push(...metaCommentaryIssue(text))
  return result(issues)
}

const REST_WORDS = ['rest', 'sleep', 'recover', 'take a rest', 'short rest', 'long rest', 'catch my breath', 'tend wounds']
const MOVE = /\b(?:move|go|walk|head|run|travel|step|proceed|venture|climb|crawl|sneak|retreat|flee)\s+(?:to\s+the\s+|towards?\s+(?:the\s+)?)?(north|south|east|west)\b/i

/**
 * @param {{ runStage: Function, promptsDir?: string }} deps
 */
const createValidator = ({ runStage, promptsDir = PROMPTS_DIR }) => {
  // LLM validation only when the stage prompt is a real prompt, not a stub
  const llmEnabled = async (stage) => (await readPrompt(promptsDir, stage)).trim().length > MIN_LLM_PROMPT_CHARS

  /**
   * Player action: deterministic length, death, rest and movement rules first; the
   * mudActionValidator stage judges intent only when those pass.
   */
  const validatePlayerAction = async (text, areaId, map, hasActiveEncounter = false, heroHP = null) => {
    const exits = getExitDirections(areaId, map.level)
    const issues = []
    if (text.length > 280) issues.push({ type: 'error', message: `Too long: ${text.length}/280 characters` })
    if (text.trim().length < 10) issues.push({ type: 'error', message: 'Action too short or empty' })

    if (heroHP !== null && heroHP <= 0) {
      const lower = text.toLowerCase()
      if (['saving throw', 'death save', 'revive'].some(phrase => lower.includes(phrase))) return { passed: true, issues: [] }
      return {
        passed: false,
        issues: [{ type: 'error', message: 'Player is at 0 HP and can only make a saving throw to revive. Cannot move, attack, or use items while dead.' }]
      }
    }

    issues.push(...metaCommentaryIssue(text))

    if (hasWord(REST_WORDS, text)) {
      return hasActiveEncounter
        ? { passed: false, issues: [{ type: 'error', message: 'Cannot rest while encounter is active - must fight or flee first' }] }
        : { passed: true, issues: [] }
    }

    const direction = text.match(MOVE)?.[1]?.toLowerCase()
    if (direction && !hasActiveEncounter && !exits.includes(direction)) {
      issues.push({
        type: 'error',
        message: `Player tried to move ${direction.toUpperCase()} but only ${exits.map(e => e.toUpperCase()).join(', ') || 'no exits'} are available`
      })
    }

    if (issues.some(issue => issue.type === 'error') || !(await llmEnabled('mudActionValidator'))) return result(issues)

    const verdict = await runStage('mudActionValidator', {
      action: text,
      inCombat: hasActiveEncounter,
      exits: exits.map(e => e.toUpperCase()).join(', ') || 'none'
    }).catch(err => {
      if (err?.status === 502) return { valid: false, issues: ['Failed to validate action (LLM returned invalid format)'] }
      throw err
    })
    if (!verdict.valid) {
      const reasons = Array.isArray(verdict.issues) && verdict.issues.length ? verdict.issues : ['Invalid action for current context']
      issues.push(...reasons.map(message => ({ type: 'error', message: String(message) })))
    }
    return result(issues)
  }

  /**
   * Whole turn (action + narration) through mudTurnValidator: repetition, looting, resting,
   * progression, coherence. Permissive when the stage is a stub or the LLM fails.
   */
  const validateCompleteTurn = async (turn, previousTurns = [], gameState = {}) => {
    if (!(await llmEnabled('mudTurnValidator'))) return { passed: true, issues: [] }
    const verdict = await runStage('mudTurnValidator', {
      playerAction: turn.playerAction,
      narration: turn.narration,
      recentActions: previousTurns.slice(-3).map(t => t.playerAction).join('\n') || 'None - this is an early turn',
      playerHP: gameState.playerHP ?? 'Unknown',
      playerMaxHP: gameState.playerMaxHP ?? 'Unknown',
      currentLocation: gameState.currentLocation || 'Unknown',
      recentCombat: gameState.recentCombat ? 'Yes - enemy just defeated' : 'No',
      lootAvailable: gameState.lootAvailable ? 'Yes' : 'No'
    }).catch(() => null)
    if (!verdict) return { passed: true, issues: [{ type: 'warning', message: 'Turn validator unavailable - skipping validation' }] }

    const type = verdict.valid ? 'warning' : 'error'
    const issues = (Array.isArray(verdict.issues) ? verdict.issues : []).map(message => ({ type, message: String(message) }))
    return { passed: Boolean(verdict.valid), issues }
  }

  // Active (undefeated) encounter in the area; discovery state wins over map metadata
  const hasActiveEncounter = (areaId, map, discoveryState = null) => {
    const encounters = getArea(areaId, map.level)?.metadata?.encounters
    if (!encounters) return false
    const discovered = discoveryState?.encounters && Object.hasOwn(discoveryState.encounters, areaId)
      ? discoveryState.encounters[areaId]
      : null
    return encounters.some(e => !discovered?.find(d => d.id === e.id)?.defeated && !e.defeated)
  }

  return {
    validateInvitationResponse,
    validateNarration,
    validatePlayerAction,
    validateCompleteTurn,
    getExitsFromLevel: getExitDirections,
    hasActiveEncounter
  }
}

module.exports = { createValidator }
