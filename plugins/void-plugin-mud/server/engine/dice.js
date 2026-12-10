/**
 * MUD Dice Rolling Utilities
 * Handles dice rolls for combat, skill checks, and random events
 */

const { createSeededRNG } = require('../mapgen/core/rng');

class DiceRoller {
  constructor() {
    this.rng = null;
  }

  /**
   * Seed the roller for reproducible rolls. Pass null to return to Math.random.
   * @param {number|null} seed
   */
  seed(seed) {
    this.rng = seed === null || seed === undefined ? null : createSeededRNG(seed);
  }

  /**
   * Next random number in [0, 1)
   * @returns {number}
   */
  random() {
    if (!this.rng) return Math.random();
    return Math.min(this.rng(), 0.999999999);
  }

  /**
   * Roll dice in standard notation (e.g., "2d6+3")
   * @param {string} notation - Dice notation string
   * @returns {object} - { total, rolls, modifier, notation }
   */
  roll(notation) {
    const match = notation.match(/(\d+)d(\d+)([+-]\d+)?/i);

    if (!match) {
      throw new Error(`Invalid dice notation: ${notation}`);
    }

    const count = parseInt(match[1]);
    const sides = parseInt(match[2]);
    const modifier = match[3] ? parseInt(match[3]) : 0;

    const rolls = [];
    for (let i = 0; i < count; i++) {
      rolls.push(Math.floor(this.random() * sides) + 1);
    }

    const total = rolls.reduce((sum, roll) => sum + roll, 0) + modifier;

    return {
      total,
      rolls,
      modifier,
      notation,
      formula: `${rolls.join('+')}${modifier !== 0 ? ` ${modifier >= 0 ? '+' : ''}${modifier}` : ''} = ${total}`
    };
  }

  /**
   * Roll a single die
   * @param {number} sides - Number of sides
   * @returns {number} - Result
   */
  rollDie(sides) {
    return Math.floor(this.random() * sides) + 1;
  }

  /**
   * Roll attack vs armor class
   * @param {number} attackBonus - Attack bonus
   * @param {number} targetAC - Target armor class
   * @param {boolean} advantage - Roll with advantage (2d20, take higher)
   * @returns {object} - { hit, roll, total, critical }
   */
  rollAttack(attackBonus, targetAC, advantage = false) {
    let roll;
    let advantageRolls = null;

    if (advantage) {
      const roll1 = this.rollDie(20);
      const roll2 = this.rollDie(20);
      roll = Math.max(roll1, roll2);
      advantageRolls = [roll1, roll2];
    } else {
      roll = this.rollDie(20);
    }

    const total = roll + attackBonus;
    const critical = roll === 20;
    const criticalFail = roll === 1;
    const hit = critical || (!criticalFail && total >= targetAC);

    return {
      hit,
      roll,
      total,
      attackBonus,
      targetAC,
      critical,
      criticalFail,
      advantage,
      advantageRolls,
      formula: advantage
        ? `2d20(${advantageRolls.join(', ')}) → ${roll} + ${attackBonus} = ${total} vs AC ${targetAC} [ADV]`
        : `d20(${roll}) + ${attackBonus} = ${total} vs AC ${targetAC}`
    };
  }

  /**
   * Roll damage
   * @param {string} damageDice - Damage notation (e.g., "1d8+2")
   * @param {boolean} critical - Whether this is a critical hit
   * @returns {object} - { damage, rolls, critical, formula }
   */
  rollDamage(damageDice, critical = false) {
    const result = this.roll(damageDice);

    if (critical) {
      // Critical hits double the dice (not the modifier)
      const extraRoll = this.roll(damageDice);
      const totalDamage = result.total + extraRoll.total - result.modifier;

      return {
        damage: totalDamage,
        rolls: [...result.rolls, ...extraRoll.rolls],
        modifier: result.modifier,
        critical: true,
        formula: `CRIT! ${result.rolls.join('+')} + ${extraRoll.rolls.join('+')}${result.modifier !== 0 ? ` ${result.modifier >= 0 ? '+' : ''}${result.modifier}` : ''} = ${totalDamage}`
      };
    }

    return {
      damage: result.total,
      rolls: result.rolls,
      modifier: result.modifier,
      critical: false,
      formula: result.formula
    };
  }

  /**
   * Roll saving throw
   * @param {number} saveBonus - Save bonus
   * @param {number} dc - Difficulty class
   * @returns {object} - { success, roll, total, dc }
   */
  rollSave(saveBonus, dc) {
    const roll = this.rollDie(20);
    const total = roll + saveBonus;
    const success = total >= dc;

    return {
      success,
      roll,
      total,
      saveBonus,
      dc,
      formula: `d20(${roll}) + ${saveBonus} = ${total} vs DC ${dc}`
    };
  }
}

module.exports = new DiceRoller();
