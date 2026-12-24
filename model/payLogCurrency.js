// 国际服参考价（2026-12）。日元沿用日本区充值中心/PC，其他币种参考对应区服商店，详见 README。
// 六档依次为 60、300、980、1980、3280、6480；小月卡与 300 档同价。未核价商品不跨币种套价。
import path from 'node:path'
import { PayError, games } from './payLogRequest.js'

export const DEFAULT_CURRENCY = 'JPY'
const amounts = [60, 300, 980, 1980, 3280, 6480]
function prices (tiers, basic, premium, upgrade = null, gifts = []) {
  return { tiers: new Map(amounts.map((n, i) => [n, tiers[i]])), month: tiers[1], pass: [basic, premium], upgrade, gifts }
}
const yen = [120, 610, 1840, 3680, 6100, 12000]
const usd = [0.99, 4.99, 14.99, 29.99, 49.99, 99.99]
const twd = [33, 170, 490, 990, 1690, 3290]
const hkd = [8, 38, 118, 228, 388, 788]
const krw = [1200, 5900, 19000, 37000, 65000, 119000]
const thb = [35, 179, 549, 1100, 1800, 3700]
const lira = [41.99, 209.99, 629.99, 1259.99, 2099.99, 4199.99]
const cny = [6, 30, 98, 198, 328, 648]

// 这里的档位和战令价格是当地货币，不是从日元换算的外币数值。
export const markets = {
  JPY: {
    name: '日元', region: '日本', aliases: ['日圆', '日幣', '日币', '日区', '日本区'],
    gs: prices(yen, 1220, 2440, 1480), sr: prices(yen, 1220, 2480),
    zzz: prices(yen, 1220, 2480, 1480, [120, 610, 1220, 1840, 1840, 1840])
  },
  USD: {
    name: '美元', region: '美国', aliases: ['美金', '美区', '美服'],
    gs: prices(usd, 9.99, 19.99, 11.99), sr: prices(usd, 9.99, 19.99, 11.99),
    zzz: prices(usd, 9.99, 19.99, null, [0.99, 4.99, 9.99, 14.99, 14.99, 14.99])
  },
  EUR: {
    name: '欧元', region: '德国', aliases: ['欧洲', '欧区', '欧盟', '欧元区'],
    gs: prices([1.09, 5.49, 16.99, 32.99, 54.99, 109.99], 10.99, 21.99, 13.99),
    sr: prices([0.99, 5.99, 17.99, 34.99, 59.99, 99.99], 9.99, 20.99),
    zzz: prices(usd, 9.99, 19.99, null, [0.99, 4.99, 9.99, 14.99, 14.99, 14.99])
  },
  HKD: {
    name: '港币', region: '香港', aliases: ['港幣', '港元', '港区', '中国香港'],
    gs: prices([8, 38, 118, 238, 398, 788], 78, 158), sr: prices(hkd, 78, 148, 88),
    zzz: prices(hkd, 78, null, null, [8, 38, 78, 118, 118, 118])
  },
  TWD: {
    name: '新台币', region: '台湾', aliases: ['台币', '台幣', '新臺幣', '新台幣', '台区', '臺灣', '中国台湾', 'NTD'],
    gs: prices(twd, 330, 670, 390), sr: prices(twd, 330, 670),
    zzz: prices(twd, 330, null, null, [33, 170, 330, 490, 490, 490])
  },
  KRW: {
    name: '韩元', region: '韩国', aliases: ['韩币', '韓元', '韩区'],
    gs: prices([1400, 7100, 22000, 44000, 75000, 141000], 14000, 28000, 18000),
    sr: prices(krw, 12000, 25000), zzz: prices(krw, 12000, null, null, [1200, 5900, 12000, 19000, 19000, 19000])
  },
  THB: {
    name: '泰铢', region: '泰国', aliases: ['泰币', '泰区'],
    gs: prices(thb, 349, 729, 429), sr: prices(thb, 349, 729),
    zzz: prices(thb, 349, null, null, [35, 179, 349, 549, 549, 549])
  },
  TRY: {
    name: '土耳其里拉', region: '土耳其', aliases: ['里拉', '土区', '土耳其币'],
    gs: prices([42.99, 214.99, 649.99, 1289.99, 2149.99, 4299.99], 429.99, 859.99, 519.99),
    sr: prices(lira, 419.99, 839.99), zzz: prices(lira, 419.99, null, null, [41.99, 209.99, 419.99, 629.99, 629.99, 629.99])
  },
  CNY: {
    name: '人民币', region: '国服', aliases: ['RMB', '人民币参考价', '国服参考价', '中国大陆'],
    gs: prices(cny, 68, 128, 78), sr: prices(cny, 68, 128, 78),
    zzz: prices(cny, 68, 128, 78, [6, 30, 68, 98, 98, 98])
  }
}

export const giftNames = [
  [/^(?:丽都迎新|麗都迎新)(?:礼盒|禮盒)?$|^ウェルカム・エリーギフトボックス$|^Eridu Welcome Gift$/i, '丽都迎新'],
  [/^(?:诚挚邀约|誠摯邀約)(?:礼盒|禮盒)?$|^真摯なる招待ギフトボックス$/i, '诚挚邀约'],
  [/^(?:青睐邀约|青睞邀約)(?:礼盒|禮盒)?$|^熱望の招待ギフトボックス$|^Favored Invitation Gift$/i, '青睐邀约'],
  [/^(?:独家邀约|獨家邀約)(?:礼盒|禮盒)?$|^独占招待ギフトボックス$|^Exclusive Invitation Gift$/i, '独家邀约'],
  [/^(?:盛景邀约|盛景邀約)(?:限定)?(?:礼盒|禮盒)$/, '盛景邀约'],
  [/^(?:重映邀约|重映邀約)(?:限定)?(?:礼盒|禮盒)$/, '重映邀约']
]

export function currencyCode (input) {
  const text = input.normalize('NFKC').trim().toUpperCase()
  return Object.keys(markets).find(k => [k, markets[k].name, markets[k].region, ...markets[k].aliases].includes(text))
}

export const currencyList = Object.entries(markets).map(([k, m]) => `${m.name} ${k}`).join('、')

// 只接受 currentRole 校验后的角色，设置独立于流水，即使从未拉取过消费记录也可保存。
export function preferenceFile (root, { owner, game, region, uid, overseas }) {
  if (!overseas || !Object.hasOwn(games, game) || !/^\d{6,10}$/.test(uid) || !/^[\w-]+$/.test(region) ||
    !owner || owner === '.' || owner === '..' || /[\\/\0]/.test(owner)) throw new PayError('仅支持本人已登录的国际服角色')
  return path.join(root, 'preferences', game, region, encodeURIComponent(owner), `${uid}.yaml`)
}

export function readPreference (config) {
  if (config.currency == null) return { code: DEFAULT_CURRENCY, custom: false }
  if (typeof config.currency !== 'string' || !Object.hasOwn(markets, config.currency)) {
    throw new PayError('充值币种设置异常，请重新设置或发送「重置充值货币」')
  }
  return { code: config.currency, custom: true }
}
