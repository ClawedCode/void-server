// Test seam for the AI review, loaded only when VOID_ANIMATION_FAKE_REVIEW=1 (off unless set): a
// reviewer that fails every other review and a coder that returns the current code with a comment
// added, so the review loop can be tried in a browser without any AI preset. Never set it on a real install.
const { extractCode } = require('../server/review')

const createFakeReview = () => {
  let reviews = 0
  let revisions = 0
  const verdict = (pass) => ({
    pass,
    summary: pass ? 'Test reviewer: the animation matches the brief.' : 'Test reviewer: the motion is too slow for the brief.',
    issues: pass ? [] : ['Test reviewer: the shapes barely move'],
    fixes: pass ? [] : ['Test reviewer: raise the speed a little']
  })
  return {
    media: {
      visionPresets: () => [{ id: 'test-reviewer', name: 'Test reviewer', chat: false }],
      analyze: async () => {
        reviews++
        return { frames: [{ t: 0 }], audio: { present: false, summary: '' }, answer: `\`\`\`json\n${JSON.stringify(verdict(reviews % 2 === 0))}\n\`\`\``, preset: 'test-reviewer' }
      }
    },
    ai: {
      presets: () => [{ id: 'test-coder', name: 'Test coder', vision: false, chat: true }],
      generate: async (prompt) => {
        revisions++
        const code = extractCode(prompt.slice(prompt.indexOf('Current code:')))
        return `\`\`\`\n${code}\n// Revised by the test coder (revision ${revisions})\n\`\`\``
      }
    }
  }
}

module.exports = { createFakeReview }
