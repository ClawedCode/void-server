// MUD AI stages: prompt file (under server/prompts), model tier and whether the
// stage answers with JSON. Tiers map onto void-server's provider model types.
const STAGES = Object.freeze({
  mudNarrator: { file: 'mudNarrator.md', tier: 'deep', json: false },
  mudRefine: { file: 'mudRefine.md', tier: 'deep', json: false },
  mudPlayer: { file: 'mudPlayer.md', tier: 'medium', json: false },
  mudRewriteAction: { file: 'mudRewriteAction.md', tier: 'medium', json: false },
  mudInvitation: { file: 'mudInvitation.md', tier: 'medium', json: false },
  mudInvitationResponse: { file: 'mudInvitationResponse.md', tier: 'medium', json: false },
  mudOpeningNarration: { file: 'mudOpeningNarration.md', tier: 'medium', json: false },
  mudAdventureSummary: { file: 'mudAdventureSummary.md', tier: 'medium', json: false },
  mudSummarizer: { file: 'mudSummarizer.md', tier: 'light', json: false },
  mudActionValidator: { file: 'mudActionValidator.md', tier: 'light', json: true },
  mudTurnValidator: { file: 'mudTurnValidator.md', tier: 'light', json: true },
  // Library content generation (items, clues, encounters, ...): the content service builds the whole prompt
  mudContentGenerate: { file: 'mudContentGenerate.md', tier: 'light', json: false },
  // Batch world generation: names and describes a generated map's rooms, may add items and NPCs. The reply
  // is parsed and schema-checked by server/world/world-dresser.js, so the stage itself returns text
  mudWorldDress: { file: 'mudWorldDress.md', tier: 'medium', json: false }
})

module.exports = { STAGES }
