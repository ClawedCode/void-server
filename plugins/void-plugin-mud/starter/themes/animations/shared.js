/**
 * Shared Animation Utilities for MUD Theme Animations
 * Provides common functions for 2D canvas animations
 */

const MudAnimation = {
  /**
   * Initialize canvas and context
   * @param {string} canvasId - Canvas element ID
   * @returns {object} - {canvas, ctx, width, height}
   */
  initCanvas(canvasId = 'theme-animation') {
    const canvas = document.getElementById(canvasId);
    if (!canvas) {
      console.warn(`Canvas #${canvasId} not found`);
      return null;
    }

    const ctx = canvas.getContext('2d');
    const width = canvas.width;
    const height = canvas.height;

    return { canvas, ctx, width, height };
  },

  /**
   * Request animation frame with fallback
   * @param {function} callback - Animation callback
   */
  requestFrame(callback) {
    if (window.requestAnimationFrame) {
      return window.requestAnimationFrame(callback);
    }
    // Fallback for older browsers
    return window.setTimeout(callback, 1000 / 60);
  },

  /**
   * Cancel animation frame with fallback
   * @param {number} id - Animation frame ID
   */
  cancelFrame(id) {
    if (window.cancelAnimationFrame) {
      window.cancelAnimationFrame(id);
    } else {
      window.clearTimeout(id);
    }
  },

  /**
   * Pause/resume animation when page visibility changes
   * @param {function} pauseCallback - Called when page hidden
   * @param {function} resumeCallback - Called when page visible
   */
  setupVisibilityHandler(pauseCallback, resumeCallback) {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        if (pauseCallback) pauseCallback();
      } else {
        if (resumeCallback) resumeCallback();
      }
    });
  },

  /**
   * Linear interpolation
   * @param {number} start - Start value
   * @param {number} end - End value
   * @param {number} t - Time (0-1)
   * @returns {number} - Interpolated value
   */
  lerp(start, end, t) {
    return start + (end - start) * t;
  },

  /**
   * Random float between min and max
   * @param {number} min - Minimum value
   * @param {number} max - Maximum value
   * @returns {number} - Random value
   */
  random(min, max) {
    return Math.random() * (max - min) + min;
  },

  /**
   * Random integer between min and max (inclusive)
   * @param {number} min - Minimum value
   * @param {number} max - Maximum value
   * @returns {number} - Random integer
   */
  randomInt(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
  },

  /**
   * Random element from array
   * @param {array} arr - Array to pick from
   * @returns {*} - Random element
   */
  randomElement(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  },

  /**
   * Clamp value between min and max
   * @param {number} value - Value to clamp
   * @param {number} min - Minimum value
   * @param {number} max - Maximum value
   * @returns {number} - Clamped value
   */
  clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
  },

  /**
   * Map value from one range to another
   * @param {number} value - Input value
   * @param {number} inMin - Input range minimum
   * @param {number} inMax - Input range maximum
   * @param {number} outMin - Output range minimum
   * @param {number} outMax - Output range maximum
   * @returns {number} - Mapped value
   */
  map(value, inMin, inMax, outMin, outMax) {
    return ((value - inMin) * (outMax - outMin)) / (inMax - inMin) + outMin;
  },

  /**
   * Easing function - ease out cubic
   * @param {number} t - Time (0-1)
   * @returns {number} - Eased value (0-1)
   */
  easeOutCubic(t) {
    return 1 - Math.pow(1 - t, 3);
  },

  /**
   * Easing function - ease in out sine
   * @param {number} t - Time (0-1)
   * @returns {number} - Eased value (0-1)
   */
  easeInOutSine(t) {
    return -(Math.cos(Math.PI * t) - 1) / 2;
  }
};

// Make globally available
if (typeof window !== 'undefined') {
  window.MudAnimation = MudAnimation;
}
