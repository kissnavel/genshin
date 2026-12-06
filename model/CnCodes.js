import fetch from 'node-fetch'

const sources = {
  gs: 'https://gachage.win/zh/genshin/codes/',
  sr: 'https://gachage.win/zh/hsr/codes/',
  zzz: 'https://gachage.win/zh/zzz/codes/',
  pet: 'https://petiti-planet.holyfox.net/api/codes'
}

function readGachage(html, now) {
  const panel = html.match(/<section\b[^>]*\sdata-panel="国服"[^>]*>([\s\S]*?)<\/section>/)?.[1]
  if (panel == null) throw new Error('找不到国服兑换码区块')
  const rows = panel.matchAll(/(<div\b(?=[^>]*\sdata-code-row=")[^>]*>)([\s\S]*?)(?=<div\b[^>]*\sdata-code-row="|$)/g)
  const codes = new Set()
  const unverified = new Set()
  for (const [, tag, body] of rows) {
    const code = tag.match(/\sdata-code-row="([\p{L}\p{N}_-]{3,64})"/u)?.[1]
    if (!code || /\bis-expired\b/.test(tag)) continue
    const expires = tag.match(/\sdata-expires="([^"]+)"/)?.[1]
    if (expires && !(Date.parse(expires) > now)) continue
    codes.add(code)
    if (/\bclass="[^"]*\bunverified\b/.test(body)) unverified.add(code)
  }
  return { codes: [...codes], unverified: [...unverified] }
}

function readPetCodes(text, now) {
  const data = JSON.parse(text)
  if (!Array.isArray(data?.codes)) throw new Error('星布谷地国服兑换码接口格式异常')
  const codes = new Set()
  for (const row of data.codes) {
    const code = typeof row?.code === 'string' ? row.code.trim() : ''
    if (!/^[A-Za-z0-9_-]{3,64}$/.test(code)) continue
    const expires = typeof row.expires_at === 'string' ? row.expires_at.trim() : ''
    if (expires && !(Date.parse(expires) > now)) continue
    codes.add(code)
  }
  return { codes: [...codes], unverified: [...codes] }
}

async function readSource(url, parse, now) {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return { url, ...parse(await res.text(), now) }
}

export async function getCnCodes(game, now = Date.now()) {
  if (!Object.hasOwn(sources, game)) return null
  return readSource(sources[game], game === 'pet' ? readPetCodes : readGachage, now)
}
