// Numeric dotted version compare ("1.10.0" > "1.9.9", "2.0" == "2.0.0", a leading "v" and prerelease
// suffixes ignored). Returns -1, 0, 1, or null when either side is not a version.
const compareVersions = (a, b) => {
  const parts = (v) => (String(v || '').match(/^v?(\d+(?:\.\d+)*)/)?.[1] || '').split('.').filter(Boolean).map(Number)
  const pa = parts(a)
  const pb = parts(b)
  if (!pa.length || !pb.length) return null
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0)
    if (diff) return diff > 0 ? 1 : -1
  }
  return 0
}

module.exports = { compareVersions }
