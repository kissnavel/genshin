import fetch from 'node-fetch'

const sources = {
  gs: 'https://gachage.win/zh/genshin/codes/',
  sr: 'https://gachage.win/zh/hsr/codes/',
  zzz: 'https://gachage.win/zh/zzz/codes/',
  pet: 'https://www.taptap.cn/moment/877845799952714570'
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

// 收录明确的国服福利和平台头像码；未公布截止时间的条目标为待核实。
function readTapTap(html, now) {
  const codes = new Set()
  const unverified = new Set()
  let inCodeSection = false
  let foundSection = false
  for (const [, body] of html.matchAll(/<div\b(?=[^>]*\bclass="[^"]*\btap-rich-content__row-paragraph\b)(?=[^>]*\sdata-rich-content-index=")[^>]*>([\s\S]*?)<\/div>/g)) {
    const text = body.replace(/<[^>]*>/g, '').trim()
    if (text === '兑换码') {
      inCodeSection = foundSection = true
      continue
    }
    if (!inCodeSection) continue
    if (text === '兑换方式') break
    const row = text.match(/^\d+[.、]\s*([A-Z\d_-]{3,64})\s*[｜|]\s*(.+)$/i)
    if (!row) continue
    const [, code, description] = row
    if (!/^(?:国服(?:[，,\s]|$)|公测暖心小礼|(?:B站|TapTap|好游快爆|4399)专属头像)/i.test(description)) continue
    const expires = description.match(/截止[：:]\s*(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})\s*[（(]UTC\+8[）)]/i)
    if (expires && !(Date.parse(`${expires[1]}T${expires[2]}:00+08:00`) > now)) continue
    codes.add(code)
    if (!expires) unverified.add(code)
  }
  if (!foundSection) throw new Error('找不到星布谷地公告的兑换码段落')
  return { codes: [...codes], unverified: [...unverified] }
}

async function readSource(url, parse, now) {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return { url, ...parse(await res.text(), now) }
}

async function readLaunchPv() {
  const vid = 'BV15Pkvz1Ejj'
  const res = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${vid}`, { signal: AbortSignal.timeout(10_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const { code: retcode, data } = await res.json()
  const code = retcode === 0 && data?.owner?.mid === 3546622923377024 && data.desc?.match(/萌物登星兑换码[：:]\s*([A-Z0-9_-]{3,64})\s*[，,]/i)?.[1]
  if (!code) throw new Error('找不到星布谷地开服 PV 兑换码')
  return { url: `https://www.bilibili.com/video/${vid}/`, codes: [code], unverified: [code] }
}

export async function getCnCodes(game, now = Date.now()) {
  if (!Object.hasOwn(sources, game)) return null
  const url = sources[game]
  if (game !== 'pet') return readSource(url, readGachage, now)

  const results = await Promise.allSettled([
    readSource(url, readTapTap, now),
    readLaunchPv()
  ])
  const available = results.filter(result => result.status === 'fulfilled').map(result => result.value)
  if (!available.length) throw results[0].reason
  return {
    url: available.map(result => result.url).join('\n来源：'),
    codes: [...new Set(available.flatMap(result => result.codes))],
    unverified: [...new Set(available.flatMap(result => result.unverified))]
  }
}
