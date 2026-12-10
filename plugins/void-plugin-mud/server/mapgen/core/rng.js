/**
 * Seeded Random Number Generator
 * Uses Linear Congruential Generator (LCG) algorithm
 * Same seed produces identical sequence
 */

/**
 * Create seeded random number generator
 * @param {number} seed - Initial seed value
 * @returns {function(): number} RNG function that returns 0-1
 */
function createSeededRNG(seed) {
  let state = seed;

  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

/**
 * Random integer between min and max (inclusive)
 * @param {function} rng - RNG function
 * @param {number} min - Minimum value
 * @param {number} max - Maximum value
 * @returns {number}
 */
function randomInt(rng, min, max) {
  return Math.floor(rng() * (max - min + 1)) + min;
}

/**
 * Random choice from array
 * @param {function} rng - RNG function
 * @param {Array} array - Array to choose from
 * @returns {*} Random element
 */
function randomChoice(rng, array) {
  if (array.length === 0) return null;
  return array[Math.floor(rng() * array.length)];
}

/**
 * Weighted random choice
 * @param {function} rng - RNG function
 * @param {Array} items - Items with weight property
 * @param {string} weightKey - Property name for weight (default: 'weight')
 * @returns {*} Randomly selected item
 */
function weightedChoice(rng, items, weightKey = 'weight') {
  const totalWeight = items.reduce((sum, item) => sum + (item[weightKey] || 1), 0);
  let random = rng() * totalWeight;

  for (const item of items) {
    random -= (item[weightKey] || 1);
    if (random <= 0) return item;
  }

  return items[items.length - 1];
}

/**
 * Shuffle array in place (Fisher-Yates)
 * @param {function} rng - RNG function
 * @param {Array} array - Array to shuffle
 * @returns {Array} Shuffled array (same reference)
 */
function shuffle(rng, array) {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
}

module.exports = {
  createSeededRNG,
  randomInt,
  randomChoice,
  weightedChoice,
  shuffle
};
