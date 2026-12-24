import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { DEFAULT_CURRENCY, markets } from './payLogCurrency.js'

const TTL = 6 * 60 * 60 * 1000
const MAX_AGE = 7 * 24 * 60 * 60 * 1000

function valid (quote, now) {
  if (!quote || !Number.isFinite(quote.rate) || quote.rate <= 0 || quote.rate > 1000) return false
  if (!/^\d{4}-\d{2}-\d{2}$/.test(quote.date)) return false
  const day = Date.parse(quote.date + 'T00:00:00Z')
  return Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === quote.date && day <= now && now - day < MAX_AGE
}

function readCache (file, url, now) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (data.source === url && Number.isSafeInteger(data.updated) && data.updated <= now && valid(data, now)) return data
  } catch {}
  return null
}

function saveCache (file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(data) + '\n', { flag: 'wx', mode: 0o600 })
    fs.renameSync(tmp, file)
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
  }
}

// 按币种独立缓存及合并并发请求，不发送游戏账号、订单或鉴权信息。新台币不在 ECB 列表内。
export function createRateReader ({ root = path.resolve('./data/payLog'), transport = globalThis.fetch, now = Date.now } = {}) {
  const states = new Map()
  return async function getRate (code = DEFAULT_CURRENCY) {
    if (!Object.hasOwn(markets, code)) throw new Error('不支持该币种')
    if (code === 'CNY') return { base: code, rate: 1 }
    const url = `https://api.frankfurter.dev/v2/rate/${code}/CNY` + (code === 'TWD' ? '' : '?providers=ECB')
    const file = path.join(root, `${code.toLowerCase()}-rate.json`)
    const t = now()
    if (!states.has(code)) states.set(code, { latest: readCache(file, url, t), retryAt: 0 })
    const state = states.get(code)
    const fallback = () => valid(state.latest, now()) ? { ...state.latest, base: code, stale: true } : null
    if (valid(state.latest, t) && t - state.latest.updated < TTL) return { ...state.latest, base: code }
    if (t < state.retryAt) return fallback()
    async function refresh () {
      try {
        const response = await transport(url, { redirect: 'error', signal: AbortSignal.timeout(5000) })
        if (!response.ok) throw new Error('汇率服务不可用')
        const body = await response.json()
        if (body.base !== code || body.quote !== 'CNY' || !valid(body, now())) throw new Error('汇率格式或日期异常')
        state.latest = { base: code, rate: body.rate, date: body.date, source: url, updated: now() }
        try { saveCache(file, state.latest) } catch { /* 只读部署仍可使用内存报价 */ }
        return state.latest
      } catch {
        state.retryAt = now() + 5 * 60 * 1000
        return fallback()
      }
    }
    state.pending ??= refresh().finally(() => { state.pending = undefined })
    return state.pending
  }
}

export const getPayRate = createRateReader()
