import fs from 'node:fs'
import path from 'node:path'
import { PayError, games } from './payLogRequest.js'
import { regionPrices } from './payLogPrices.js'

export const DEFAULT_CURRENCY = 'JPY'
const amounts = [60, 300, 980, 1980, 3280, 6480]
const currencies = {
  JPY: ['日元', '日本', '日圆', '日幣', '日币', '日区', '日本区'],
  USD: ['美元', '美国', '美金', '美区', '美服'],
  EUR: ['欧元', '德国', '欧洲', '欧区', '欧盟', '欧元区'],
  KRW: ['韩元', '韩国', '韩币', '韓元', '韩区'],
  IDR: ['印尼卢比', '印度尼西亚', '印尼', '印尼盾'],
  PHP: ['菲律宾比索', '菲律宾', '菲币', '菲比索'],
  BRL: ['巴西雷亚尔', '巴西', '雷亚尔', '巴西币'],
  RUB: ['卢布', '俄罗斯', '俄罗斯卢布', '俄区', '俄卢布'],
  HKD: ['港币', '香港', '港幣', '港元', '港区', '中国香港'],
  TWD: ['新台币', '台湾', '台币', '台幣', '新臺幣', '新台幣', '新台币元', '台区', '臺灣', '中国台湾', 'NTD'],
  THB: ['泰铢', '泰国', '泰币', '泰区'],
  TRY: ['土耳其里拉', '土耳其', '里拉', '土区', '土耳其币', '土耳其里拉币', '土币', 'TL', '₺'],
  MYR: ['马币', '马来西亚', '马来林吉特', '马来西亚林吉特', '林吉特', '令吉', '马来西亚令吉', '马区', 'RM'],
  SGD: ['新加坡元', '新加坡', '新币', '新元', '新加坡币', '坡币', '新加坡区'],
  GBP: ['英镑', '英国', '英磅', '英区', '英国区'],
  AUD: ['澳元', '澳大利亚', '澳币', '澳洲', '澳大利亚元', '澳区']
}

// 价格与汇率都以币种为键，游戏只负责把流水识别成商品。
export const markets = Object.create(null)
for (const [code, { prices, source, upgrade, gifts = [] }] of Object.entries(regionPrices)) {
  if (!Object.hasOwn(currencies, code) || !source?.url?.startsWith('https://') ||
    !['observed', 'snapshot', 'verified', 'combined', 'archive'].includes(source.kind) ||
    (source.kind === 'archive' && (!source.label || !/^\d{4}-\d{2}-\d{2}$/.test(source.date))) ||
    (['verified', 'combined'].includes(source.kind) && !source.checks?.length) || !Array.isArray(prices) ||
    prices.length !== 9 || !Array.from(prices).every(v => Number.isFinite(v) && v > 0)) {
    throw new Error(`国际服参考价目不完整：${code}`)
  }
  const [name, region, ...aliases] = currencies[code]
  markets[code] = {
    name, region, aliases, source, upgrade, gifts,
    tiers: new Map(amounts.map((n, i) => [n, prices[i]])), month: prices[6], pass: prices.slice(7)
  }
}

const sourceLabels = {
  observed: ['直读', '官网直读快照'],
  snapshot: ['历史', '官网历史记录'],
  verified: ['互证', '官网或 PC 直购与地区资料互证'],
  combined: ['综合', '同区综合参考，部分档位未单独核实 PC 标价']
}
export function priceSource (source, short = false) {
  if (source.kind === 'archive') return short ? `${source.date.slice(0, 7)} 旧价` : source.label
  const [tag, label] = sourceLabels[source.kind]
  if (short) return tag
  return source.date ? label + ' · ' + source.date : label
}

export const giftNames = [
  [/^(?:丽都迎新|麗都迎新)(?:礼盒|禮盒)?$|^ウェルカム・エリーギフトボックス$|^Eridu Welcome Gift$/i, '丽都迎新'],
  [/^(?:诚挚邀约|誠摯邀約)(?:礼盒|禮盒)?$|^真摯なる招待ギフトボックス$/i, '诚挚邀约'],
  [/^(?:青睐邀约|青睞邀約)(?:礼盒|禮盒)?$|^熱望の招待ギフトボックス$|^Favored Invitation Gift$/i, '青睐邀约'],
  [/^(?:独家邀约|獨家邀約)(?:礼盒|禮盒)?$|^独占招待ギフトボックス$|^Exclusive Invitation Gift$/i, '独家邀约'],
  [/^(?:盛景邀约|盛景邀約)(?:限定)?(?:礼盒|禮盒)$|^Grand Vista Invitation Limited Gift$/i, '盛景邀约']
]

export function currencyCode (input, catalog = markets) {
  const text = input.normalize('NFKC').trim().toUpperCase()
  return Object.keys(catalog).find(k => [k, catalog[k].name, catalog[k].region, ...catalog[k].aliases].includes(text))
}
export const currencyList = Object.entries(markets).map(([k, m]) => {
  const note = m.source.kind === 'archive' ? `（${priceSource(m.source, true)}）` : ''
  return `${m.name} ${k}${note}`
}).join('、')

// 仅在验证本人国际服登录后调用。共享设置与角色流水分开；重置写 null，不能让旧设置复活。
export function preferenceFile (root, { owner, overseas }) {
  if (!overseas || !owner || owner === '.' || owner === '..' || /[\\/\0]/.test(owner) || /^[A-Za-z]:/.test(owner)) {
    throw new PayError('仅支持本人已登录的国际服用户')
  }
  return path.join(root, 'preferences', 'shared', `${encodeURIComponent(owner)}.yaml`)
}

function entries (dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }) } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

// 仅从旧版分游戏目录中读取当前用户自己的偏好，不遍历他人目录，也不读取流水。
function legacyCurrency (root, owner, load) {
  const codes = new Set()
  for (const game of Object.keys(games)) {
    const base = path.join(root, 'preferences', game)
    for (const region of entries(base)) {
      if (!region.isDirectory() || !/^[\w-]+$/.test(region.name)) continue
      const dir = path.join(base, region.name, encodeURIComponent(owner))
      for (const file of entries(dir)) {
        if (!file.isFile() || !/^\d{6,10}\.yaml$/.test(file.name)) continue
        const code = load(path.join(dir, file.name)).currency
        if (code != null) codes.add(code)
      }
    }
  }
  if (codes.size > 1) throw new PayError('原来设置了多种充值货币，请发送「#充值货币 美元」等指令统一选择，或「#充值货币 重置」恢复日元。原记录未改。')
  return codes.values().next().value
}

export function readPreference (root, role, load) {
  const file = preferenceFile(root, role)
  const code = fs.existsSync(file) ? load(file).currency : legacyCurrency(root, role.owner, load)
  if (code == null) return { code: DEFAULT_CURRENCY, custom: false }
  if (typeof code !== 'string' || !Object.hasOwn(markets, code)) {
    throw new PayError('原币种不在统一价目表中，请发送「#充值货币列表」重新选择，或「#充值货币 重置」恢复日元。原记录未改。')
  }
  return { code, custom: true }
}
