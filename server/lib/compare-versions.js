// Version compare ("1.10.0" > "1.9.9", "2.0" == "2.0.0", a leading "v" ignored, "+build" ignored). Semver
// prerelease ordering: "1.2.0-beta.1" is lower than "1.2.0" and prereleases of one version order by their
// dot-separated identifiers (numeric ones numerically and below alphanumeric ones; a longer list wins a tie).
// Returns -1, 0, 1, or null when either side is not a version.
const parse = (v) => {
  const match = String(v || '').match(/^v?(\d+(?:\.\d+)*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?/)
  if (!match) return null
  return { nums: match[1].split('.').map(Number), pre: match[2] ? match[2].split('.') : [] }
}

const sign = (n) => (n > 0 ? 1 : n < 0 ? -1 : 0)

const comparePre = (a, b) => {
  if (!a.length || !b.length) return sign(b.length - a.length) // no prerelease is the higher
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    const aNum = /^\d+$/.test(a[i])
    const bNum = /^\d+$/.test(b[i])
    if (aNum && bNum && Number(a[i]) !== Number(b[i])) return sign(Number(a[i]) - Number(b[i]))
    if (aNum !== bNum) return aNum ? -1 : 1
    if (!aNum && a[i] !== b[i]) return a[i] < b[i] ? -1 : 1
  }
  return sign(a.length - b.length)
}

const compareVersions = (a, b) => {
  const pa = parse(a)
  const pb = parse(b)
  if (!pa || !pb) return null
  for (let i = 0; i < Math.max(pa.nums.length, pb.nums.length); i += 1) {
    const diff = (pa.nums[i] || 0) - (pb.nums[i] || 0)
    if (diff) return sign(diff)
  }
  return comparePre(pa.pre, pb.pre)
}

module.exports = { compareVersions }
