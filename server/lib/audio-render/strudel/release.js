// The one Strudel release this version of Void Server installs: the self-contained browser build of
// @strudel/web (dist/index.js, an IIFE that defines window.strudel with core, mini, tonal, transpiler,
// webaudio and superdough inside), pinned by the registry's sha512 of the package and the sha256 of every
// file kept. Strudel is AGPL-3.0-or-later, so it is never part of this repository, its lockfiles, the
// client bundle or the Docker image: the owner installs it into data/vendor/strudel/ (ADR 0015). To move
// to a newer release, check its license and build, then update every value here from `npm view` and the
// unpacked tarball.
const RELEASE = Object.freeze({
  name: 'Strudel',
  package: '@strudel/web',
  version: '1.4.0',
  license: 'AGPL-3.0-or-later',
  source: 'https://codeberg.org/uzu/strudel',
  tarball: 'https://registry.npmjs.org/@strudel/web/-/web-1.4.0.tgz',
  integrity: 'sha512-M4beBfJibOzBs8boXICAJ5JUH91M6GT08tweCRVCi528c48oyYnUVTEBz4f/3wsKnBKaUA30OHBWnk5KXSK/0A==',
  maxTarballBytes: 8 * 1024 * 1024,
  // installed name -> { from: path in the tarball, sha256 }
  files: Object.freeze({
    'strudel.js': Object.freeze({ from: 'package/dist/index.js', sha256: '631f959cde9a96cd19c1d3e34452eefa976418af4beae4a0485abdfb197261c3' }),
    LICENSE: Object.freeze({ from: 'package/LICENSE', sha256: '0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0' }),
    'package.json': Object.freeze({ from: 'package/package.json', sha256: '807c14d3ccd871cd91fc70c4de9ddba98629be391cc38efb365ba9acef10d726' })
  })
})

module.exports = { RELEASE }
