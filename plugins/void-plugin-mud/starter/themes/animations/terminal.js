/**
 * Terminal Theme Animation
 * Digital squares/rectangles rising upward from bottom (covers bottom 60% of page)
 */

(function() {
  'use strict';

  // Configuration
  const CONFIG = {
    particleCount: 120,        // Total number of particles
    riseSpeed: 0.5,            // Base speed particles rise (pixels per frame)
    spawnRate: 0.18,           // Chance to spawn new particle per frame
    sizeMin: 4,                // Minimum particle size
    sizeMax: 10,               // Maximum particle size
    animationZone: 0.75,       // Animate in bottom 75% of page
    fadeDistance: 450,         // Distance particles fade over (pixels)
    colors: [
      'rgba(97, 175, 239, ',   // Terminal blue
      'rgba(152, 195, 121, '   // Green
    ],
    horizontalDrift: 0.05      // Very minimal horizontal movement
  };

  let canvas, ctx, width, height;
  let particles = [];
  let animationId = null;
  let isPaused = false;
  let frame = 0;
  let animationFloor; // Y position where animation stops (40% from top)

  /**
   * Rising digital square/rectangle - cyberpunk aesthetic
   */
  class DigitalBlock {
    constructor(x, y) {
      this.x = x;
      this.y = y;
      // Sharp squares and rectangles - favor squares for digital look
      const isSquare = Math.random() > 0.3;
      if (isSquare) {
        const size = MudAnimation.random(CONFIG.sizeMin, CONFIG.sizeMax);
        this.width = size;
        this.height = size;
      } else {
        this.width = MudAnimation.random(CONFIG.sizeMin, CONFIG.sizeMax);
        this.height = MudAnimation.random(CONFIG.sizeMin * 0.5, CONFIG.sizeMax * 0.7);
      }
      this.baseSpeed = CONFIG.riseSpeed * MudAnimation.random(0.7, 1.3);
      this.age = 0;
      this.maxAge = MudAnimation.randomInt(500, 800);
      this.color = MudAnimation.randomElement(CONFIG.colors);
      this.driftSpeed = MudAnimation.random(-CONFIG.horizontalDrift, CONFIG.horizontalDrift);

      // Glitch effect - occasional flicker
      this.flickerCounter = 0;
      this.flickerInterval = MudAnimation.randomInt(30, 80);
      this.isVisible = true;
    }

    update() {
      // Rise upward - straight up, minimal drift
      this.y -= this.baseSpeed;
      this.x += this.driftSpeed * 0.3; // Very subtle drift

      // Occasional flicker for digital glitch effect
      this.flickerCounter++;
      if (this.flickerCounter >= this.flickerInterval) {
        this.isVisible = !this.isVisible;
        this.flickerCounter = 0;
        this.flickerInterval = MudAnimation.randomInt(30, 80);
      }

      this.age++;
    }

    draw(ctx) {
      if (!this.isVisible && Math.random() > 0.9) return; // Glitch flicker

      // Calculate opacity based on distance from spawn and age
      const distanceFromBottom = height - this.y;
      const heightOpacity = MudAnimation.clamp(distanceFromBottom / CONFIG.fadeDistance, 0, 1);
      const ageOpacity = 1 - (this.age / this.maxAge);

      // Fade more as it approaches the animation ceiling
      const ceilingDistance = this.y - animationFloor;
      const ceilingFade = ceilingDistance < 150 ? MudAnimation.clamp(ceilingDistance / 150, 0, 1) : 1;

      const opacity = Math.min(heightOpacity, ageOpacity, ceilingFade) * 0.6;

      // Sharp rectangles - no rotation, no anti-aliasing blur
      ctx.fillStyle = `${this.color}${opacity})`;
      ctx.fillRect(Math.floor(this.x), Math.floor(this.y), this.width, this.height);
    }

    isDead() {
      return this.y < animationFloor || this.age >= this.maxAge || this.x < -30 || this.x > width + 30;
    }
  }

  /**
   * Initialize animation
   */
  function init() {
    const result = MudAnimation.initCanvas('theme-animation');
    if (!result) return;

    canvas = result.canvas;
    ctx = result.ctx;
    width = result.width;
    height = result.height;

    // Calculate animation floor (40% from top = bottom 60% only)
    animationFloor = height * (1 - CONFIG.animationZone);

    // Setup visibility handler to pause when page hidden
    MudAnimation.setupVisibilityHandler(pause, resume);

    // Start animation
    animate();
  }

  /**
   * Animation loop
   */
  function animate() {
    if (isPaused) return;

    frame++;

    // Clear canvas with fade effect
    ctx.fillStyle = 'rgba(40, 44, 52, 0.08)';
    ctx.fillRect(0, 0, width, height);

    // Spawn new digital blocks from bottom zone only
    if (Math.random() < CONFIG.spawnRate && particles.length < CONFIG.particleCount) {
      // Spawn from bottom area, just below visible area
      const spawnY = height + MudAnimation.random(0, 40);
      const spawnX = MudAnimation.random(0, width);
      particles.push(new DigitalBlock(spawnX, spawnY));
    }

    // Update and draw all particles
    for (let i = particles.length - 1; i >= 0; i--) {
      particles[i].update();
      particles[i].draw(ctx);

      if (particles[i].isDead()) {
        particles.splice(i, 1);
      }
    }

    animationId = MudAnimation.requestFrame(animate);
  }

  /**
   * Pause animation
   */
  function pause() {
    isPaused = true;
    if (animationId) {
      MudAnimation.cancelFrame(animationId);
      animationId = null;
    }
  }

  /**
   * Resume animation
   */
  function resume() {
    if (!isPaused) return;
    isPaused = false;
    animate();
  }

  // Initialize when DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
