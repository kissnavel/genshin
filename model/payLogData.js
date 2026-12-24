import { games, PayError } from './payLogRequest.js'
import { getPayRate } from './payLogRate.js'
import { DEFAULT_CURRENCY, markets, giftNames } from './payLogCurrency.js'

// 区分付费货币、月卡与战令，不能从原石/星琼/菲林奖励反推战令。
const products = {
  gs: { month: '空月祝福', monthly: /购买空月祝福|空月祝福购买/, passes: ['珍珠纪行', '珍珠之歌'], logo: 'img/other/原神.png' },
  sr: { month: '列车补给', monthly: /列车补给(?:凭证)?购买|购买列车补给/, passes: ['无名荣勋', '无名奖章'], logo: 'StarRail/img/other/logo.png' },
  zzz: { month: '绳网会员', monthly: /绳网会员购买|购买绳网会员/, passes: ['成长计划', '典藏计划'], logo: 'ZZZero/img/other/logo.png' }
}
const tiers = [
  [648, 6480, 8080, 12960], [328, 3280, 3880, 6560], [198, 1980, 2240, 3960],
  [98, 980, 1090, 1960], [30, 300, 330, 600], [6, 60, 120]
]
// 普通到账、含赠送到账与首充双倍映射到同一商品，不能把赠送部分再算一单。
const unitPrice = new Map(tiers.flatMap(([price, ...amounts]) => amounts.map(amount => [amount, { price, base: amounts[0] }])))
const osLabels = {
  gs: {
    month: /空月祝福|空月の祝福|Blessing of the Welkin Moon/i,
    pass: [/珍珠纪行|珍珠紀行|天空紀行|Gnostic Hymn/i, /珍珠之歌|真珠の歌|Gnostic Chorus/i],
    upgrade: /纪行成歌|紀行成歌|Gnostic Chorus Upgrade/i
  },
  sr: {
    month: /列车补给|列車補給|Express Supply Pass/i,
    pass: [/无名(?:客的)?荣勋|無名(?:客的)?榮勳|ナナシビトの褒章|Nameless Glory/i, /无名(?:客的)?奖章|無名(?:客的)?獎章|ナナシビトの勲章|Nameless Medal/i],
    upgrade: /荣勋授章|榮勳授章|栄誉の勲章|Honor Badge/i
  },
  zzz: {
    month: /绳网会员|繩網會員|インターノット会員|Inter-Knot Membership/i,
    pass: [/成长计划|成長計劃|成長計畫|成長プラン|Growth Plan/i, /典藏计划|典藏計劃|典藏計畫|プレミアムプラン|Premium Plan/i],
    upgrade: /计划升级|計劃升級|計畫升級|Plan Upgrade/i
  }
}
const topUp = /^(?:充值|购买获取|购买获得|直接购买|(?:创世结晶|古老梦华|菲林底片)充值|充值(?:获得|获取)(?:创世结晶|古老梦华|菲林底片)?)$/
const osTopUp = /^(?:儲值|直接購買|購買獲得|チャージ|購入|直接購入|Top[ -]?Up|Direct Purchase|Purchase|Purchased)$/i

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

function classify (game, { kind, label, amount }, prices) {
  const product = products[game]
  const os = prices && osLabels[game]
  if (os) {
    label = label.normalize('NFKC').replace(/[「」『』“”]/g, '').trim()
    if (kind === 'income' && amount <= 0) return null
    if (/赠送|贈送|补偿|補償|退款|返还|返還|退还|奖励|獎勵|每日|补发|返金|refund|compensation|bonus|free/i.test(label)) return { unknown: '其他入账' }
    if (kind === 'gift') {
      const index = giftNames.findIndex(([pattern]) => pattern.test(label.replace(/^(?:购买|購買)/, '')))
      const price = prices.gifts[index]
      return price ? { title: giftNames[index][1], price } : { unknown: '礼包' }
    }
    if (kind === 'pass') {
      if (os.upgrade.test(label) || /进阶|進階|升级|升級|补差|補差|升档|アップグレード|upgrade/i.test(label)) {
        const price = prices.upgrade
        return price && (os.upgrade.test(label) || os.pass.some(re => re.test(label)))
          ? { title: '战令升级', price } : { unknown: '战令升级' }
      }
      const index = os.pass.findIndex(re => re.test(label))
      const price = prices.pass[index]
      return price ? { title: product.passes[index], price } : { unknown: '战令' }
    }
    if (amount === 300 && os.month.test(label)) return { title: product.month, price: prices.month }
  }
  if (kind === 'gift') return { unknown: '礼包' }
  if (kind === 'pass') {
    if (/进阶|升级|补差|升档|upgrade/i.test(label)) return { unknown: '战令升级' }
    const name = label.replace('无名客的', '无名')
    const index = product.passes.findIndex(pass => name.includes(pass))
    if (index < 0) return { unknown: '战令' }
    return { title: product.passes[index], price: index === 0 ? 68 : 128 }
  }
  if (amount <= 0) return null
  if (!os && amount === 300 && product.monthly.test(label)) return { title: product.month, price: 30 }
  const tier = unitPrice.get(amount)
  if (tier && (topUp.test(label) || (os && osTopUp.test(label)))) {
    if (!os) return { title: `${tier.price} 元档`, price: tier.price }
    const price = prices.tiers.get(tier.base)
    if (price) return { title: `${tier.base} ${games[game].currency}`, price }
  }
  // 其他、赠送以及不认识的数量只保留记录，不按数量除以 10 猜价格。
  return { unknown: '其他入账' }
}

export function summarize (data, rate = null, code = DEFAULT_CURRENCY) {
  const game = data.game || 'gs'
  const overseas = data.overseas === true && Array.isArray(data.rows)
  if (overseas && !Object.hasOwn(markets, code)) throw new PayError('不支持该充值币种')
  const prices = overseas ? markets[code][game] : null
  const months = new Map()
  const categories = new Map()
  const unknown = []
  let currency = 0
  let total = 0
  function add (month, title, price, count = 1) {
    if (!Number.isSafeInteger(count) || count <= 0) return
    const item = categories.get(title) || { name: title, count: 0, value: 0 }
    // 国际服按原币百分之一单位累加，避免 99.99 等价格累加后的浮点误差。
    const subtotal = (overseas ? Math.round(price * 100) : price) * count
    item.count += count
    item.value += subtotal
    categories.set(title, item)
    months.set(month, (months.get(month) || 0) + subtotal)
    total += subtotal
  }
  if (Array.isArray(data.rows)) {
    for (const row of data.rows) {
      const item = classify(game, row, prices)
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
  if (!overseas) return { game, bars, pie, total, currency, max, unknown }

  if (code === 'CNY') rate = 1
  const converted = Number.isFinite(rate) && rate > 0
  const scale = converted ? BigInt(Math.round(rate * 1e8)) : 100000000n
  const convert = minor => Number((BigInt(minor) * scale + 50000000n) / 100000000n) / 100
  for (const bar of bars) {
    bar.original = bar.sales / 100
    bar.sales = convert(bar.sales)
  }
  for (const item of pie) {
    item.original = item.value / 100
    item.value = convert(item.value)
  }
  return { game, bars, pie, total: convert(total), currency, max, unknown, original: total / 100, converted }
}

export function reportData (data, quote = null, { code = DEFAULT_CURRENCY, custom = false } = {}) {
  const rate = quote?.base && quote.base !== code ? null : quote?.rate
  const { game, bars, pie, total, currency, max, unknown, original, converted } = summarize(data, rate, code)
  const { name, currency: unit } = games[game]
  const legacy = !Array.isArray(data.rows)
  const overseas = original !== undefined
  const market = overseas ? markets[code] : null
  const date = data.updated ? new Date(data.updated).toISOString().slice(0, 10) : ''
  const local = amount => `${amount.toLocaleString('zh-CN', { maximumFractionDigits: 2 })} ${market.name}`
  const money = amount => !overseas ? `¥${amount}` : converted ? `¥${amount.toFixed(2)}` : local(amount)
  const showBoth = converted && code !== 'CNY'
  const basis = ['JPY', 'KRW'].includes(code) ? 100 : 1
  let rateText = ''
  if (overseas) {
    if (code === 'CNY') rateText = '采用国服人民币标价作为参考，无需换汇'
    else if (!converted) rateText = `汇率暂不可用，本次只显示${market.name}估价`
    else rateText = `${basis} ${market.name} ≈ ${(rate * basis).toFixed(4)} 元 · ${quote.date} ${code === 'TWD' ? 'Frankfurter' : 'ECB'}${quote.stale ? '（缓存）' : ''}`
  }
  return {
    game, uid: data.uid, saveId: `${game}-${data.uid}`, overseas, rateText,
    title: `${name} · ${overseas ? '国际服' : '国服'}`, logo: products[game].logo,
    status: legacy ? '旧版存档 · 未记录年份' : `更新于 ${date} UTC`,
    priceBasis: overseas ? `${market.region}参考价 · ${code}（${custom ? '自选' : '默认'}）` : '',
    amountUnit: overseas && !converted ? market.name : '元',
    total: max ? money(total) : '—', originalTotal: max && showBoth ? local(original) : '',
    unit, currency, peak: max?.type || '—', peakAmount: max ? money(max.sales) : '—',
    categories: pie.map(item => ({ ...item, display: money(item.value), originalLabel: showBoth ? local(item.original) : '' })),
    barData: JSON.stringify(bars.slice(-12)), pieData: JSON.stringify(pie),
    unknown: unknown.slice(-8).reverse(), unknownCount: unknown.length,
    notice: legacy ? '旧版估算，仅供参考；发送更新充值记录可重新查询。'
      : overseas ? `仅按${market.region}参考价估算全部已识别记录。${showBoth ? '统一采用本次汇率，非购买日汇率。' : ''}不代表实际扣款，未计渠道差价、折扣、税费及退款。`
        : '仅统计已保存、可识别的记录。按国服人民币标价估算，不代表实际支付金额或账号终身消费。'
  }
}

export async function renderImgData (data, preference) {
  const { default: Base } = await import('./base.js')
  const base = new Base()
  base.model = 'payLog'
  const quote = data.overseas === true && Array.isArray(data.rows) ? await getPayRate(preference?.code) : null
  return { ...base.screenData, ...reportData(data, quote, preference) }
}
