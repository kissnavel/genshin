import { games, PayError } from './payLogRequest.js'

// 价格是国服档位，不是渠道实付。区分付费货币、月卡与战令，不能从原石/星琼/菲林奖励反推战令。
const products = {
  gs: { month: '空月祝福', monthly: /购买空月祝福|空月祝福购买/, passes: ['珍珠纪行', '珍珠之歌'], logo: 'img/other/原神.png' },
  sr: { month: '列车补给', monthly: /列车补给(?:凭证)?购买|购买列车补给/, passes: ['无名荣勋', '无名奖章'], logo: 'StarRail/img/other/logo.png' },
  zzz: { month: '绳网会员', monthly: /绳网会员购买|购买绳网会员/, passes: ['成长计划', '典藏计划'], logo: 'ZZZero/img/other/logo.png' }
}
const tiers = [
  [648, 6480, 8080, 12960], [328, 3280, 3880, 6560], [198, 1980, 2240, 3960],
  [98, 980, 1090, 1960], [30, 300, 330, 600], [6, 60, 120]
]
const unitPrice = new Map(tiers.flatMap(([price, ...amounts]) => amounts.map(amount => [amount, price])))

export function mergeRecords (role, saved, fetched) {
  const rows = new Map()
  for (const row of [...saved, ...fetched]) {
    if (!row?.key || !['income', 'pass', 'gift'].includes(row.kind) || typeof row.label !== 'string' ||
      !Number.isSafeInteger(row.amount) || !/^\d{4}-(0[1-9]|1[0-2])-\d{2}/.test(row.time)) {
      throw new PayError('充值记录格式异常，未覆盖原存档')
    }
    rows.set(row.key, row)
  }
  const { game, uid, region, overseas } = role
  return { game, uid, region, overseas, updated: Date.now(), rows: [...rows.values()].sort((a, b) => a.time.localeCompare(b.time)) }
}

function classify (game, { kind, label, amount }) {
  const product = products[game]
  if (kind === 'gift') return { unknown: '礼包' }
  if (kind === 'pass') {
    if (/进阶|升级|补差|升档|upgrade/i.test(label)) return { unknown: '战令升级' }
    const name = label.replace('无名客的', '无名')
    const index = product.passes.findIndex(pass => name.includes(pass))
    if (index < 0) return { unknown: '战令' }
    return { title: product.passes[index], price: index === 0 ? 68 : 128 }
  }
  if (amount <= 0) return null
  if (amount === 300 && product.monthly.test(label)) return { title: product.month, price: 30 }
  const price = unitPrice.get(amount)
  if (price && /^(?:充值|购买获取|购买获得|直接购买|(?:创世结晶|古老梦华|菲林底片)充值|充值(?:获得|获取)(?:创世结晶|古老梦华|菲林底片)?)$/.test(label)) {
    return { title: `${price} 元档`, price }
  }
  // 其他、赠送以及不认识的数量只保留记录，不按数量除以 10 猜价格。
  return { unknown: '其他入账' }
}

export function summarize (data) {
  const game = data.game || 'gs'
  const months = new Map()
  const categories = new Map()
  const unknown = []
  let currency = 0
  let total = 0
  function add (month, title, price, count = 1) {
    if (!Number.isSafeInteger(count) || count <= 0) return
    const item = categories.get(title) || { name: title, count: 0, value: 0 }
    item.count += count
    item.value += price * count
    categories.set(title, item)
    months.set(month, (months.get(month) || 0) + price * count)
    total += price * count
  }
  if (Array.isArray(data.rows)) {
    for (const row of data.rows) {
      const item = classify(game, row)
      if (!item) continue
      if (row.kind === 'income') currency += row.amount
      if (item.unknown) {
        const detail = row.kind === 'income' ? `${row.label || '未知来源'} +${row.amount}` : row.label
        unknown.push(`${row.time.slice(0, 10)} · ${item.unknown} · ${detail || '未注明名称'}`)
      } else {
        add(row.time.slice(0, 7), item.title, item.price)
      }
    }
  } else {
    // 旧档只有月份与档位，不能推断年份，也不能与新流水直接相加。
    const prices = [68, 30, 648, 328, 198, 98, 30, 6]
    const names = ['旧大月卡', '小月卡', ...tiers.map(([price]) => `${price} 元档`)]
    for (const month of data.monthData || []) {
      const text = /^\d{1,2}月$/.test(month.month) ? month.month : '未知月份'
      prices.forEach((price, i) => add(text, names[i], price, Number(month.payNum?.[i])))
    }
    currency = Number(data.crystal) || 0
  }
  const bars = Array.from(months, ([type, sales]) => ({ type, sales }))
  const pie = [...categories.values()].sort((a, b) => b.value - a.value)
  const max = bars.reduce((best, row) => row.sales > (best?.sales || 0) ? row : best, null)
  return { game, bars, pie, total, currency, max, unknown }
}

export async function renderImgData (data) {
  const { default: Base } = await import('./base.js')
  const base = new Base()
  base.model = 'payLog'
  const { game, bars, pie, total, currency, max, unknown } = summarize(data)
  const { name, currency: unit } = games[game]
  const legacy = !Array.isArray(data.rows)
  const date = data.updated ? new Date(data.updated).toISOString().slice(0, 10) : ''
  return {
    ...base.screenData, game, uid: data.uid, saveId: `${game}-${data.uid}`,
    title: `${name} · ${data.overseas ? '国际服' : '国服'}`, logo: products[game].logo,
    status: legacy ? '旧版存档 · 未记录年份' : `更新于 ${date} UTC`,
    total: max ? `¥${total}` : '—', unit, currency, peak: max?.type || '—', peakAmount: max ? `¥${max.sales}` : '—',
    categories: pie, barData: JSON.stringify(bars.slice(-12)), pieData: JSON.stringify(pie),
    unknown: unknown.slice(-8).reverse(), unknownCount: unknown.length,
    notice: legacy ? '旧版估算，仅供参考；发送更新充值记录可重新查询。'
      : '仅统计已保存、可识别的记录。按国服人民币标价估算，不代表实际支付金额或账号终身消费。'
  }
}
