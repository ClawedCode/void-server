// Turn cards: one self-contained 1080x1350 HTML document per turn (narration, character sheet,
// encounter, dice rolls, progressive map, next actions), saved under games/<id>/renders/ and
// rendered to PNG through the core render service. Every user, library or model string is
// escaped; images are data: URIs; theme CSS and the optional theme animation are inlined.
// Turn 1 is the opening card (invitation response + opening narration); the last turn of an
// ended game uses the summary layout.
const fs = require('fs')
const path = require('path')
const actionProcessor = require('../engine/action-processor')
const { renderProgressiveMapSVG } = require('../engine/map-svg-renderer')
const { HttpError, assertSafeId } = require('../lib/json-store')
const { escapeHtml: esc, formatNarration, inlineSafe } = require('../lib/escape-html')
const { mapAtTurn } = require('./game-repository')

const fsp = fs.promises

const CARD = { width: 1080, height: 1350 }
const MAX_SCREENSHOT_DELAY_MS = 15000
const ANIMATION_SCRIPT = /^[A-Za-z0-9_-]{1,80}\.js$/
const AVATAR_URI = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/
const ENDINGS = new Set(['victory', 'death'])
const DIRECTION_NAMES = { north: 'NORTH', south: 'SOUTH', east: 'EAST', west: 'WEST', up: 'UP', down: 'DOWN' }
const ROOM_WORDS = ['room', 'area', 'around', 'supplies', 'shelves', 'shelf', 'floor', 'walls']
const FOE_WORDS = ['body', 'corpse', 'remains', 'bot', 'enemy', 'foe', 'creature', 'monster', 'daemon', 'process']
const SUGGESTION_PREFIXES = ['What do you do?', '- MOVE ', '- EXAMINE ', '- Try ']

const own = (obj, key) => (obj && typeof key === 'string' && Object.hasOwn(obj, key) ? obj[key] : undefined)
const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback)
const percent = (current, max) => Math.max(0, Math.min(100, max > 0 ? (current / max) * 100 : 0))
const signed = (n) => (n >= 0 ? `+${n}` : `${n}`)
const modifier = (stat) => Math.floor((stat - 10) / 2)
const keyedById = (entries) => Object.fromEntries(entries.filter(e => e && typeof e.id === 'string').map(e => [e.id, e]))
const isCurrency = (item) => item?.type === 'currency'

// File contents (text, or a Buffer without encoding); null when the file does not exist
const readOptional = (file, encoding) => fsp.readFile(file, encoding).catch(err => {
  if (err.code === 'ENOENT') return null
  throw err
})
const readText = (file) => readOptional(file, 'utf8')

// Write-then-rename so a card is never served half-written
const writeAtomic = async (file, data) => {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await fsp.writeFile(tmp, data)
  await fsp.rename(tmp, file)
}

const turnNumber = (value) => {
  const n = typeof value === 'string' ? Number(value) : value
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, 'turn must be an integer >= 1')
  return n
}

// Duck-typed: the core render service throws core HttpErrors, not this plugin's class
const renderErrorOf = (err) => (Number.isInteger(err?.status)
  ? err
  : new HttpError(503, `Renderer unavailable: ${String(err?.message).split('\n')[0]}`))

// ===== theme =====

const screenshotDelay = (theme) => {
  const animation = theme.animation
  if (animation?.enabled !== true || animation.screenshotDelay === undefined) return 0
  return Math.min(Math.max(num(animation.screenshotDelay), 0), MAX_SCREENSHOT_DELAY_MS)
}

const isTerminal = (theme) => theme.id === 'terminal'

// ===== state =====

const heroAfter = (turn) => {
  if (turn.heroStateAfter) return turn.heroStateAfter
  if (!turn.heroState) return {}
  const hero = structuredClone(turn.heroState)
  actionProcessor.applyStateChanges(hero, structuredClone(turn.stateChanges || {}))
  return hero
}

// Currency gained over turns 1..n (hero snapshots can lag behind auto-looted currency)
const currencyTotals = (turns) => turns.reduce((totals, turn) => {
  Object.entries(turn.stateChanges?.currencyGained || {}).forEach(([kind, amount]) => {
    totals[kind] = (totals[kind] || 0) + num(amount)
  })
  ;(turn.stateChanges?.itemsGained || []).filter(isCurrency).forEach(item => {
    const kind = String(item.id || '').replace('currency_', '')
    totals[kind] = (totals[kind] || 0) + num(item.quantity, 1)
  })
  return totals
}, { bits: 0 })

const exploredAreas = (turns) => new Set(turns.map(t => t.stateChanges?.exploredArea).filter(Boolean))

const visitedAreas = (map, turns) => {
  const visited = new Set(Object.entries(map.level?.areas || {}).filter(([, area]) => area.type === 'start').map(([id]) => id))
  turns.forEach(t => { if (t.areaId) visited.add(t.areaId) })
  return visited
}

const resolveItemNames = (text, items) => String(text ?? '').replace(/\[\[([a-z_]+)\]\]/g, (match, id) => {
  const name = own(items, id)?.name
  return name ? `[[${name}]]` : match
})

const withoutSuggestions = (text) => text
  .split('\n')
  .filter(line => !SUGGESTION_PREFIXES.some(prefix => line.trim().startsWith(prefix)))
  .join('\n')

const itemEffect = (item) => {
  if (item.effect === 'heal' || item.effect === 'restore_hp') return item.value ? `Restores ${item.value} HP` : 'Restores HP'
  if (item.type === 'weapon') return item.damage ? `Damage: ${item.damage}` : ''
  if (item.type === 'armor') return item.bonus ? `AC +${item.bonus}` : ''
  if (item.type === 'key' || item.type === 'key_item') return 'Key item'
  if (item.type === 'consumable' && item.effect) return String(item.effect).replace(/_/g, ' ')
  if (item.type === 'currency') return 'Currency'
  if (item.type === 'treasure') return 'Valuable'
  if (item.type === 'material') return 'Crafting material'
  if (item.effect === 'light') return 'Light source'
  return ''
}

// ===== sections =====

const itemCards = (itemsGained, items) => {
  if (!itemsGained.length) return ''
  const cards = itemsGained.map(gained => {
    const item = { ...own(items, gained.id), ...gained }
    const name = isCurrency(item) && item.quantity ? `${item.quantity} ${item.name}` : item.name
    const effect = itemEffect(item)
    return `
<div class="mud-item-card">
  <div class="mud-item-icon">${esc(item.emoji || '📦')}</div>
  <div class="mud-item-info">
    <div class="mud-item-name">${esc(name)}</div>
    ${item.description ? `<div class="mud-item-desc">${esc(item.description)}</div>` : ''}
    ${effect ? `<div class="mud-item-effect">${esc(effect)}</div>` : ''}
  </div>
</div>`
  }).join('')
  return `
<div class="mud-items-gained">
  <div class="mud-items-header">ITEMS ACQUIRED</div>
  ${cards}
</div>`
}

const narrationSection = ({ turn, theme, items }) => {
  const changes = turn.stateChanges || {}
  const title = isTerminal(theme) ? `void@mud:~$ cat turn_${turn.turn}.log` : `Turn ${turn.turn}`
  const xp = num(changes.xpGained)
  const hp = num(changes.hpChange)
  const level = num(changes.newLevel)
  const bits = num(changes.currencyGained?.bits)
  const text = withoutSuggestions(resolveItemNames(turn.narration, items))
  return `
<div class="mud-narration">
  ${turn.action ? `<div class="mud-player-action">&gt; ${formatNarration(turn.action)}</div>` : ''}
  <h3>${esc(title)}</h3>
  <div>${formatNarration(text)}</div>
  ${itemCards(Array.isArray(changes.itemsGained) ? changes.itemsGained : [], items)}
  ${bits > 0 ? `<div class="mud-currency-notification">+${bits} 🪙 Bits</div>` : ''}
  ${hp > 0 ? `<div class="mud-hp-notification">+${hp} HP</div>` : ''}
  ${xp > 0 ? `<div class="mud-xp-notification">+${xp} XP</div>` : ''}
  ${changes.levelUp && level > 0 ? `<div class="mud-level-notification">LEVEL ${level}</div>` : ''}
</div>`
}

const deathSaveDots = (count, kind) => [1, 2, 3]
  .map(i => `<span class="mud-save-dot ${count >= i ? `filled ${kind}` : ''}">●</span>`)
  .join('')

const inventoryLine = (item, items) => {
  const full = { ...own(items, item.id), ...item }
  let effect = ''
  if (full.effect === 'restore_hp' || full.effect === 'heal') effect = full.value ? `Recover ${full.value} HP` : 'Recover HP'
  else if (full.type === 'weapon' && full.damage) effect = full.damage
  else if (full.type === 'armor' && full.bonus) effect = `+${full.bonus} AC`
  else if (full.type === 'key' || full.type === 'key_item') effect = 'Key Item'
  else if (full.effect === 'light') effect = 'Light Source'
  return `<div class="mud-inventory-item">${esc(full.emoji || '📦')} ${esc(full.name)}${effect ? ` (${esc(effect)})` : ''}</div>`
}

const characterSheet = ({ hero, currency, avatar, items }) => {
  const current = num(hero.hp?.current)
  const max = num(hero.hp?.max, 1)
  const stats = hero.stats || {}
  const stat = (key) => num(stats[key], 10)
  const weapon = hero.equipment?.weapon
  const armor = hero.equipment?.armor
  const attackBonus = weapon ? (weapon.finesse ? modifier(stat('dexterity')) : modifier(stat('strength'))) + num(weapon.bonus) : 0
  const armorClass = 10 + modifier(stat('dexterity')) + num(armor?.bonus)
  const carried = (Array.isArray(hero.inventory) ? hero.inventory : []).filter(item =>
    !(item.type === 'weapon' && item.id === weapon?.id) &&
    !(item.type === 'armor' && item.id === armor?.id) &&
    !isCurrency(item))
  const statBox = (label, key) => `
    <div class="mud-stat-box">
      <div class="mud-stat-label">${label}</div>
      <div class="mud-stat-value">${stat(key)}<span class="mud-stat-mod">${signed(modifier(stat(key)))}</span></div>
    </div>`

  return `
<div class="mud-character-sheet">
  <div class="mud-char-header">
    <div class="mud-char-identity">
      ${avatar ? `<div class="mud-char-avatar"><img src="${esc(avatar)}" alt="${esc(hero.name)}" /></div>` : ''}
      <h3 class="mud-char-name">${esc(hero.name)}</h3>
    </div>
    <div class="mud-char-info">
      <span class="mud-char-level">Lvl ${num(hero.level, 1)}</span>
      <span class="mud-char-xp">XP ${num(hero.xp)}</span>
      <span class="mud-char-ac">AC ${armorClass}</span>
      ${currency.bits ? `<span class="mud-char-bits">🪙 ${currency.bits}</span>` : ''}
    </div>
  </div>

  <div class="mud-hp-section">
    <div class="mud-hp-label">HP: ${Math.max(0, current)}/${max}</div>
    <div class="mud-hp-bar"><div class="mud-hp-fill" style="width: ${percent(current, max)}%"></div></div>
  </div>
  ${current <= 0 ? `
  <div class="mud-unconscious-section">
    <div class="mud-unconscious-bar">
      <span class="mud-unconscious-icon">💀</span>
      <span class="mud-unconscious-text">UNCONSCIOUS</span>
    </div>
    <div class="mud-death-saves">
      <div class="mud-death-saves-label">DEATH SAVING THROWS</div>
      <div class="mud-death-saves-row"><span class="mud-save-label">Successes:</span><span class="mud-save-dots">${deathSaveDots(num(hero.deathSaves?.successes), 'success')}</span></div>
      <div class="mud-death-saves-row"><span class="mud-save-label">Failures:</span><span class="mud-save-dots">${deathSaveDots(num(hero.deathSaves?.failures), 'failure')}</span></div>
    </div>
  </div>` : ''}

  <div class="mud-stats-grid">
    ${statBox('STR', 'strength')}${statBox('DEX', 'dexterity')}${statBox('CON', 'constitution')}
    ${statBox('INT', 'intelligence')}${statBox('WIS', 'wisdom')}${statBox('CHA', 'charisma')}
  </div>

  <div class="mud-inventory">
    <div class="mud-inventory-label">INVENTORY</div>
    <div class="mud-inventory-item">⚔️ ${weapon ? `${esc(weapon.name)} (${signed(attackBonus)} / ${esc(weapon.damage)})` : 'None'}</div>
    <div class="mud-inventory-item">🛡️ ${armor ? `${esc(armor.name)} (+${num(armor.bonus)} AC)` : 'None'}</div>
    ${carried.map(item => inventoryLine(item, items)).join('')}
  </div>
</div>`
}

// Encounter HP: the turn's own snapshot, else library HP minus damage dealt in that area so far
const encounterCard = ({ turn, turns, area, encounters }) => {
  const placed = area?.metadata?.encounters?.[0]
  const encounter = own(encounters, placed?.id)
  if (!encounter) return ''
  const snapshot = turn.encounter?.hp
  const max = Number.isFinite(snapshot?.max) ? snapshot.max : num(encounter.hp, 1)
  const current = Number.isFinite(snapshot?.current)
    ? snapshot.current
    : Math.max(0, num(encounter.hp) - turns
      .filter(t => t.areaId === turn.areaId)
      .reduce((sum, t) => sum + num(t.stateChanges?.encounterDamage), 0))
  const defeated = current <= 0
  return `
<div class="mud-encounter-card${defeated ? ' mud-encounter-defeated' : ''}">
  <h3>${defeated ? `<span class="mud-encounter-name-defeated">${esc(encounter.name)}</span>` : esc(encounter.name)}</h3>
  <div class="mud-hp-section">
    <div class="mud-hp-label">HP: ${current}/${max}</div>
    <div class="mud-hp-bar"><div class="mud-hp-fill" style="width: ${percent(current, max)}%"></div></div>
  </div>
  ${encounter.description ? `<div class="mud-encounter-desc">${esc(encounter.description)}</div>` : ''}
  ${defeated
    ? '<div class="mud-defeated-banner">☠️ DEFEATED ☠️</div>'
    : `<div class="mud-encounter-stats"><span>AC: ${esc(encounter.ac)}</span><span>DMG: ${esc(encounter.damage)}</span></div>`}
</div>`
}

const attackText = (roll) => {
  if (roll.dice && Array.isArray(roll.rolls)) {
    if (roll.advantage && roll.rolls.length > 1) return `${roll.dice} → (${roll.rolls.join(', ')}) = ${roll.result}`
    return `${roll.dice}${roll.bonus ? `+${roll.bonus}` : ''} = ${roll.result}`
  }
  return roll.formula ? `${roll.formula} = ${roll.result}` : `${roll.result}`
}

const damageText = (roll) => {
  if (!roll) return '0'
  if (roll.dice) return `${roll.dice}${roll.bonus ? `+${roll.bonus}` : ''} = ${roll.result}`
  return roll.formula ? `${roll.formula} = ${roll.result}` : `${roll.result}`
}

const rollLine = (icon, head, tail) => `<div class="mud-dice-roll">${icon} ${esc(head)}\n   └─ ${esc(tail)}</div>`

const diceRolls = (rawRolls) => {
  const rolls = (Array.isArray(rawRolls) ? rawRolls : []).filter(r => r && typeof r === 'object')
  const typeOf = (r) => String(r.type || '')
  const playerAttack = rolls.find(r => typeOf(r) === 'Player Attack')
  const playerDamage = rolls.find(r => typeOf(r) === 'Player Damage')
  const enemyAttack = rolls.find(r => typeOf(r).includes('Attack') && !typeOf(r).includes('Player'))
  const enemyDamage = rolls.find(r => typeOf(r).includes('Damage') && !typeOf(r).includes('Player'))
  const deathSaves = rolls.filter(r => typeOf(r) === 'Death Save')
  const heals = rolls.filter(r => typeOf(r).includes('Heal'))

  const lines = heals.map(heal => rollLine('💾', `${typeOf(heal).replace(' Heal', '')}: ${heal.dice || 'Full Restore'}`,
    `+${heal.result} HP${heal.effect ? ` (${heal.effect})` : ''}`))
  if (playerAttack) {
    const hit = Boolean(playerAttack.success)
    lines.push(rollLine('🎲', `Player: ${attackText(playerAttack)}`, `${hit ? 'HIT' : 'MISS'} → ${hit ? damageText(playerDamage) : '0'} damage`))
  } else if (playerDamage?.autoHit) {
    lines.push(rollLine('⚡', `${playerDamage.weapon || 'Item'}: AUTO-HIT`, `${damageText(playerDamage)} damage`))
  }
  if (enemyAttack) {
    const hit = Boolean(enemyAttack.success)
    lines.push(rollLine('🎲', `${typeOf(enemyAttack).replace(' Attack', '')}: ${attackText(enemyAttack)}`,
      `${hit ? 'HIT' : 'MISS'} → ${hit ? damageText(enemyDamage) : '0'} damage`))
  }
  deathSaves.forEach((save, i) => {
    const note = save.critical ? ' ✨ NAT 20 - REVIVED!' : save.result === 1 ? ' 💀 NAT 1 - 2 FAILURES!' : ''
    lines.push(rollLine('💀', `Death Save ${i + 1}: 1d20 = ${save.result}`, `${save.success ? 'SUCCESS' : 'FAILURE'}${note}`))
  })
  if (!lines.length) return ''
  const combat = playerAttack || playerDamage || enemyAttack
  const header = deathSaves.length && !combat ? 'DEATH SAVES' : 'COMBAT ROLLS'
  return `<div class="mud-dice-rolls"><div class="mud-dice-rolls-header">${header}</div>${lines.join('')}</div>`
}

const mapSection = ({ map, turn, turns, theme, fullMap }) => {
  const explored = exploredAreas(turns)
  const visited = visitedAreas(map, turns)
  const result = renderProgressiveMapSVG(map.level, turn.turn, turn.areaId, {
    cellSize: 40,
    showDoors: true,
    hideLegend: fullMap,
    compact: !fullMap,
    encounterIcon: theme.encounterIcon || '💀',
    visitedAreaIds: visited.size ? visited : null,
    exploredAreas: explored.size ? explored : null,
    hidePlayer: fullMap
  })
  const { svg, legendHtml } = typeof result === 'string' ? { svg: result, legendHtml: '' } : result
  return `
<div class="mud-map-section">
  <div class="mud-map-canvas">
    ${svg}
    ${legendHtml}
  </div>
</div>`
}

// Areas the player knows about at this turn (drives whether exits show names)
const knownAreas = ({ level, turn, hero, currentAreaId, n }) => {
  const known = new Set(Object.entries(level.areas).filter(([, area]) => area.type === 'start').map(([id]) => id))
  if (n > 1 && currentAreaId) known.add(currentAreaId)
  ;(hero.exploredAreas || []).forEach(id => known.add(id))
  Object.entries(level.areas).forEach(([id, area]) => {
    if (area.metadata?.encounters?.some(e => e.defeated) || area.metadata?.items?.some(i => i.taken)) known.add(id)
  })
  ;(turn.discoveryState?.visited || []).forEach(id => known.add(id))
  if (turn.stateChanges?.exploredArea) known.add(turn.stateChanges.exploredArea)
  const navigation = level.navigation || {}
  Object.values(own(navigation, currentAreaId) || {}).forEach(nextId => {
    if (Object.values(own(navigation, nextId) || {}).some(id => known.has(id) && id !== currentAreaId)) known.add(nextId)
  })
  return known
}

// Next moves offered to the player, derived from the map and hero after this turn
const actionsSection = ({ map, turn, turns, hero, items, encounters }) => {
  const level = map.level
  if (!level?.areas) return ''
  if (num(hero.hp?.current) <= 0) {
    return `
<div class="mud-actions">
  <h3>ACTIONS</h3>
  <div class="mud-action-item">• Make a DEATH SAVING THROW (d20)</div>
</div>`
  }

  const n = turn.turn
  const currentAreaId = turn.areaId
  const area = own(level.areas, currentAreaId)
  const changes = turn.stateChanges || {}
  const defeatedNow = changes.encounterDefeated || null
  const firstEncounter = area?.metadata?.encounters?.[0]
  const encounterActive = Boolean(firstEncounter && firstEncounter.defeated !== true && defeatedNow !== firstEncounter.id)
  const bossFight = encounterActive && own(encounters, firstEncounter.id)?.type === 'boss'
  const known = knownAreas({ level, turn, hero, currentAreaId, n })
  const actions = []

  const exits = own(level.navigation, currentAreaId)
  if (exits && !bossFight) {
    Object.entries(exits).forEach(([direction, targetId]) => {
      const target = own(level.areas, targetId)
      if (!target) return
      const discovered = known.has(targetId)
      if (encounterActive && !discovered) return
      const name = discovered ? (target.name || targetId) : '[UNKNOWN]'
      actions.push(`${encounterActive ? 'FLEE' : 'MOVE'} ${DIRECTION_NAMES[direction] || direction.toUpperCase()} to ${name}`)
    })
  }

  const action = String(turn.action || '').toLowerCase()
  const mentionsFoe = FOE_WORDS.some(word => action.includes(word))
  const roomSearch = ROOM_WORDS.some(word => action.includes(word)) || (action.includes('look') && !mentionsFoe)
  const foeLoot = action.includes('loot') && mentionsFoe
  const justSearched = roomSearch || action.includes('search') || action.includes('examine') || (action.includes('loot') && !foeLoot && !mentionsFoe)

  if (area?.metadata) {
    const placedEncounters = area.metadata.encounters || []
    const placedItems = area.metadata.items || []
    const isDefeated = (enc) => enc.defeated === true || defeatedNow === enc.id
    if (encounterActive) {
      placedEncounters.filter(enc => !isDefeated(enc)).forEach(enc => actions.push(`ATTACK ${String(enc.id).replace(/_/g, ' ')}`))
    }
    const lootable = placedEncounters.find(enc => isDefeated(enc) && enc.looted !== true && own(encounters, enc.id)?.leavesCorpse !== false)
    if (lootable && !foeLoot) actions.push('LOOT the fallen enemy')

    const exploredBefore = exploredAreas(turns.filter(t => t.turn < n)).has(currentAreaId)
    if (!encounterActive && placedItems.length && (exploredBefore || justSearched)) {
      const gainedNow = new Set((changes.itemsGained || []).map(i => i.id))
      const fullHp = num(hero.hp?.current) >= num(hero.hp?.max)
      placedItems.filter(item => item.taken !== true && !gainedNow.has(item.id)).forEach(item => {
        const data = own(items, item.id)
        const healing = data?.effect === 'heal' || data?.effect === 'restore_hp'
        if (!(healing && fullHp)) actions.push(`TAKE ${data?.name || String(item.id).replace(/_/g, ' ')}`)
      })
    }

    const autoLooted = ((changes.itemsGained || []).length > 0 || changes.currencyGained) && changes.exploredArea === currentAreaId
    const hiddenItems = placedItems.some(item => !item.taken)
    if (!encounterActive && !exploredBefore && !justSearched && !autoLooted && area.type !== 'exit' && hiddenItems) {
      actions.push('SEARCH the room')
    }
  }

  if (!encounterActive && num(hero.hp?.current) < num(hero.hp?.max)) actions.push('REST to recover HP')
  if (area?.type === 'exit') actions.push('LOG OUT and complete the adventure')
  actions.push('Try something creative')

  return `
<div class="mud-actions">
  <h3>ACTIONS</h3>
  ${actions.map(text => `<div class="mud-action-item">• ${esc(text)}</div>`).join('')}
</div>`
}

// ===== documents =====

const SUMMARY_CSS = `
body.adventure-summary { width: 1080px; height: 1350px; overflow: hidden; margin: 0; padding: 0; }
.mud-summary-container { display: grid; grid-template-rows: auto auto 1fr; height: 100%; padding: 25px 35px; gap: 15px; box-sizing: border-box; }
.mud-summary-header { text-align: center; font-size: 36px; font-weight: bold; padding: 15px 20px; border: 2px solid var(--mud-success); background: var(--mud-success-bg); letter-spacing: 2px; }
.adventure-death .mud-summary-header { border-color: var(--mud-danger); background: var(--mud-danger-bg); }
.mud-summary-columns { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); gap: 15px; min-height: 0; }
.mud-summary-left { display: flex; flex-direction: column; gap: 12px; min-width: 0; overflow: hidden; }
.mud-summary-right { display: flex; flex-direction: column; gap: 12px; }
.mud-summary-left .mud-narration { font-size: 18px; line-height: 1.25; padding: 12px; }
.mud-summary-left .mud-narration h3 { font-size: 16px; margin-bottom: 8px; }
.mud-summary-right .mud-character-sheet { font-size: 14px; padding: 10px; }
.mud-summary-right .mud-character-sheet .mud-char-header { padding: 0 20px; }
.mud-summary-right .mud-character-sheet .mud-char-avatar img { width: 60px; height: 60px; }
.mud-summary-right .mud-character-sheet .mud-char-name { font-size: 16px; }
.mud-summary-right .mud-character-sheet .mud-char-level,
.mud-summary-right .mud-character-sheet .mud-char-xp,
.mud-summary-right .mud-character-sheet .mud-char-ac,
.mud-summary-right .mud-character-sheet .mud-char-bits,
.mud-summary-right .mud-character-sheet .mud-inventory-item { font-size: 14px; }
.mud-summary-map { flex: 1; min-height: 0; }
.mud-summary-map .mud-map-section, .mud-summary-map .mud-map-canvas, .mud-summary-map .mud-map-canvas svg { height: 100%; }
.mud-summary-map .mud-map-canvas svg { width: 100%; }
`

const documentHtml = ({ title, css, bodyClass, body, script = '' }) => `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(title)}</title>
  <style>
${inlineSafe(css, 'style')}
  </style>
</head>
<body class="${esc(bodyClass)}">
${body}${script}
</body>
</html>`

const animationScript = ({ sharedJs, themeJs, delayMs }) => `
  <script>
${inlineSafe(sharedJs, 'script')}
  </script>
  <script>
${inlineSafe(themeJs, 'script')}
  </script>
  <script>
    setTimeout(() => { document.body.classList.add('screenshot-ready') }, ${delayMs || 2000});
  </script>`

const turnDocument = ({ theme, style, sections, n }) => {
  const canvas = style.animation
    ? `<canvas id="theme-animation" width="${CARD.width}" height="${style.animation.canvasHeight}"></canvas>`
    : ''
  return documentHtml({
    title: isTerminal(theme) ? `void@mud:~$ cat turn_${n}.log` : `MUD Turn ${n}`,
    css: style.css,
    bodyClass: `template-${theme.id}`,
    script: style.animation ? animationScript(style.animation) : '',
    body: `  ${canvas}
  <div class="mud-container">
    <div class="mud-left-column">
      ${sections.narration}
      ${sections.map}
    </div>
    <div class="mud-right-column">
      ${sections.character}
      ${sections.encounter}
      ${sections.dice}
      ${sections.actions}
    </div>
  </div>`
  })
}

const summaryDocument = ({ theme, style, sections, outcome, summary }) => {
  const victory = outcome !== 'death'
  const header = !victory ? '☠️ ADVENTURE OVER ☠️' : isTerminal(theme) ? '⌨️ ADVENTURE COMPLETE 🖥️' : '🎉 ADVENTURE COMPLETE 🎉'
  const summaryBlock = victory && summary
    ? `<div class="mud-narration mud-adventure-summary"><h3>ADVENTURE SUMMARY</h3><div>${formatNarration(summary)}</div></div>`
    : ''
  return documentHtml({
    title: `${theme.name || theme.id} - ${victory ? 'Adventure Complete' : 'Adventure Over'}`,
    css: `${style.css}\n\n/* Adventure summary layout */\n${SUMMARY_CSS}`,
    bodyClass: `template-${theme.id} adventure-summary${victory ? '' : ' adventure-death'}`,
    body: `  <div class="mud-summary-container">
    <div class="mud-summary-header">${header}</div>
    <div class="mud-summary-columns">
      <div class="mud-summary-left">
        ${sections.narration}
        ${summaryBlock}
      </div>
      <div class="mud-summary-right">
        ${sections.character}
      </div>
    </div>
    <div class="mud-summary-map">
      ${sections.map}
    </div>
  </div>`
  })
}

/**
 * @param {object} deps
 * @param {object} deps.repo - game repository (load, readMetadata, gameDir)
 * @param {object} deps.content - content service (themes, asset lists)
 * @param {object} deps.players - player service (avatarDataUri)
 * @param {{ themeCssDir: string, themeAnimDir: string }} deps.dirs
 * @param {{ htmlToPng: (html: string, options: object) => Promise<Buffer> }} [deps.render] - core render service; absent = renderer unavailable
 * @param {{ warn: Function }} [deps.log]
 */
const createHtmlGenerator = ({ repo, content, players, dirs, render, log = console }) => {
  const rendersDir = (gameId) => path.join(repo.gameDir(gameId), 'renders')
  const cardFile = (gameId, n, ext) => path.join(rendersDir(gameId), `turn-${turnNumber(n)}.${ext}`)

  const loadTheme = (id) => content.themes.get(id).catch(err => {
    if (err.status === 404) return { id, name: id }
    throw err
  })

  // shared.css + <theme>.css (shared only when the theme has none); animation only when its files exist
  const loadStyle = async (theme) => {
    const themeId = assertSafeId(theme.id, 'theme id')
    const [sharedCss, themeCss] = await Promise.all([
      readText(path.join(dirs.themeCssDir, 'shared.css')),
      readText(path.join(dirs.themeCssDir, `${themeId}.css`))
    ])
    const css = themeCss === null ? (sharedCss || '') : `${sharedCss || ''}\n\n/* Theme: ${themeId} */\n${themeCss}`

    const animation = theme.animation
    const script = typeof animation?.script === 'string' && ANIMATION_SCRIPT.test(animation.script) ? animation.script : null
    if (animation?.enabled !== true || !script) return { css, animation: null }
    const [sharedJs, themeJs] = await Promise.all([
      readText(path.join(dirs.themeAnimDir, 'shared.js')),
      readText(path.join(dirs.themeAnimDir, script))
    ])
    if (sharedJs === null || themeJs === null) return { css, animation: null }
    const canvasHeight = Math.min(Math.max(Math.round(num(animation.canvasHeight, 150)), 1), CARD.height)
    return { css, animation: { sharedJs, themeJs, canvasHeight, delayMs: screenshotDelay(theme) } }
  }

  const loadAvatar = async (playerId) => {
    if (!playerId) return null
    const uri = await players.avatarDataUri(playerId).catch(err => {
      if (err.status === 404) return null
      throw err
    })
    return typeof uri === 'string' && AVATAR_URI.test(uri) ? uri : null
  }

  const loadAssets = async () => {
    const [items, encounters] = await Promise.all([content.list('items'), content.list('encounters')])
    return { items: keyedById(items), encounters: keyedById(encounters) }
  }

  // The card's HTML and the theme it was styled with
  const buildCard = async (gameId, value) => {
    const n = turnNumber(value)
    const game = await repo.load(gameId)
    const turn = game.turns.find(t => t.turn === n)
    if (!turn) throw new HttpError(404, `Turn ${n} not found`)
    const turns = game.turns.filter(t => t.turn <= n)
    const [theme, assets, avatar] = await Promise.all([
      loadTheme(game.metadata.theme),
      loadAssets(),
      loadAvatar(game.metadata.playerPlayerId)
    ])
    const style = await loadStyle(theme)
    const map = mapAtTurn(game, n)
    const hero = heroAfter(turn)
    const isLast = n === game.turns.at(-1)?.turn
    const ended = isLast && (ENDINGS.has(game.metadata.outcome) || turn.stateChanges?.adventureComplete === true)

    const sections = {
      narration: narrationSection({ turn, theme, items: assets.items }),
      character: characterSheet({ hero, currency: currencyTotals(turns), avatar, items: assets.items }),
      map: mapSection({ map, turn, turns, theme, fullMap: ended })
    }
    if (ended) {
      const outcome = game.metadata.outcome === 'death' ? 'death' : 'victory'
      return { theme, html: summaryDocument({ theme, style, sections, outcome, summary: game.metadata.summary }) }
    }
    sections.encounter = encounterCard({ turn, turns, area: own(map.level?.areas, turn.areaId), encounters: assets.encounters })
    sections.dice = diceRolls(turn.rolls)
    sections.actions = actionsSection({ map, turn, turns, hero, items: assets.items, encounters: assets.encounters })
    return { theme, html: turnDocument({ theme, style, sections, n }) }
  }

  const turnHtml = async (gameId, n) => (await buildCard(gameId, n)).html

  const delayFor = async (gameId) => {
    const metadata = await repo.readMetadata(gameId)
    return screenshotDelay(await loadTheme(metadata.theme))
  }

  // PNG of a card; throws HttpError(503) when the renderer is missing or fails
  const toPng = async (html, delayMs) => {
    if (!render?.htmlToPng) throw new HttpError(503, 'Renderer unavailable: render capability not granted')
    return render.htmlToPng(html, { ...CARD, delayMs }).catch(err => { throw renderErrorOf(err) })
  }

  // HTML is always saved; a PNG failure is reported in renderError (the stale PNG is removed first)
  const saveCard = async (gameId, n, { skipPng = null } = {}) => {
    const htmlPath = cardFile(gameId, n, 'html')
    const pngPath = cardFile(gameId, n, 'png')
    const { html, theme } = await buildCard(gameId, n)
    await fsp.mkdir(rendersDir(gameId), { recursive: true })
    await fsp.rm(pngPath, { force: true })
    await writeAtomic(htmlPath, html)
    if (skipPng) return { htmlPath, pngPath: null, renderError: skipPng }
    const { png, err } = await toPng(html, screenshotDelay(theme)).then(buf => ({ png: buf }), failure => ({ err: failure }))
    if (err) {
      log.warn(`Turn card PNG for ${gameId} turn ${n} not rendered: ${err.message}`)
      return { htmlPath, pngPath: null, renderError: String(err.message), renderStatus: err.status }
    }
    await writeAtomic(pngPath, png)
    return { htmlPath, pngPath }
  }

  const saveTurn = async (gameId, n) => {
    const { htmlPath, pngPath, renderError } = await saveCard(gameId, n)
    return renderError ? { htmlPath, pngPath, renderError } : { htmlPath, pngPath }
  }

  // Every turn in order; once the renderer reports itself unavailable, later turns save HTML only
  const saveAll = async (gameId) => {
    const { turnCount } = await repo.readMetadata(gameId)
    const turns = []
    let renderError
    for (let n = 1; n <= turnCount; n++) {
      const result = await saveCard(gameId, n, { skipPng: renderError })
      if (result.renderStatus === 503) renderError = result.renderError
      turns.push({ turn: n, png: Boolean(result.pngPath) })
    }
    return renderError ? { count: turns.length, turns, renderError } : { count: turns.length, turns }
  }

  // Saved cards are served only while their turn still exists
  const assertTurnExists = async (gameId, n) => {
    const { turnCount } = await repo.readMetadata(gameId)
    if (n > turnCount) throw new HttpError(404, `Turn ${n} not found`)
  }

  const notRendered = (n) => new HttpError(404, `Turn ${n} has not been rendered`)

  const readHtml = async (gameId, value) => {
    const n = turnNumber(value)
    await assertTurnExists(gameId, n)
    const html = await readText(cardFile(gameId, n, 'html'))
    if (html === null) throw notRendered(n)
    return html
  }

  const hasPng = async (gameId, value) => Boolean(await fsp.stat(cardFile(gameId, value, 'png')).catch(() => null))

  // The saved PNG, else one rendered now from the saved HTML
  const readPng = async (gameId, value) => {
    const n = turnNumber(value)
    await assertTurnExists(gameId, n)
    const saved = await readOptional(cardFile(gameId, n, 'png'))
    if (saved) return saved
    const html = await readText(cardFile(gameId, n, 'html'))
    if (html === null) throw notRendered(n)
    const png = await toPng(html, await delayFor(gameId))
    await writeAtomic(cardFile(gameId, n, 'png'), png)
    return png
  }

  return { turnHtml, saveTurn, saveAll, readHtml, readPng, hasPng }
}

module.exports = { createHtmlGenerator, CARD }
