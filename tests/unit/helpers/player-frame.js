// The player inside a player frame's wrapper document (client/src/utils/player-frame.js), for tests that
// run the player's scripts with stand-ins
const unescapeAttribute = (value) => value.replace(/&lt;/g, '<').replace(/&quot;/g, '"').replace(/&amp;/g, '&')

// The nested player document of a wrapper (the inner iframe's srcdoc)
const playerDocument = (wrapper) => unescapeAttribute(/<iframe [^>]*srcdoc="([^"]*)"/.exec(wrapper)[1])

// The player's inline scripts after the isolation script (which needs a real browser: see
// client-player-frame-isolation.test.js)
const playerScripts = (doc) => [...doc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).filter(s => !s.includes('createPolicy'))

module.exports = { playerDocument, playerScripts }
