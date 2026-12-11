/**
 * MUD Action Processor
 * Processes player actions and updates game state
 */

const diceRoller = require('./dice');
const { getArea, getDestination, getExits } = require('./map-helpers');

// Engine logs; quietly() silences them while a headless run (a balance play-through) drives the engine
let quietDepth = 0;
const log = (...args) => {
  if (!quietDepth) console.log(...args);
};

class ActionProcessor {
  /**
   * Run fn with the engine's logs silenced; returns fn's result
   * @param {Function} fn - synchronous work that drives the engine
   */
  quietly(fn) {
    quietDepth++;
    try {
      return fn();
    } finally {
      quietDepth--;
    }
  }

  /**
   * Process a player action
   * @param {string} action - Player action text
   * @param {object} gameState - Current game state (expects currentAreaId)
   * @param {object} map - Game map
   * @param {object} assets - Game assets (encounters, items, locations)
   * @returns {object} - { stateChanges, rolls, newAreaId, narrationContext }
   */
  processAction(action, gameState, map, assets) {
    const actionLower = action.toLowerCase().trim();
    const stateChanges = {
      hpChange: 0,
      xpGained: 0,
      levelUp: false,
      itemsGained: [],
      itemsUsed: [],
      encounterDefeated: null,
      encounterFled: false,
      movedTo: null
    };
    const rolls = [];
    let newAreaId = gameState.currentAreaId;
    const narrationContext = {};

    // Check if hero is dead (HP <= 0)
    const isDead = gameState.hero.hp.current <= 0;

    // Parse action type
    if (isDead && (actionLower.includes('saving throw') || actionLower.includes('revive') || actionLower.includes('death save'))) {
      // Process saving throw
      const saveResult = this.processSavingThrow(gameState);
      Object.assign(stateChanges, saveResult.stateChanges);
      rolls.push(...saveResult.rolls);
      narrationContext.savingThrow = saveResult.context;
    } else if (isDead) {
      // Hero is dead and tried to do something other than saving throw
      narrationContext.deadActionRejected = true;
      narrationContext.attemptedAction = action;
    } else if (actionLower.includes('move ') || actionLower.includes('go ')) {
      const direction = this.parseDirection(actionLower);
      const moveResult = this.processMovement(direction, gameState, map);

      if (moveResult.success) {
        newAreaId = moveResult.newAreaId;
        stateChanges.movedTo = moveResult.newAreaId;
        narrationContext.direction = direction;
        const newArea = getArea(newAreaId, map.level);
        narrationContext.newLocationName = newArea?.name;

        // Auto-loot treasure rooms
        if (newArea?.metadata?.features?.isTreasureArea && newArea?.metadata?.items?.length > 0) {
          const treasureResult = this.autoLootTreasureRoom(newAreaId, gameState, map, assets);
          if (treasureResult.itemsGained.length > 0 || Object.keys(treasureResult.currencyGained).length > 0) {
            stateChanges.itemsGained = treasureResult.itemsGained;
            stateChanges.currencyGained = treasureResult.currencyGained;
            stateChanges.exploredArea = newAreaId; // Mark treasure room as explored
            const lootNames = [...treasureResult.itemsGained.map(i => i.name)];
            if (treasureResult.currencyGained.bits) {
              lootNames.push(`${treasureResult.currencyGained.bits} Bits`);
            }
            narrationContext.treasureAutoLooted = lootNames;
            log(`   💎 Auto-looted treasure room: ${lootNames.join(', ')}`);
          }
        }
      } else {
        narrationContext.movementBlocked = true;
        narrationContext.reason = moveResult.reason;
      }
    } else if (actionLower.includes('flee') || actionLower.includes('retreat') || actionLower.includes('escape')) {
      // Fleeing mechanics - try to escape back the way they came (only for explicit flee/retreat/escape)
      const fleeResult = this.processFlee(action, gameState, map);
      if (fleeResult.success) {
        newAreaId = fleeResult.newAreaId;
        stateChanges.movedTo = fleeResult.newAreaId;
        stateChanges.encounterFled = true;
        narrationContext.fled = true;
        narrationContext.direction = fleeResult.direction;
        const newArea = getArea(newAreaId, map.level);
        narrationContext.newLocationName = newArea?.name;
      } else {
        // If flee failed because no encounter, treat "run" as movement
        if (actionLower.includes('run')) {
          const direction = this.parseDirection(actionLower);
          if (direction) {
            const moveResult = this.processMovement(direction, gameState, map);
            if (moveResult.success) {
              newAreaId = moveResult.newAreaId;
              stateChanges.movedTo = moveResult.newAreaId;
              narrationContext.direction = direction;
              const newArea = getArea(newAreaId, map.level);
              narrationContext.newLocationName = newArea?.name;
            }
          }
        } else {
          narrationContext.fleeFailed = true;
          narrationContext.reason = fleeResult.reason;
        }
      }
    } else if (actionLower.includes('run ') || actionLower.includes('run through') || actionLower.includes('run to')) {
      // Running without flee context - treat as fast movement
      const direction = this.parseDirection(actionLower);
      if (direction) {
        const moveResult = this.processMovement(direction, gameState, map);
        if (moveResult.success) {
          newAreaId = moveResult.newAreaId;
          stateChanges.movedTo = moveResult.newAreaId;
          narrationContext.direction = direction;
          const newArea = getArea(newAreaId, map.level);
          narrationContext.newLocationName = newArea?.name;

          // Auto-loot treasure rooms
          if (newArea?.metadata?.features?.isTreasureArea && newArea?.metadata?.items?.length > 0) {
            const treasureResult = this.autoLootTreasureRoom(newAreaId, gameState, map, assets);
            if (treasureResult.itemsGained.length > 0 || Object.keys(treasureResult.currencyGained).length > 0) {
              stateChanges.itemsGained = treasureResult.itemsGained;
              stateChanges.currencyGained = treasureResult.currencyGained;
              stateChanges.exploredArea = newAreaId; // Mark treasure room as explored
              const lootNames = [...treasureResult.itemsGained.map(i => i.name)];
              if (treasureResult.currencyGained.bits) {
                lootNames.push(`${treasureResult.currencyGained.bits} Bits`);
              }
              narrationContext.treasureAutoLooted = lootNames;
              log(`   💎 Auto-looted treasure room: ${lootNames.join(', ')}`);
            }
          }
        } else {
          narrationContext.movementBlocked = true;
          narrationContext.reason = moveResult.reason;
        }
      }
    } else if (this.isAttackAction(actionLower)) {
      const combatResult = this.processCombat(action, gameState, map, assets);
      Object.assign(stateChanges, combatResult.stateChanges);
      rolls.push(...combatResult.rolls);
      narrationContext.combat = combatResult.context;
    } else if (actionLower.startsWith('use ') || actionLower.startsWith('drink ') || actionLower.startsWith('eat ')) {
      const itemResult = this.processItemUse(action, gameState);
      Object.assign(stateChanges, itemResult.stateChanges);
      narrationContext.itemUsed = itemResult.context;
    } else if (actionLower.includes('take ') || actionLower.includes('pick up') || actionLower.includes('grab ') || actionLower.includes("i'll take")) {
      // Explicitly taking items from the room
      const takeResult = this.processTakeItem(action, gameState, map, assets);
      Object.assign(stateChanges, takeResult.stateChanges);
      narrationContext.itemTaken = takeResult.context;

      // Check if action also includes movement (e.g., "take X and run east")
      if (actionLower.includes(' and ') || actionLower.includes(' then ')) {
        const direction = this.parseDirection(actionLower);
        if (direction) {
          const moveResult = this.processMovement(direction, gameState, map);
          if (moveResult.success) {
            newAreaId = moveResult.newAreaId;
            stateChanges.movedTo = moveResult.newAreaId;
            narrationContext.direction = direction;
            const newArea = getArea(newAreaId, map.level);
            narrationContext.newLocationName = newArea?.name;
          }
        }
      }
    } else if (actionLower.includes('look') || actionLower.includes('search') || actionLower.includes('loot') || actionLower.includes('examine')) {
      // Determine if player wants to loot a defeated encounter or search the room
      const currentArea = getArea(gameState.currentAreaId, map.level);
      const encounterKeywords = ['body', 'corpse', 'remains', 'bot', 'enemy', 'foe', 'creature', 'monster', 'daemon', 'process', 'it'];
      const roomKeywords = ['room', 'area', 'around', 'supplies', 'shelves', 'shelf', 'floor', 'walls'];

      const wantsEncounterLoot = actionLower.includes('loot') && encounterKeywords.some(k => actionLower.includes(k));
      const wantsRoomSearch = roomKeywords.some(k => actionLower.includes(k)) ||
        (actionLower.includes('look') && !encounterKeywords.some(k => actionLower.includes(k)));

      // Find defeated but unlooted encounter in current area
      const defeatedEncounter = currentArea?.metadata?.encounters?.find(e => e.defeated && !e.looted);

      // If player says "loot" without specifying, prefer encounter loot if available
      const isGenericLoot = actionLower.includes('loot') && !wantsRoomSearch && !wantsEncounterLoot;
      const shouldLootEncounter = (wantsEncounterLoot || isGenericLoot) && defeatedEncounter;

      if (shouldLootEncounter) {
        // LOOT ENCOUNTER - give encounter drops (currency + items from encounter's loot table)
        narrationContext.observation = true;
        narrationContext.lootingEncounter = true;

        const encounterData = assets.encounters[defeatedEncounter.id];

        // Check if this encounter leaves a corpse to loot
        // Digital/ethereal enemies (leavesCorpse: false) dissolve and don't drop loot
        const leavesCorpse = encounterData?.leavesCorpse !== false; // Default to true for backward compatibility

        if (!leavesCorpse) {
          // No corpse to loot - enemy dissolved/dissipated
          narrationContext.noCorpseToLoot = true;
          narrationContext.lootingEncounter = false;
          defeatedEncounter.looted = true; // Mark as looted so it doesn't show again
          defeatedEncounter.lootedOnTurn = gameState.turn;
          log(`   👻 ${encounterData?.name || defeatedEncounter.id} left no corpse to loot`);
        } else {
          // Has corpse, give loot drops
          if (encounterData?.loot) {
            // Currency drop
            if (encounterData.loot.currency) {
              const currencyLoot = encounterData.loot.currency;
              const amount = Math.floor(diceRoller.random() * (currencyLoot.max - currencyLoot.min + 1)) + currencyLoot.min;
              const currencyItem = assets.items[currencyLoot.id];
              if (currencyItem) {
                stateChanges.itemsGained.push({
                  id: currencyItem.id,
                  name: currencyItem.name,
                  type: 'currency',
                  quantity: amount,
                  description: currencyItem.description,
                  emoji: currencyItem.emoji
                });
                log(`   💰 Looted from encounter: ${amount} ${currencyItem.name}`);
              }
            }

            // Item drops (random one from loot table)
            if (encounterData.loot.items && encounterData.loot.items.length > 0) {
              const lootItemId = encounterData.loot.items[Math.floor(diceRoller.random() * encounterData.loot.items.length)];
              const lootItem = assets.items[lootItemId];
              if (lootItem) {
                stateChanges.itemsGained.push({
                  id: lootItem.id,
                  name: lootItem.name,
                  type: lootItem.type,
                  description: lootItem.description,
                  emoji: lootItem.emoji
                });
                log(`   📦 Looted from encounter: ${lootItem.name}`);
              }
            }
          }

          // Mark encounter as looted
          defeatedEncounter.looted = true;
          defeatedEncounter.lootedOnTurn = gameState.turn;
          narrationContext.lootedEncounterName = encounterData?.name || 'the fallen foe';
          log(`   ☠️  Looted encounter: ${defeatedEncounter.id}`);
        }

      } else if (wantsEncounterLoot && !defeatedEncounter) {
        // Player wants to loot encounter but none available
        narrationContext.observation = true;
        narrationContext.noEncounterToLoot = true;
        log(`   🔍 No defeated encounter to loot in this area`);

      } else {
        // SEARCH ROOM - give room items
        const alreadyExplored = gameState.hero.exploredAreas?.includes(gameState.currentAreaId);

        if (alreadyExplored) {
          // Area already searched - nothing new to find
          narrationContext.observation = true;
          narrationContext.alreadyExplored = true;
          log(`   🔍 Area ${gameState.currentAreaId} already explored - no new items`);
        } else {
          // General observation actions - mark room as explored
          narrationContext.observation = true;
          narrationContext.exploredRoom = true;
          // Mark current area as explored in state changes
          stateChanges.exploredArea = gameState.currentAreaId;

          // AUTO-LOOT: Automatically take items in the current area
          if (currentArea?.metadata?.items) {
            const availableItems = currentArea.metadata.items.filter(item => !item.taken);
            if (availableItems.length > 0) {
              // Load item data from assets
              availableItems.forEach(itemMeta => {
                const itemData = assets.items[itemMeta.id];
                if (itemData) {
                  stateChanges.itemsGained.push({
                    id: itemData.id,
                    name: itemData.name,
                    type: itemData.type,
                    description: itemData.description,
                    healing: itemData.healing,
                    effect: itemData.effect,
                    emoji: itemData.emoji
                  });
                  itemMeta.taken = true;
                  log(`   📦 Found in room: ${itemData.name}`);
                }
              });
            }
          }
        }
      }

      // SMART POST-COMBAT RECOVERY: If player recently defeated an encounter in this area and has low HP,
      // OR if player explicitly mentions rest in their action, automatically include rest recovery
      const hpPercent = (gameState.hero.hp.current / gameState.hero.hp.max) * 100;
      const explicitlyWantsRest = actionLower.includes('rest') || actionLower.includes('recover') || actionLower.includes('sleep');

      // Check last 3 turns for recent combat victory in current area
      let recentVictoryInArea = false;
      if (gameState.history && gameState.history.length > 0) {
        const recentTurns = gameState.history.slice(-3);
        recentVictoryInArea = recentTurns.some(turn =>
          turn?.areaId === gameState.currentAreaId && turn?.stateChanges?.encounterDefeated
        );
      }

      // Apply auto-rest if: (recent victory AND low HP) OR (player explicitly wants rest)
      const shouldAutoRest = gameState.hero.hp.current < gameState.hero.hp.max && (
        (recentVictoryInArea && hpPercent < 50) || explicitlyWantsRest
      );

      if (shouldAutoRest) {
        // Apply rest recovery automatically (full heal)
        const restoreAmount = gameState.hero.hp.max - gameState.hero.hp.current;
        stateChanges.hpChange = restoreAmount;
        narrationContext.autoRest = {
          hpBefore: gameState.hero.hp.current,
          hpAfter: gameState.hero.hp.max,
          restoreAmount
        };
        log(`   💤 Auto-rest during look: ${narrationContext.autoRest.hpBefore} → ${narrationContext.autoRest.hpAfter} HP (+${restoreAmount})`);
      }
    } else if (actionLower.startsWith('inspect ') || actionLower.startsWith('examine ') || actionLower.startsWith('look at ') || actionLower.startsWith('check ')) {
      // Clue inspection actions
      const clueResult = this.processClueInspection(action, gameState, map);
      if (clueResult.clueRevealed) {
        narrationContext.clueRevealed = clueResult.clueRevealed;
      } else {
        narrationContext.observation = true;
      }
    } else if (actionLower.includes('rest') || actionLower.includes('sleep') || actionLower.includes('recover') || actionLower.includes('take a rest') || actionLower.includes('short rest')) {
      const restResult = this.processRest(action, gameState, map);
      Object.assign(stateChanges, restResult.stateChanges);
      narrationContext.rest = restResult.context;
    } else if (actionLower.includes('log out') || actionLower.includes('logout') || actionLower.includes('exit') || actionLower.includes('leave') || actionLower.includes('complete')) {
      // Player is logging out / ending the adventure
      const currentArea = getArea(gameState.currentAreaId, map.level);
      if (currentArea?.type === 'exit') {
        stateChanges.adventureComplete = true;
        narrationContext.logout = true;
      }
    }

    return {
      stateChanges,
      rolls,
      newAreaId,
      narrationContext,
      clueRevealed: narrationContext.clueRevealed || null
    };
  }

  /**
   * Parse direction from action text
   */
  parseDirection(action) {
    if (action.includes('north')) return 'north';
    if (action.includes('south')) return 'south';
    if (action.includes('east')) return 'east';
    if (action.includes('west')) return 'west';
    return null;
  }

  /**
   * Check if action is an attack
   * Detects explicit attack commands and combat-related verbs
   */
  isAttackAction(actionLower) {
    // Explicit attack keyword
    if (actionLower.startsWith('attack ') || actionLower.includes(' attack')) {
      return true;
    }

    // Combat verbs commonly used by LLM to describe attacks
    const attackVerbs = [
      'strike', 'slash', 'stab', 'smash', 'bash', 'hit', 'punch', 'kick',
      'swing', 'thrust', 'jab', 'slice', 'cleave', 'hack', 'lunge',
      'hurl', 'throw', 'shoot', 'fire', 'blast', 'cast',
      'fight', 'combat', 'engage', 'assault', 'charge'
    ];

    // Check if action contains any attack verb
    for (const verb of attackVerbs) {
      if (actionLower.includes(verb)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Process movement action using level-based navigation
   */
  processMovement(direction, gameState, map) {
    if (!direction) {
      return { success: false, reason: 'No valid direction specified' };
    }

    if (!map.level || !map.level.navigation) {
      return { success: false, reason: 'Map data missing navigation graph' };
    }

    const currentAreaId = gameState.currentAreaId;

    // CRITICAL: Check if there's an active encounter blocking movement
    const currentArea = getArea(currentAreaId, map.level);
    if (currentArea?.metadata?.encounters) {
      log(`   🔍 Checking encounters in ${currentAreaId}:`, JSON.stringify(currentArea.metadata.encounters, null, 2));
      const activeEncounter = currentArea.metadata.encounters.find(e => !e.defeated);
      if (activeEncounter) {
        log(`   ⚠️  Active encounter blocks movement:`, activeEncounter.name);
        // Encounter blocks all movement - player must use FLEE command to escape
        return {
          success: false,
          reason: 'An encounter blocks your path! You must fight or FLEE to retreat.',
          encounterBlocking: true
        };
      }
      log(`   ✅ No active encounters, movement allowed`);
    }

    const destinationAreaId = getDestination(currentAreaId, direction, map.level);

    if (!destinationAreaId) {
      return { success: false, reason: `No exit to the ${direction}` };
    }

    const destinationArea = getArea(destinationAreaId, map.level);
    if (!destinationArea) {
      return { success: false, reason: 'Destination area not found in map' };
    }

    return {
      success: true,
      newAreaId: destinationAreaId,
      corridorTraversed: true
    };
  }

  /**
   * Process flee/retreat action
   * Player can escape encounters by moving back to the previous area
   */
  processFlee(action, gameState, map) {
    const currentAreaId = gameState.currentAreaId;
    const lastVisitedAreaId = gameState.lastVisitedAreaId;

    // Check if there's an active encounter
    const currentArea = getArea(currentAreaId, map.level);
    const hasEncounter = currentArea?.metadata?.encounters?.some(e => !e.defeated);

    if (!hasEncounter) {
      return { success: false, reason: 'There is nothing to flee from here.' };
    }

    // Try to flee back to last visited area
    if (lastVisitedAreaId) {
      // Find direction to last area
      const navigation = map.level.navigation[currentAreaId];
      if (navigation) {
        for (const [direction, areaId] of Object.entries(navigation)) {
          if (areaId === lastVisitedAreaId) {
            return {
              success: true,
              newAreaId: lastVisitedAreaId,
              direction: direction
            };
          }
        }
      }
    }

    // Fallback: flee to any adjacent room
    const navigation = map.level.navigation[currentAreaId];
    if (navigation) {
      const directions = Object.keys(navigation);
      if (directions.length > 0) {
        const direction = directions[0]; // Just pick first available
        return {
          success: true,
          newAreaId: navigation[direction],
          direction: direction
        };
      }
    }

    return { success: false, reason: 'There is nowhere to flee to!' };
  }

  /**
   * Process combat action
   */
  processCombat(action, gameState, map, assets) {
    const stateChanges = {
      hpChange: 0,
      xpGained: 0,
      encounterDefeated: null,
      encounterDamage: 0,
      itemsUsed: []
    };
    const rolls = [];
    const context = {};

    // Get current area's encounter from metadata.encounters
    const currentArea = getArea(gameState.currentAreaId, map.level);
    const areaEncounters = currentArea?.metadata?.encounters;

    if (!areaEncounters || areaEncounters.length === 0) {
      context.noTarget = true;
      return { stateChanges, rolls, context };
    }

    // Find first undefeated encounter
    const encounterMeta = areaEncounters.find(e => !e.defeated);
    if (!encounterMeta) {
      context.noTarget = true;
      return { stateChanges, rolls, context };
    }

    // Load encounter data from assets
    const encounter = assets.encounters[encounterMeta.id];
    if (!encounter) {
      context.noTarget = true;
      return { stateChanges, rolls, context };
    }

    // Check if enemy is light-vulnerable and player has appropriate weapon
    if (encounter.vulnerableToLight) {
      const equippedWeaponId = gameState.hero.equipment?.weapon?.id;
      const weaponData = assets.items?.[equippedWeaponId];
      const hasLightWeapon = weaponData?.bonusVsGrue > 0 ||
                             weaponData?.effect === 'light_damage' ||
                             weaponData?.providesLight ||
                             gameState.hero.activeLight;

      if (!hasLightWeapon) {
        context.noLightWeapon = true;
        context.lightVulnerableEnemy = encounter.name;
        context.encounterName = encounter.name;
        log(`   🌑 Cannot damage ${encounter.name} without a light weapon!`);
        return { stateChanges, rolls, context };
      }
    }

    // Initialize currentHP if not set (first combat round)
    if (encounterMeta.currentHP === undefined || encounterMeta.currentHP === null) {
      encounterMeta.currentHP = encounter.hp;
    }

    context.encounterCurrentHP = encounterMeta.currentHP;
    context.encounterMaxHP = encounter.hp;

    // Player attacks enemy WITH ADVANTAGE (roll 2d20, take higher)
    const playerBonus = Math.floor(((gameState.hero.stats?.strength || 10) - 10) / 2); // STR modifier
    const playerAttackRoll = diceRoller.rollAttack(playerBonus, encounter.ac || 12, true); // advantage = true
    rolls.push({
      type: 'Player Attack',
      result: playerAttackRoll.total,
      success: playerAttackRoll.hit,
      target: `AC ${encounter.ac}`,
      advantage: true,
      // Structured dice data
      dice: playerAttackRoll.advantage ? '2d20' : '1d20',
      rolls: playerAttackRoll.advantageRolls || [playerAttackRoll.roll],
      bonus: playerBonus,
      selectedRoll: playerAttackRoll.roll
    });

    const advLog = playerAttackRoll.advantage ? ` [ADV: ${playerAttackRoll.advantageRolls.join('/')}→${playerAttackRoll.roll}]` : '';
    log(`🎲 PLAYER attacks ${encounter.name}: Roll ${playerAttackRoll.roll}+${playerBonus}=${playerAttackRoll.total}${advLog} vs AC ${encounter.ac} → ${playerAttackRoll.hit ? 'HIT' : 'MISS'}`);

    if (playerAttackRoll.hit) {
      const weaponDamage = gameState.hero.equipment?.weapon?.damage || '1d4';
      const damageRoll = diceRoller.rollDamage(weaponDamage, playerAttackRoll.critical);
      // damageRoll.damage already includes the weapon modifier, just add STR bonus

      // Check for bonusVsCorrupted - applies to enemies with "corrupted" in their ID or name
      const equippedWeaponId = gameState.hero.equipment?.weapon?.id;
      const weaponData = assets.items?.[equippedWeaponId];
      let corruptedBonus = 0;
      if (weaponData?.bonusVsCorrupted) {
        const isCorrupted = encounter.id?.includes('corrupted') ||
                           encounter.name?.toLowerCase().includes('corrupted') ||
                           encounter.id?.includes('virus') ||
                           encounter.name?.toLowerCase().includes('virus');
        if (isCorrupted) {
          corruptedBonus = weaponData.bonusVsCorrupted;
          log(`   🔧 Debug Tool bonus vs corrupted: +${corruptedBonus}`);
        }
      }

      // Check for bonusVsGrue - applies to light-vulnerable enemies (grues, void creatures)
      let grueBonus = 0;
      if (weaponData?.bonusVsGrue) {
        const isLightVulnerable = encounter.vulnerableToLight === true ||
                                  ['grue', 'grue_spawn', 'grue_queen', 'void_wraith'].includes(encounter.id);
        if (isLightVulnerable) {
          grueBonus = weaponData.bonusVsGrue;
          log(`   ☀️ Light weapon bonus vs grue: +${grueBonus}`);
        }
      }

      const totalDamage = damageRoll.damage + playerBonus + corruptedBonus + grueBonus;
      // Extract base dice without modifier for display (e.g., "1d6+1" -> "1d6")
      const baseDice = weaponDamage.replace(/[+-]\d+$/, '');
      const totalBonus = damageRoll.modifier + playerBonus + corruptedBonus + grueBonus; // weapon modifier + STR + special bonuses
      rolls.push({
        type: 'Player Damage',
        result: totalDamage,
        // Structured dice data - store base dice and total bonus separately
        dice: baseDice,
        rolls: damageRoll.rolls,
        bonus: totalBonus,
        critical: damageRoll.critical,
        corruptedBonus: corruptedBonus > 0 ? corruptedBonus : undefined,
        grueBonus: grueBonus > 0 ? grueBonus : undefined
      });

      context.playerHit = true;
      context.playerDamage = totalDamage;
      stateChanges.encounterDamage = totalDamage;

      // Check if equipped weapon is single-use and consume it
      const equippedWeapon = gameState.hero.equipment?.weapon;
      if (equippedWeapon) {
        const weaponAsset = assets.items?.[equippedWeapon.id];
        if (weaponAsset?.singleUse) {
          stateChanges.itemsUsed.push({ id: equippedWeapon.id, name: equippedWeapon.name });
          context.weaponConsumed = true;
          context.weaponConsumedName = equippedWeapon.name;
          context.weaponConsumedMessage = weaponAsset.onUseMessage || `The ${equippedWeapon.name} is destroyed after use.`;
          log(`   ⚡ Single-use weapon ${equippedWeapon.name} consumed!`);
        }
      }

      // Reduce encounter HP
      encounterMeta.currentHP = Math.max(0, encounterMeta.currentHP - totalDamage);
      context.encounterNewHP = encounterMeta.currentHP;

      log(`   💥 Damage: ${weaponDamage}+${playerBonus}=${totalDamage} → ${encounter.name} HP: ${encounterMeta.currentHP}/${encounter.hp}`);

      // Check if enemy defeated
      if (encounterMeta.currentHP <= 0) {
        stateChanges.encounterDefeated = encounter.id;
        stateChanges.xpGained = encounter.xp || 50;
        context.enemyDefeated = true;
        context.defeatDescription = encounter.defeatDescription || null;
        encounterMeta.defeated = true;
        encounterMeta.defeatedOnTurn = gameState.turn;

        // Check for special defeat effects (Grue unlocks Void Realm)
        if (encounter.onDefeat?.unlockVoidRealm) {
          gameState.map.voidRealmUnlocked = true;
          if (!gameState.map.unlockedFloors) gameState.map.unlockedFloors = [0];
          if (!gameState.map.unlockedFloors.includes(1)) {
            gameState.map.unlockedFloors.push(1);
          }
          context.voidRealmUnlocked = true;
          context.portalOpened = true;

          // Add portal navigation (down) to current room
          const currentAreaId = gameState.currentAreaId;
          if (gameState.map?.level?.navigation) {
            if (!gameState.map.level.navigation[currentAreaId]) {
              gameState.map.level.navigation[currentAreaId] = {};
            }
            gameState.map.level.navigation[currentAreaId].down = 'void_realm_antechamber';

            // Add Void Realm navigation structure
            gameState.map.level.navigation['void_realm_antechamber'] = {
              up: currentAreaId,
              south: 'void_realm_nursery',
              east: 'void_realm_archive'
            };
            gameState.map.level.navigation['void_realm_nursery'] = {
              north: 'void_realm_antechamber',
              south: 'void_realm_sanctum'
            };
            gameState.map.level.navigation['void_realm_archive'] = {
              west: 'void_realm_antechamber',
              south: 'void_realm_throne'
            };
            gameState.map.level.navigation['void_realm_sanctum'] = {
              north: 'void_realm_nursery',
              east: 'void_realm_throne'
            };
            gameState.map.level.navigation['void_realm_throne'] = {
              north: 'void_realm_archive',
              west: 'void_realm_sanctum',
              south: 'void_realm_exit'
            };
            gameState.map.level.navigation['void_realm_exit'] = {
              north: 'void_realm_throne'
            };
          }
          log(`   🌀 VOID REALM UNLOCKED! A portal to the depths has opened.`);
        }

        // Check if this XP gain will trigger a level-up
        const currentXP = gameState.hero.xp || 0;
        const newXP = currentXP + stateChanges.xpGained;
        const currentLevel = gameState.hero.level || 1;
        const xpForNextLevel = this.getXPForLevel(currentLevel + 1);
        if (newXP >= xpForNextLevel) {
          stateChanges.levelUp = true;
          stateChanges.newLevel = currentLevel + 1;
          stateChanges.newMaxHP = (gameState.hero.hp.max || 20) + 5;
          log(`   🎉 LEVEL UP! ${currentLevel} → ${stateChanges.newLevel} (Max HP: ${stateChanges.newMaxHP})`);
        }

        // Note: Room is NOT auto-explored - player must LOOT encounter then SEARCH room separately
        log(`   ☠️  ${encounter.name} DEFEATED! +${stateChanges.xpGained} XP`);
        return { stateChanges, rolls, context }; // Enemy defeated, no counter-attack
      }
    } else {
      context.playerMissed = true;
      // Even on miss, set encounterNewHP so the LLM knows the current HP
      context.encounterNewHP = encounterMeta.currentHP;
    }

    // Enemy counter-attack (if still alive)
    // Randomly select attack from encounter's attacks array, excluding last used attack
    const enemyAttacks = encounter.attacks || ['Attack'];
    const lastEnemyAttack = gameState.lastEnemyAttack;

    // Filter out the last attack used (if we have multiple options)
    let availableAttacks = enemyAttacks;
    if (lastEnemyAttack && enemyAttacks.length > 1) {
      availableAttacks = enemyAttacks.filter(a => a !== lastEnemyAttack);
      // Fallback to all attacks if filter resulted in empty (shouldn't happen)
      if (availableAttacks.length === 0) availableAttacks = enemyAttacks;
    }

    const selectedAttackIndex = Math.floor(diceRoller.random() * availableAttacks.length);
    const selectedAttack = availableAttacks[selectedAttackIndex];

    const enemyBonus = 2; // Fixed +2 attack bonus for enemies
    const playerAC = 10 + Math.floor(((gameState.hero.stats?.dexterity || 10) - 10) / 2) + (gameState.hero.equipment?.armor?.ac || 0);
    const enemyAttackRoll = diceRoller.rollAttack(enemyBonus, playerAC);
    rolls.push({
      type: `${encounter.name} Attack`,
      result: enemyAttackRoll.total,
      success: enemyAttackRoll.hit,
      target: `AC ${playerAC}`,
      // Structured dice data
      dice: '1d20',
      rolls: [enemyAttackRoll.roll],
      bonus: enemyBonus,
      // Store which attack was used
      attackName: selectedAttack
    });

    log(`🎲 ${encounter.name.toUpperCase()} uses ${selectedAttack}: Roll ${enemyAttackRoll.roll}+${enemyBonus}=${enemyAttackRoll.total} vs AC ${playerAC} → ${enemyAttackRoll.hit ? 'HIT' : 'MISS'}`);

    // Store the attack used in context for narration
    context.enemyAttackName = selectedAttack;

    if (enemyAttackRoll.hit) {
      const enemyDamageDice = encounter.damage || '1d6';
      const enemyDamageRoll = diceRoller.rollDamage(enemyDamageDice);
      let finalDamage = enemyDamageRoll.damage;

      // Check for protection buff - reduces incoming damage
      const protectionBuff = gameState.hero.activeBuffs?.find(b => b.effect === 'damage_reduction');
      if (protectionBuff) {
        const reduction = Math.floor(finalDamage * protectionBuff.value);
        finalDamage = Math.max(1, finalDamage - reduction); // Minimum 1 damage
        context.damageReduced = reduction;
        context.protectionActive = true;
        log(`   🛡️ Protection buff reduces damage by ${reduction}!`);
      }

      // Extract base dice without modifier for display
      const enemyBaseDice = enemyDamageDice.replace(/[+-]\d+$/, '');
      rolls.push({
        type: `${encounter.name} Damage`,
        result: finalDamage,
        // Structured dice data - store base dice and modifier separately
        dice: enemyBaseDice,
        rolls: enemyDamageRoll.rolls,
        bonus: enemyDamageRoll.modifier,
        attackName: selectedAttack,
        reduced: context.damageReduced || 0
      });

      stateChanges.hpChange = -finalDamage;
      context.enemyHit = true;
      context.enemyDamage = finalDamage;
      context.enemyRawDamage = enemyDamageRoll.damage;

      const newHP = Math.max(0, gameState.hero.hp.current + stateChanges.hpChange);
      log(`   💥 ${selectedAttack} hits for ${finalDamage} damage → Player HP: ${newHP}/${gameState.hero.hp.max}`);
    } else {
      context.enemyMissed = true;
    }

    return { stateChanges, rolls, context };
  }

  /**
   * Process item use - handles healing, light, buffs, navigation, and more
   */
  processItemUse(action, gameState, assets = {}) {
    const stateChanges = {
      hpChange: 0,
      itemsUsed: [],
      buffApplied: null,
      lightActivated: null,
      navigationRevealed: null
    };
    const context = {};

    // Parse item name from action
    const itemName = action.replace(/^(use|drink|eat|light|activate)\s+/i, '').trim().toLowerCase();

    // Find item in inventory
    const itemIndex = gameState.hero.inventory.findIndex(item =>
      item.name.toLowerCase().includes(itemName) || itemName.includes(item.name.toLowerCase())
    );

    if (itemIndex === -1) {
      context.noItem = true;
      context.itemName = itemName;
      return { stateChanges, context };
    }

    const item = gameState.hero.inventory[itemIndex];
    const itemData = assets.items?.[item.id] || item;

    // Handle based on effect type
    switch (itemData.effect) {
      case 'heal':
        this.handleHealEffect(itemData, gameState, stateChanges, context);
        break;
      case 'light':
        this.handleLightEffect(itemData, gameState, stateChanges, context);
        break;
      case 'protection_buff':
        this.handleProtectionBuff(itemData, gameState, stateChanges, context);
        break;
      case 'buff_stats':
        this.handleStatBuff(itemData, gameState, stateChanges, context);
        break;
      case 'navigation':
        this.handleNavigation(itemData, gameState, stateChanges, context);
        break;
      default:
        // Legacy: type-based healing
        if (item.type === 'healing' || itemData.healing) {
          const healAmount = itemData.healing || item.healing || 10;
          stateChanges.hpChange = healAmount;
          context.healed = true;
          context.healAmount = healAmount;
        }
    }

    // Consume item if applicable (not keys, artifacts, or non-consumables)
    if (itemData.consumable !== false && !['key', 'key_item', 'artifact', 'tool'].includes(itemData.type)) {
      stateChanges.itemsUsed.push({ id: item.id, name: item.name });
    }

    context.itemName = item.name;
    return { stateChanges, context };
  }

  /**
   * Handle heal effect - supports dice notation and full_heal
   */
  handleHealEffect(item, gameState, stateChanges, context) {
    let healAmount;
    if (item.value === 'full_heal') {
      healAmount = gameState.hero.hp.max - gameState.hero.hp.current;
      context.fullHeal = true;
    } else if (typeof item.value === 'string' && item.value.match(/\d+d\d+/)) {
      healAmount = diceRoller.roll(item.value).total;
    } else {
      healAmount = item.healing || 10;
    }
    stateChanges.hpChange = healAmount;
    context.healed = true;
    context.healAmount = healAmount;
  }

  /**
   * Handle light effect - activates light source
   */
  handleLightEffect(item, gameState, stateChanges, context) {
    gameState.hero.activeLight = item.id;
    gameState.hero.lightDuration = item.duration || 10;
    stateChanges.lightActivated = { itemId: item.id, itemName: item.name, duration: item.duration || 10 };
    context.lightActivated = true;
    context.lightDuration = item.duration || 10;
  }

  /**
   * Handle protection buff - reduces incoming damage temporarily
   */
  handleProtectionBuff(item, gameState, stateChanges, context) {
    if (!gameState.hero.activeBuffs) gameState.hero.activeBuffs = [];

    const buff = {
      id: 'protection',
      name: item.name,
      effect: 'damage_reduction',
      value: 0.5, // 50% damage reduction
      turnsRemaining: item.duration || 3
    };

    // Replace existing protection buff or add new
    const existingIndex = gameState.hero.activeBuffs.findIndex(b => b.id === 'protection');
    if (existingIndex >= 0) {
      gameState.hero.activeBuffs[existingIndex] = buff;
    } else {
      gameState.hero.activeBuffs.push(buff);
    }

    stateChanges.buffApplied = buff;
    context.buffApplied = true;
    context.buffName = 'Protection';
    context.buffDuration = buff.turnsRemaining;
  }

  /**
   * Handle stat buff - temporarily boosts a stat
   */
  handleStatBuff(item, gameState, stateChanges, context) {
    if (!gameState.hero.activeBuffs) gameState.hero.activeBuffs = [];

    const buff = {
      id: 'stat_buff',
      name: item.name,
      effect: 'stat_boost',
      stat: item.buffStat || 'strength',
      value: item.buffValue || 2,
      turnsRemaining: item.duration || 5
    };

    gameState.hero.activeBuffs.push(buff);

    stateChanges.buffApplied = buff;
    context.buffApplied = true;
    context.buffName = `+${buff.value} ${buff.stat}`;
    context.buffDuration = buff.turnsRemaining;
  }

  /**
   * Handle navigation tools - reveals adjacent room info
   */
  handleNavigation(item, gameState, stateChanges, context) {
    const currentAreaId = gameState.currentAreaId;
    const exits = getExits(currentAreaId, gameState.map?.level);
    const revealed = exits.map(dir => {
      const destId = getDestination(currentAreaId, dir, gameState.map?.level);
      const dest = getArea(destId, gameState.map?.level);
      return {
        direction: dir,
        name: dest?.locationName || dest?.name || 'Unknown',
        isDark: dest?.metadata?.features?.isDark || dest?.isDark
      };
    });
    stateChanges.navigationRevealed = revealed;
    context.navigationUsed = true;
    context.revealedAreas = revealed;
  }

  /**
   * Process take/pick up item action
   * @param {string} action - Player action text
   * @param {object} gameState - Current game state
   * @param {object} map - Game map
   * @param {object} assets - Game assets
   * @returns {object} - { stateChanges, context }
   */
  processTakeItem(action, gameState, map, assets) {
    const stateChanges = {
      itemsGained: []
    };
    const context = {};
    const actionLower = action.toLowerCase();

    // Get current area
    const currentArea = getArea(gameState.currentAreaId, map.level);
    if (!currentArea?.metadata?.items) {
      context.noItems = true;
      return { stateChanges, context };
    }

    // Find available (not taken) items in the room
    const availableItems = currentArea.metadata.items.filter(item => !item.taken);
    if (availableItems.length === 0) {
      context.noItems = true;
      return { stateChanges, context };
    }

    // Try to match item name from action, or take all if generic "take" command
    let itemsToTake = [];

    // Check if player specified a specific item
    for (const itemMeta of availableItems) {
      const itemData = assets.items[itemMeta.id];
      if (itemData) {
        const itemNameLower = itemData.name.toLowerCase();
        const itemIdLower = itemMeta.id.toLowerCase().replace(/_/g, ' ');

        if (actionLower.includes(itemNameLower) || actionLower.includes(itemIdLower)) {
          itemsToTake.push({ meta: itemMeta, data: itemData });
        }
      }
    }

    // If no specific item matched, take all available items
    if (itemsToTake.length === 0) {
      for (const itemMeta of availableItems) {
        const itemData = assets.items[itemMeta.id];
        if (itemData) {
          itemsToTake.push({ meta: itemMeta, data: itemData });
        }
      }
    }

    // Process the items to take
    const abilitiesGranted = [];
    for (const { meta, data } of itemsToTake) {
      stateChanges.itemsGained.push({
        id: data.id,
        name: data.name,
        type: data.type,
        description: data.description,
        healing: data.healing,
        effect: data.effect,
        emoji: data.emoji,
        permanent: data.permanent,
        bonus: data.bonus
      });
      meta.taken = true;
      meta.takenOnTurn = gameState.turn;
      log(`   📦 Took: ${data.name}`);

      // Check if item grants permanent ability
      if (data.permanent && data.effect) {
        if (!gameState.hero.abilities) gameState.hero.abilities = [];

        const ability = {
          id: data.id,
          name: data.name,
          effect: data.effect,
          grantedAt: gameState.turn
        };

        // Only add if hero doesn't already have this ability
        if (!gameState.hero.abilities.find(a => a.id === ability.id)) {
          gameState.hero.abilities.push(ability);
          abilitiesGranted.push(ability);
          log(`   ✨ Gained permanent ability: ${data.name} (${data.effect})`);
        }
      }
    }

    context.itemsTaken = stateChanges.itemsGained.map(i => i.name);
    context.success = stateChanges.itemsGained.length > 0;
    if (abilitiesGranted.length > 0) {
      context.abilitiesGranted = abilitiesGranted;
      stateChanges.abilitiesGranted = abilitiesGranted;
    }

    return { stateChanges, context };
  }

  /**
   * Auto-loot all items in a treasure room
   * @param {string} areaId - Area ID to loot
   * @param {object} gameState - Current game state
   * @param {object} map - Game map
   * @param {object} assets - Game assets
   * @returns {object} - { itemsGained: [] }
   */
  autoLootTreasureRoom(areaId, gameState, map, assets) {
    const itemsGained = [];
    const currencyGained = {};
    const area = getArea(areaId, map.level);

    if (!area?.metadata?.items) {
      return { itemsGained, currencyGained };
    }

    // Find available (not taken) items in the room
    const availableItems = area.metadata.items.filter(item => !item.taken);

    // Take all available items
    for (const itemMeta of availableItems) {
      const itemData = assets.items[itemMeta.id];
      if (itemData) {
        // Use quantity from map override, or fall back to item default
        const quantity = itemMeta.quantity || itemData.quantity || 1;

        if (itemData.type === 'currency') {
          // Currency goes into currencyGained, not inventory
          currencyGained.bits = (currencyGained.bits || 0) + quantity;
          log(`   💰 Gained ${quantity} bits`);
        } else {
          // Regular items go into itemsGained
          itemsGained.push({
            id: itemData.id,
            name: itemData.name,
            type: itemData.type,
            description: itemData.description,
            healing: itemData.healing,
            effect: itemData.effect,
            bonus: itemData.bonus,
            emoji: itemData.emoji,
            quantity: quantity
          });
        }
        itemMeta.taken = true;
        itemMeta.takenOnTurn = gameState.turn;
      }
    }

    return { itemsGained, currencyGained };
  }

  /**
   * Process clue inspection action
   * @param {string} action - Player action text
   * @param {object} gameState - Current game state
   * @param {object} map - Game map
   * @returns {object} - { clueRevealed }
   */
  processClueInspection(action, gameState, map) {
    const actionLower = action.toLowerCase().trim();

    // Get current area
    const currentArea = getArea(gameState.currentAreaId, map.level);
    if (!currentArea) {
      return { clueRevealed: null };
    }

    const clues = currentArea.metadata?.clues || [];

    // Check if action matches any clue trigger phrases
    for (const clue of clues) {
      const triggered = clue.triggerPhrases.some(phrase =>
        actionLower.includes(phrase.toLowerCase())
      );

      if (triggered) {
        return {
          clueRevealed: {
            id: clue.id,
            name: clue.name,
            description: clue.description,
            revealsSecret: clue.revealsSecret || false,
            secretAreaId: clue.secretAreaId || null,
            hintsAtBoss: clue.hintsAtBoss || false
          }
        };
      }
    }

    return { clueRevealed: null };
  }

  /**
   * Process saving throw (death save)
   * D&D-style: DC 10 on a d20
   * Success: Restore to 1 HP
   * Failure: Remain at 0 HP (can try again next turn)
   */
  processSavingThrow(gameState) {
    const stateChanges = {
      hpChange: 0,
      savingThrowSuccess: false
    };
    const rolls = [];
    const context = {};

    // Roll d20 for saving throw (DC 10)
    const saveRoll = diceRoller.rollDice('1d20');
    const dc = 10;
    const success = saveRoll >= dc;

    rolls.push({
      type: 'Death Saving Throw',
      formula: '1d20',
      result: saveRoll,
      target: `DC ${dc}`,
      success: success
    });

    context.saveRoll = saveRoll;
    context.dc = dc;
    context.success = success;

    if (success) {
      // Success: Restore to 1 HP
      stateChanges.hpChange = 1 - gameState.hero.hp.current; // From 0 to 1
      stateChanges.savingThrowSuccess = true;
      context.restoredHP = 1;
    } else {
      // Failure: Remain at 0 HP
      context.remainDead = true;
    }

    return { stateChanges, rolls, context };
  }

  /**
   * Calculate XP required for a given level
   * Level 2: 100 XP
   * Level 3: 500 XP
   * Level 4: 1200 XP
   * Level 5: 2200 XP
   * Formula: level * 100 * (level - 1) / 2
   */
  getXPForLevel(level) {
    if (level <= 1) return 0;
    // Quadratic scaling: 100 * (1 + 2 + 3 + ... + (level-1))
    return 100 * (level - 1) * level / 2;
  }

  /**
   * Apply state changes to hero
   */
  applyStateChanges(hero, stateChanges) {
    hero.hp.current += stateChanges.hpChange || 0;
    hero.hp.current = Math.max(0, Math.min(hero.hp.current, hero.hp.max));

    hero.xp += stateChanges.xpGained || 0;

    // Check for level up
    const xpForNextLevel = this.getXPForLevel(hero.level + 1);
    if (hero.xp >= xpForNextLevel) {
      hero.level++;
      hero.hp.max += 5;
      // Heal to full HP on level up
      hero.hp.current = hero.hp.max;
      stateChanges.levelUp = true;
    }

    // Add currency
    if (stateChanges.currencyGained) {
      if (!hero.currency) {
        hero.currency = { bits: 0 };
      }
      if (stateChanges.currencyGained.bits) {
        hero.currency.bits = (hero.currency.bits || 0) + stateChanges.currencyGained.bits;
      }
    }

    // Add items
    if (stateChanges.itemsGained && stateChanges.itemsGained.length > 0) {
      hero.inventory.push(...stateChanges.itemsGained);
    }

    // Remove used items
    if (stateChanges.itemsUsed && stateChanges.itemsUsed.length > 0) {
      // One inventory copy per use (entries are { id, name }; older callers may pass bare ids)
      for (const used of stateChanges.itemsUsed) {
        const id = typeof used === 'string' ? used : used?.id;
        const index = hero.inventory.findIndex(item => item.id === id);
        if (index !== -1) hero.inventory.splice(index, 1);
      }
    }

    // Track explored areas
    if (stateChanges.exploredArea) {
      if (!hero.exploredAreas) {
        hero.exploredAreas = [];
      }
      if (!hero.exploredAreas.includes(stateChanges.exploredArea)) {
        hero.exploredAreas.push(stateChanges.exploredArea);
      }
    }

    // Decrement buff durations and remove expired buffs
    if (hero.activeBuffs && hero.activeBuffs.length > 0) {
      hero.activeBuffs = hero.activeBuffs.filter(buff => {
        buff.turnsRemaining--;
        if (buff.turnsRemaining <= 0) {
          log(`   ⏰ ${buff.name} buff expired`);
          return false;
        }
        return true;
      });
    }

    // Decrement light duration
    if (hero.lightDuration > 0) {
      hero.lightDuration--;
      if (hero.lightDuration <= 0) {
        log(`   🕯️ ${hero.activeLight} has burned out!`);
        hero.activeLight = null;
      }
    }
  }

  /**
   * Process REST action
   * Restore HP in safe rooms (no active encounter)
   * Restores full HP
   */
  processRest(action, gameState, map) {
    const stateChanges = {
      hpChange: 0,
      rested: false
    };
    const context = {};

    // Check if current room is safe (no active encounter)
    const currentArea = getArea(gameState.currentAreaId, map.level);
    const hasActiveEncounter = currentArea?.metadata?.encounters?.some(e => !e.defeated);

    if (hasActiveEncounter) {
      context.cannotRest = true;
      context.reason = 'You cannot rest with enemies nearby!';
      return { stateChanges, context };
    }

    // Calculate HP restoration (full heal)
    const maxHP = gameState.hero.hp.max;
    const currentHP = gameState.hero.hp.current;
    const actualRestore = maxHP - currentHP;

    if (actualRestore <= 0) {
      context.alreadyFullHP = true;
      context.reason = 'You are already at full health!';
      return { stateChanges, context };
    }

    stateChanges.hpChange = actualRestore;
    stateChanges.rested = true;

    context.success = true;
    context.hpBefore = currentHP;
    context.hpAfter = maxHP;
    context.restoreAmount = actualRestore;

    return { stateChanges, context };
  }
}

module.exports = new ActionProcessor();
