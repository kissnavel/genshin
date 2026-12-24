import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { DEFAULT_CURRENCY, markets } from './payLogCurrency.js'

const endpoint = 'https://api.frankfurter.dev/v2'
// ECB 不提供新台币和卢布的当期报价。两者各自直查，避免其中一项失败影响其余币种。
const direct = new Set(['RUB', 'TWD'])
const ecbCodes = ['CNY', ...Object.keys(markets).filter(code => code !== 'EUR' && !direct.has(code))]
const ecbUrl = `${endpoint}/rates?base=EUR&quotes=${ecbCodes.join(',')}&providers=ECB`

export const rateSource = code => direct.has(code) ? 'Frankfurter 综合' : 'ECB'
export const rateBasis = code => code === 'IDR' ? 10000 : ['JPY', 'KRW'].includes(code) ? 100 : 1

// 输入为原币的百分之一单位。为百万面额保留十二位汇率精度，换算到分时统一四舍五入。
export function toCny (minor, rate) {
  const scale = BigInt(Math.round(rate * 1e12))
  return Number((BigInt(minor) * scale + 500000000000n) / 1000000000000n) / 100
}

const TTL = 6 * 60 * 60 * 1000
const MAX_AGE = 7 * 24 * 60 * 60 * 1000

function valid (quote, now) {
  if (!quote || !Number.isFinite(quote.rate) || quote.rate <= 0 || quote.rate > 1000) return false
  if (!/^\d{4}-\d{2}-\d{2}$/.test(quote.date)) return false
  const day = Date.parse(quote.date + 'T00:00:00Z')
  return Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === quote.date && day <= now && now - day < MAX_AGE
}

function readCache (file, url, code, now) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (data.source !== url || (data.base != null && data.base !== code)) return null
    if (Number.isSafeInteger(data.updated) && data.updated <= now && valid(data, now)) return data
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

// 总览按来源合并。ECB 用同一天的欧元基准交叉换算，避免对已舍入的人民币报价再取倒数。
function batchRate (rows, code) {
  if (!Array.isArray(rows)) return null
  const find = symbol => rows.find(row => row?.base === 'EUR' && row.quote === symbol && Number.isFinite(row.rate) && row.rate > 0)
  const cny = find('CNY')
  const row = code === 'EUR' ? { rate: 1, date: cny?.date } : find(code)
  if (!row || !cny || row.date !== cny.date) return null
  const rate = Number((cny.rate / row.rate).toPrecision(5))
  return { base: code, quote: 'CNY', date: row.date, rate }
}

// 单查、总览、报表共用逐币种缓存和请求锁。只向固定来源发送币种，不发送金额或角色信息。
export function createRateReader ({ root = path.resolve('./data/payLog'), transport = globalThis.fetch, now = Date.now } = {}) {
  const states = new Map()
  const requests = new Map()
  function fetchJson (url) {
    if (!requests.has(url)) {
      const request = async () => {
        const response = await transport(url, { redirect: 'error', signal: AbortSignal.timeout(5000) })
        if (!response.ok) throw new Error('汇率服务不可用')
        return response.json()
      }
      requests.set(url, request().finally(() => requests.delete(url)))
    }
    return requests.get(url)
  }
  return async function getRate (code = DEFAULT_CURRENCY, batch = false) {
    if (code === 'CNY') return { base: code, rate: 1 }
    if (typeof code !== 'string' || !Object.hasOwn(markets, code)) throw new Error('不支持该币种')
    const url = `${endpoint}/rate/${code}/CNY` + (direct.has(code) ? '' : '?providers=ECB')
    const file = path.join(root, `${code.toLowerCase()}-rate.json`)
    const t = now()
    if (!states.has(code)) states.set(code, { latest: readCache(file, url, code, t), retryAt: 0 })
    const state = states.get(code)
    const fallback = () => valid(state.latest, now()) ? { ...state.latest, base: code, stale: true } : null
    if (valid(state.latest, t) && t - state.latest.updated < TTL) return { ...state.latest, base: code }
    if (t < state.retryAt) return fallback()
    async function refresh () {
      try {
        const source = batch && !direct.has(code) ? ecbUrl : url
        const result = await fetchJson(source)
        const body = source === url ? result : batchRate(result, code)
        if (body?.base !== code || body.quote !== 'CNY' || !valid(body, now())) throw new Error('汇率格式或日期异常')
        if (valid(state.latest, now()) && body.date < state.latest.date) throw new Error('报价日期回退')
        state.latest = { base: code, rate: body.rate, date: body.date, source: url, updated: now() }
        if (source !== url) state.latest.batchSource = source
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
