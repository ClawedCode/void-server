// Media quality gates for rendered video and animation output. Frames are raw RGB24
// ({ width, height, data }); videos are decoded through ffmpeg. See docs/MEDIA.md.
const { createFlashAnalyzer } = require('./flash')
const { analyzeFrame, compareFrames, assessFrameSequence } = require('./frame-checks')
const { scoreFrames, computeQualityScore } = require('./score')
const { encodePng, decodePng } = require('./png')
const { encodeContactSheet } = require('./contact-sheet')
const { checkGlslSource } = require('./glsl')
const video = require('./video')

module.exports = {
  createFlashAnalyzer,
  analyzeFrame,
  compareFrames,
  assessFrameSequence,
  scoreFrames,
  computeQualityScore,
  encodePng,
  decodePng,
  encodeContactSheet,
  checkGlslSource,
  probeVideo: video.probeVideo,
  analyzeVideoFlashSafety: video.analyzeVideoFlashSafety,
  sampleVideoFrames: video.sampleVideoFrames,
  scoreVideo: video.scoreVideo,
  analyzeVideo: video.analyzeVideo,
  extractFrames: video.extractFrames,
  hasAudioStream: video.hasAudioStream,
  extractAudioWav: video.extractAudioWav
}
