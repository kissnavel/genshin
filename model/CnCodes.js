import fetch from 'node-fetch'

const sources = {
  gs: 'https://gachage.win/zh/genshin/codes/',
  sr: 'https://gachage.win/zh/hsr/codes/',
  zzz: 'https://gachage.win/zh/zzz/codes/',
  pet: 'https://ol.3dmgame.com/gl/360964.html'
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

// 3DM 的国服开服攻略：只接受正文标题下、开服说明和配图之后的连续独立码段。
function read3dmPet(html) {
  const article = html.replace(/<!--[\s\S]*?-->/g, '')
    .match(/<div\s+class="warp_center"\s*>([\s\S]*?)<\/div>/i)?.[1]
  const section = article?.match(/<h3>\s*星布谷地兑换码大全\s*<\/h3>\s*<p\b[^>]*>\s*一、兑换码\s*<\/p>([\s\S]*?)<p\b[^>]*>\s*二、使用方法\s*<\/p>/i)?.[1]
  // 要求开服说明及独立配图，遇到分隔段后不再读取正文。
  const list = section?.match(/^\s*<p\b[^>]*>\s*《星布谷地》现已公测[^<]*<\/p>\s*<p\b[^>]*>\s*<img\b[^>]*>\s*<\/p>([\s\S]*?)<p\b[^>]*>\s*---\s*<\/p>/i)?.[1].trim() || ''
  const row = /\s*<p\b[^>]*>\s*([A-Za-z0-9_-]{3,64})\s*<\/p>/gy
  const codes = new Set()
  let end = 0
  while (end < list.length) {
    const code = row.exec(list)?.[1]
    // 此列表也包含纯字母码；遇到非独立码段时整段拒绝。
    if (!code) break
    codes.add(code)
    end = row.lastIndex
  }
  if (!codes.size || end !== list.length) throw new Error('找不到星布谷地国服兑换码段落，或来源格式已变化')
  return { codes: [...codes], unverified: [...codes] }
}

async function readSource(url, parse, now) {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return { url, ...parse(await res.text(), now) }
}

export async function getCnCodes(game, now = Date.now()) {
  if (!Object.hasOwn(sources, game)) return null
  return readSource(sources[game], game === 'pet' ? read3dmPet : readGachage, now)
}
