// Every MUD data path, resolved once under the plugin's ctx.dataDir.
const dataDirs = (ctx) => {
  const root = ctx.dataDir
  const at = (...segments) => ctx.lib.resolveInside(root, ...segments)
  return {
    root,
    themesFile: at('themes.json'),
    templatesFile: at('templates.json'),
    assetsDir: at('assets'),
    invitationsFile: at('invitations.json'),
    mapsDir: at('maps'),
    mapsIndex: at('maps', 'index.json'),
    themeCssDir: at('themes', 'css'),
    themeAnimDir: at('themes', 'animations'),
    playersDir: at('players'),
    avatarsDir: at('avatars'),
    gamesDir: at('games'),
    stagingDir: at('staging'),
    balanceDir: at('balance')
  }
}

module.exports = { dataDirs }
