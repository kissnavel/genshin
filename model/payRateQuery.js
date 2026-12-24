import { currencyCode, markets, priceSource } from './payLogCurrency.js'
import { getPayRate, rateSource, toCny } from './payLogRate.js'

export const rateCommand = /^#?(?:原神|星铁|星穹铁道|绝区零|\*|%|％)?(?:查询|查看)?充值汇率(?:查询)?([^\r\n]{0,48})$/
const rateHelp = `国际服统一充值比价 · 无需登录，不改变设置
#充值汇率　按同档折合人民币从低到高排列
#充值汇率 日元　查看六档、月卡、战令和 648 元档差价
#充值汇率 USD 99.99　另算指定外币金额
#充值货币列表　查看可用于估算的币种
原神、星铁、绝区零共用地区参考价，人民币仅作国服基准。`
const benchmark = 648
const catalog = { ...markets, CNY: { name: '人民币', region: '国服', aliases: ['RMB', '人民币元', '中国大陆'] } }
const number = n => n.toLocaleString('zh-CN', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })
const money = n => n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const amountPattern = /^(?:\d{1,12}|\d{1,3}(?:,\d{3}){1,3})(?:\.\d{1,2})?$/

function parseInput (input) {
  const match = /^(?:([\d,.]+)\s*)?([^\d\s,.]+)(?:\s*([\d,.]+))?$/.exec(input)
  if (!match || (match[1] && match[3])) return { error: '请输入一个币种和一个可选金额。' }
  const code = currencyCode(match[2], catalog)
  if (!code) return { error: '统一价目表暂未收录该币种。' }
  const raw = match[1] || match[3]
  const amount = raw ? Number(raw.replaceAll(',', '')) : null
  if (raw && (!amountPattern.test(raw) || amount <= 0)) return { error: '金额须大于零，最多 12 位整数、2 位小数。' }
  return { code, amount }
}

// 与消费报表使用同一个价格对象，同一方向的报价和同一分位舍入规则。
function comparison (code, quote) {
  const currency = markets[code]
  const price = code === 'CNY' ? benchmark : currency.tiers.get(6480)
  const row = {
    code, name: code === 'CNY' ? '人民币（国服）' : currency.name,
    price: number(price), cost: null, stale: !!quote?.stale, combined: currency?.source.kind === 'combined',
    archive: currency?.source.kind === 'archive' ? priceSource(currency.source, true) : ''
  }
  if (!quote) return row
  const cost = toCny(Math.round(price * 100), quote.rate)
  const diff = cost - benchmark
  const change = Math.abs(diff / benchmark * 100).toFixed(2)
  return {
    ...row, cost, cny: money(cost), date: quote.date,
    ratio: `${(cost / benchmark * 100).toFixed(2)}%`,
    change: code === 'CNY' ? '基准' : diff === 0 ? '持平' : `${diff < 0 ? '−' : '+'}${change}%`,
    difference: diff === 0 ? '与基准持平' : `比基准${diff < 0 ? '低' : '高'} ${money(Math.abs(diff))} 元`
  }
}

function detail (row, amount, quote) {
  const { code, name, price } = row
  const title = `${name}（${code}）· 统一参考价`
  if (code === 'CNY') return `${title}\n人民币基准 ¥${row.cny}（100%），无需换汇。${amount === null ? '' : `\n指定金额：${money(amount)} 元`}`
  const market = markets[code]
  const lines = [title, quote ? `同档 ${price} ${code} ≈ ${row.cny} 元` : `同档 ${price} ${code}，暂无有效汇率。`]
  if (quote) {
    lines.push(`${row.difference}，相当于 648 元的 ${row.ratio}`)
    if (amount !== null) {
      const result = toCny(Math.round(amount * 100), quote.rate)
      lines.push(`指定金额：${number(amount)} ${code} ${result === 0 ? '< 0.01' : `≈ ${money(result)}`} 元`)
    }
  }
  lines.push(`直充档位 → ${code}`, ...Array.from(market.tiers, ([tier, value]) => `${tier} → ${number(value)}`),
    `月卡 ${number(market.month)} · 基础战令 ${number(market.pass[0])} · 高级战令 ${number(market.pass[1])}`)
  if (market.upgrade) lines.push(`战令升级 ${number(market.upgrade)}`)
  lines.push(`基准来源：${priceSource(market.source)}`)
  if (row.combined) lines.push(market.source.label)
  if (quote) lines.push(`汇率：${quote.date} · ${rateSource(code)}${row.stale ? '（缓存）' : ''}`)
  lines.push('三款游戏共用估价，实际标价可能不同。')
  return lines.join('\n')
}

export async function rateQuery (args = '', get = getPayRate) {
  const input = args.normalize('NFKC').trim()
  const quoteFor = code => code === 'CNY' ? { rate: 1 } : get(code, true)
  if (input === '帮助') return { text: rateHelp }
  if (input && !['全部', '列表', '总览', '648', '648档', '648元档'].includes(input)) {
    const { code, amount, error } = parseInput(input)
    if (error) return { text: `${error}\n示例：#充值汇率 日元` }
    const q = await quoteFor(code)
    return { text: detail(comparison(code, q), amount, q) }
  }
  const codes = Object.keys(catalog)
  const items = await Promise.all(codes.map(async code => comparison(code, await quoteFor(code))))
  const rows = items.filter(r => r.cost !== null).sort((a, b) => a.cost - b.cost || a.code.localeCompare(b.code))
  const missing = items.filter(r => r.cost === null).map(r => r.code)
  if (rows.length === 1) return { text: '648 元档比价暂不可用：所有外币均无有效汇率，请稍后重试。' }
  const dates = [...new Set(rows.map(r => r.date).filter(Boolean))].sort()
  const period = dates.length === 1 ? dates[0] : `${dates[0]} 至 ${dates.at(-1)}`
  const note = [
    rows.some(r => r.archive) ? '里拉按 StarDB 历史价折算，非当前 PC 报价。' : '',
    '三款游戏共用估价。* 为同区综合参考。'
  ].join('')
  const providers = [...new Set(rows.filter(r => r.code !== 'CNY').map(r => rateSource(r.code)))].join(' / ')
  const text = [
    `国际服 · 648 元档比价 · 人民币从低到高 · 汇率 ${period} · ${providers}`,
    ...rows.map(r => `${r.name}${r.archive ? `（${r.archive}）` : r.combined ? '*' : ''} ${r.price} ${r.code} · ¥${r.cny}（${r.change}）${r.stale ? ' 缓存' : ''}`),
    missing.length ? `暂无报价，不参与排序：${missing.join('、')}` : '', note
  ].filter(Boolean).join('\n')
  return { text, overview: { saveId: 'payRate', rows, period, providers, note, missing: missing.join('、'), total: codes.length } }
}
