const test = require('node:test')
const assert = require('node:assert/strict')
const bip39 = require('bip39')
const scrubLib = require('../../server/lib/scrub')

const { scrub, scrubDeep, scrubForModel, registerSecret, scrubConsole, registerEnvSecrets } = scrubLib

// Fixtures are assembled at runtime so no secret-shaped literal sits in the source.
const alnum = (n, seed = 7) => Array.from({ length: n }, (_, i) =>
  'aB3dE5gH7jK9mN2pQ4sT6vW8xY'[(i * seed + i) % 26]).join('')
const upper = (n) => Array.from({ length: n }, (_, i) => 'QWERTYUIOPASDFGHJKLZXCVBNM234567'[(i * 5) % 32]).join('')
const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url')
const pemBlock = (label) => [
  `-----BEGIN ${label}PRIVATE KEY-----`,
  alnum(64), alnum(64, 3), alnum(20, 5),
  `-----END ${label}PRIVATE KEY-----`
].join('\n')
const mnemonic = (n) => bip39.wordlists.english.slice(100, 100 + n).join(' ')

const fixtures = {
  openai: ['sk', alnum(48)].join('-'),
  openaiProject: ['sk', 'proj', alnum(60)].join('-'),
  anthropic: ['sk', 'ant', 'api03', alnum(90)].join('-'),
  jwt: [b64url({ alg: 'HS256', typ: 'JWT' }), b64url({ sub: '1234567890', name: 'Someone' }), alnum(43)].join('.'),
  ghp: `${'ghp'}_${alnum(36)}`,
  gho: `${'gho'}_${alnum(36)}`,
  ghs: `${'ghs'}_${alnum(36)}`,
  githubPat: `${'github'}_pat_${alnum(22)}_${alnum(59)}`,
  aws: `${'AKIA'}${upper(16)}`,
  bearerToken: alnum(40)
}

test('sk- style API keys are redacted', () => {
  for (const key of [fixtures.openai, fixtures.openaiProject, fixtures.anthropic]) {
    assert.equal(scrub(`using key ${key} now`), 'using key [redacted:api-key] now')
  }
})

test('JWTs are redacted', () => {
  assert.equal(scrub(`token=${fixtures.jwt};`), 'token=[redacted:jwt];')
})

test('PEM private key blocks are redacted whole', () => {
  for (const label of ['', 'RSA ', 'EC ', 'OPENSSH ', 'ENCRYPTED ']) {
    const out = scrub(`before\n${pemBlock(label)}\nafter`)
    assert.equal(out, 'before\n[redacted:private-key]\nafter')
  }
})

test('a truncated PEM block (no END line) still loses its key material', () => {
  const lines = pemBlock('RSA ').split('\n').slice(0, 3).join('\n')
  const out = scrub(`${lines}\nnext log line`)
  assert.equal(out, '[redacted:private-key]\nnext log line')
})

test('GitHub tokens are redacted', () => {
  for (const token of [fixtures.ghp, fixtures.gho, fixtures.ghs, fixtures.githubPat]) {
    assert.equal(scrub(`gh ${token} end`), 'gh [redacted:github-token] end')
  }
})

test('AWS access key ids are redacted', () => {
  assert.equal(scrub(`aws ${fixtures.aws} ok`), 'aws [redacted:aws-access-key] ok')
})

test('bearer tokens in Authorization text are redacted, keeping the header', () => {
  assert.equal(scrub(`Authorization: Bearer ${fixtures.bearerToken}`), 'Authorization: Bearer [redacted:bearer]')
  assert.equal(scrub(`{"authorization":"Bearer ${fixtures.bearerToken}"}`), '{"authorization":"Bearer [redacted:bearer]"}')
  assert.equal(scrub(`authorization = bearer ${fixtures.bearerToken}`), 'authorization = bearer [redacted:bearer]')
})

test('passwords in URL credentials are redacted, keeping the user and host', () => {
  const url = ['https://deploy', ':', 'Pw9', 'x'.repeat(12), '@git.example.com/repo.git'].join('')
  assert.equal(scrub(`cloning ${url}`), 'cloning https://deploy:[redacted:url-password]@git.example.com/repo.git')
  assert.equal(scrub('see https://example.com/a:b@c and mailto:someone@example.com'), 'see https://example.com/a:b@c and mailto:someone@example.com')
})

test('12 and 24 word BIP39 mnemonics are redacted', () => {
  assert.equal(scrub(`seed: ${mnemonic(12)}.`), 'seed: [redacted:mnemonic].')
  assert.equal(scrub(`${mnemonic(24)}`), '[redacted:mnemonic]')
  assert.equal(scrub(`words\n${bip39.generateMnemonic(256)}\n--`), 'words\n[redacted:mnemonic]\n--')
})

test('a mnemonic next to other words is redacted without eating non-list neighbors', () => {
  assert.equal(scrub(`my phrase is ${mnemonic(12)}, thanks`), 'my phrase is [redacted:mnemonic], thanks')
  assert.equal(scrub(`words ${mnemonic(12)} words`), 'words [redacted:mnemonic] words')
  // A neighboring list word cannot be told apart from the phrase, so it goes too.
  assert.equal(scrub(`okay ${mnemonic(12)}`), '[redacted:mnemonic]')
})

test('short runs of BIP39 words are left alone', () => {
  const eleven = mnemonic(11)
  assert.equal(scrub(eleven), eleven)
})

test('ordinary prose is unchanged', () => {
  const prose = [
    'The quick brown fox jumps over the lazy dog while the server restarts.',
    'You can have all the time you need to finish this task about the garden above the river again.',
    'Backups run nightly; restore one from Settings, then check the logs for errors.',
    'Task-oriented skills and risk-assessment-frameworks-for-everyone are fine words.',
    'Ask the model: what is a good name for a cat that likes boxes and sunny windows?'
  ].join('\n')
  assert.equal(scrub(prose), prose)
})

test('ordinary code is unchanged', () => {
  const code = [
    "const token = req.headers.authorization || ''",
    'const match = /^Bearer\\s+(\\S+)\\s*$/i.exec(header)',
    "app.use('/api/owner', ownerRoutes)",
    'const sha = "3f786850e387550fdab836ed7e6dc881de23001b"',
    'const id = crypto.randomUUID() // 8c1e2b4a-1d2f-4e5a-9b8c-7d6e5f4a3b2c',
    'function askUser(question) { return prompt(question) }',
    'git checkout -b feature/sk-learn-support && npm run build',
    "headers['Authorization'] = `Bearer ${token}`"
  ].join('\n')
  assert.equal(scrub(code), code)
})

test('non-string input is returned as is', () => {
  assert.equal(scrub(undefined), undefined)
  assert.equal(scrub(42), 42)
  assert.equal(scrub(''), '')
})

test('scrub is idempotent', () => {
  const text = `a ${fixtures.openai} b ${fixtures.jwt} c ${mnemonic(12)}`
  assert.equal(scrub(scrub(text)), scrub(text))
})

test('registered secrets are redacted wherever they appear', () => {
  const secret = `owner-${alnum(30)}`
  registerSecret(secret)
  assert.equal(scrub(`key=${secret}&x=${secret}`), 'key=[redacted:secret]&x=[redacted:secret]')
})

test('registered secrets with regex metacharacters are matched literally', () => {
  const secret = 'p@ss.w*rd+(1)?[x]'
  registerSecret(secret)
  assert.equal(scrub(`value ${secret} end`), 'value [redacted:secret] end')
  assert.equal(scrub('value p@ssXw*rd+(1)?[x] end'), 'value p@ssXw*rd+(1)?[x] end')
})

test('very short or non-string registered values are ignored', () => {
  registerSecret('abc')
  registerSecret('')
  registerSecret(null)
  registerSecret(12345678)
  assert.equal(scrub('abc abcd 12345678'), 'abc abcd 12345678')
})

test('surrounding whitespace on a registered value is ignored', () => {
  const secret = alnum(24, 11)
  registerSecret(`  ${secret}\n`)
  assert.equal(scrub(`x ${secret} y`), 'x [redacted:secret] y')
})

test('registerEnvSecrets registers known credential variables', () => {
  const value = `env-${alnum(26, 13)}`
  registerEnvSecrets({ ADMIN_TOKEN: value, UNRELATED: `other-${alnum(26, 17)}` })
  assert.equal(scrub(`t ${value}`), 't [redacted:secret]')
  assert.equal(scrub(`other-${alnum(26, 17)}`), `other-${alnum(26, 17)}`)
})

test('scrubForModel redacts registered secrets and key shapes but not mnemonics or prose', () => {
  const secret = `model-${alnum(30, 19)}`
  registerSecret(secret)
  const phrase = mnemonic(12)
  const text = `hello ${secret} ${fixtures.openai} ${fixtures.ghp} ${phrase}`
  assert.equal(scrubForModel(text), `hello [redacted:secret] [redacted:api-key] [redacted:github-token] ${phrase}`)
  const prose = 'Write a poem about the sea, the wind and the stars above the harbor.'
  assert.equal(scrubForModel(prose), prose)
})

test('scrubDeep returns a scrubbed copy and leaves the input untouched', () => {
  const input = {
    message: `failed with ${fixtures.openai}`,
    nested: { list: ['ok', fixtures.jwt, 3, true, null], deeper: { aws: fixtures.aws } },
    count: 2
  }
  const snapshot = JSON.parse(JSON.stringify(input))
  const out = scrubDeep(input)
  assert.deepEqual(out, {
    message: 'failed with [redacted:api-key]',
    nested: { list: ['ok', '[redacted:jwt]', 3, true, null], deeper: { aws: '[redacted:aws-access-key]' } },
    count: 2
  })
  assert.deepEqual(input, snapshot)
})

test('scrubDeep handles primitives, cycles and toJSON values', () => {
  assert.equal(scrubDeep(fixtures.openai), '[redacted:api-key]')
  assert.equal(scrubDeep(7), 7)
  assert.equal(scrubDeep(null), null)
  const cyclic = { name: 'x' }
  cyclic.self = cyclic
  assert.deepEqual(scrubDeep(cyclic), { name: 'x', self: '[circular]' })
  const when = new Date('2026-01-02T03:04:05.000Z')
  assert.deepEqual(scrubDeep({ when }), { when: '2026-01-02T03:04:05.000Z' })
})

test('scrubConsole scrubs what console methods print', () => {
  const printed = []
  const fake = {}
  for (const method of ['log', 'info', 'warn', 'error']) fake[method] = (...args) => printed.push(args.join(' '))
  scrubConsole(fake)
  fake.log('key', fixtures.openai)
  fake.error('object %s', fixtures.ghp)
  fake.warn({ token: fixtures.aws })
  assert.equal(printed[0], 'key [redacted:api-key]')
  assert.equal(printed[1], 'object [redacted:github-token]')
  assert.match(printed[2], /\[redacted:aws-access-key\]/)
  scrubConsole(fake) // installing twice does not double-wrap
  fake.info('plain')
  assert.equal(printed[3], 'plain')
})

test('scrubbing 1 MB of log text is fast', () => {
  const line = `2026-01-01T00:00:00Z info request served in 12ms for /api/things?id=42 by worker three ${fixtures.openai}\n`
  const big = line.repeat(Math.ceil((1024 * 1024) / line.length))
  for (let i = 0; i < 40; i++) registerSecret(`bulk-secret-${i}-${alnum(20, i + 3)}`)
  const start = process.hrtime.bigint()
  const out = scrub(big)
  const ms = Number(process.hrtime.bigint() - start) / 1e6
  assert.ok(!out.includes(fixtures.openai))
  // A linear pass takes well under a second even on a loaded machine; anything super-linear on 1 MB takes
  // minutes, so this generous budget still catches it without failing when the machine is busy
  assert.ok(ms < 10_000, `took ${ms}ms`)
})
