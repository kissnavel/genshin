// 国际服共用一张地区估价表。每行依次是 60 / 300 / 980 / 1980 / 3280 / 6480、月卡、基础战令、高级战令。
// 来源只说明基准价的出处，不代表三款游戏均实测同价。未单独核价的升级或礼包不推算。
const web = {
  kind: 'snapshot', date: '2026-11-27', label: '原神网页充值中心各档对照',
  url: 'https://buffget.com/zh-CN/news/genshin-impact-8-percent-bonus-coupon-dec-15-2026-guide'
}
const verified = (label, url, ...checks) => ({ kind: 'verified', label, url, checks })
const starDB = 'https://stardb.gg/zh-cn/posts/oneiric-shard-prices'
const crystals = 'https://genshin-impact.fandom.com/wiki/Genesis_Crystal'
// 同区组合价：部分档位只能用地区汇总表补齐，并非九项都在 PC 上直接观察到。
const combined = (label, url, ...checks) => ({ kind: 'combined', label, url, checks })

export const regionPrices = {
  // 特例：按 StarDB 土耳其行原值估算。日期是文章更新时间，不是官网实时采价日。
  TRY: {
    prices: [29.99, 149.99, 459.99, 919.99, 1499.99, 2999.99, 149.99, 299.99, 599.99],
    source: {
      kind: 'archive', date: '2024-07-10', url: starDB,
      label: 'StarDB 土耳其九项历史价（文章 2024-07 更新），未区分官网或内购，非当前 PC 报价'
    }
  },
  JPY: {
    // 原神高级纪行 2440；按星铁和绝区零一致的 2480 统一，不取平均值。
    prices: [120, 610, 1840, 3680, 6100, 12000, 610, 1220, 2480],
    gifts: [120, 610, 1220, 1840],
    source: verified('日区充值中心价目；高级战令采用两款一致的 2480，原神参考价 2440',
      'https://gamewith.jp/zenless/456377', ['原神网页九项', web.url], ['星铁地区九项', starDB],
      ['星铁日区直充与月卡', 'https://ultra-pay.co.jp/arekore/2227/'],
      ['日语 Wiki 战令', 'https://wikiwiki.jp/star-rail/ナナシの勲功'], ['Game8 月卡和战令', 'https://game8.jp/houkaistarrail/525195'])
  },
  USD: {
    prices: [0.99, 4.99, 14.99, 29.99, 49.99, 99.99, 4.99, 9.99, 19.99],
    upgrade: 11.99, gifts: [0.99, 4.99, 9.99, 14.99, 14.99],
    source: {
      kind: 'observed', date: '2026-12-24', label: '原神及绝区零官网美元快照，星铁 PC 和地区资料复核',
      url: 'https://sdk.hoyoverse.com/payment/genshin/index.html',
      checks: [
        ['绝区零官网', 'https://sdk.hoyoverse.com/payment/zenless/index.html'],
        ['星铁 PC 直购六档', 'https://honkai-star-rail.fandom.com/wiki/Oneiric_Shard'], ['星铁地区九项', starDB],
        ['月卡与基础战令', 'https://game8.co/games/Honkai-Star-Rail/archives/412795'],
        ['战令与升级', 'https://honkai-star-rail.fandom.com/wiki/Nameless_Honor/2026-12-23']
      ]
    }
  },
  EUR: {
    prices: [0.99, 4.99, 14.99, 29.99, 49.99, 99.99, 4.99, 9.99, 19.99],
    source: verified('德国原神官网六档及战令，月卡取 PC 玩家记录',
      'https://buffget.com/news/genshin-impact-december-2026-calendar-7-3-livestream-times-7-2-deadlines-official-giveaways',
      ['PC 月卡与普通纪行（2021）', 'https://forum.gamespodcast.de/threads/runde-349-anatomie-eines-erfolges.7754/#post-196318'],
      ['PC 月卡（2022）', 'https://www.gutefrage.net/frage/genshin-impact-ps4-preise'])
  },
  KRW: {
    prices: [1200, 5900, 19000, 37000, 65000, 119000, 5900, 12000, 25000], upgrade: 15000,
    source: verified('原神韩元 PC 直购六档', 'https://genshin-impact.fandom.com/wiki/Genesis_Crystal',
      ['韩区官方购买价九项（2025-01-02）', 'https://kin.naver.com/qna/detail.naver?d1id=2&dirId=210&docId=479869142&enc=utf8#answer2'],
      ['PC 纪行两档及升级', 'https://dark.namu.moe/w/원신/기행#s-2.1'])
  },
  IDR: { source: web, prices: [16500, 81000, 255000, 489000, 815000, 1629000, 81000, 162000, 335000] },
  PHP: { source: web, prices: [55, 280, 830, 1670, 2800, 5500, 280, 560, 1110] },
  BRL: { source: web, prices: [4.90, 25.90, 76.90, 154.90, 254.90, 499.90, 25.90, 49.90, 99.90] },
  HKD: {
    prices: [8, 38, 118, 228, 388, 788, 38, 78, 158],
    source: combined('星铁港区六档与月卡；原神官网玩家记录补两档战令，6480 同为 788', starDB,
      ['港区官网购买记录（公开索引）', 'https://ngabbs.com/read.php?page=1&tid=30991730&rand=811'])
  },
  TWD: {
    prices: [33, 170, 490, 990, 1690, 3290, 170, 330, 670],
    source: combined('星铁台区九项；原神 PC 玩家记录核对最高档、月卡及基础战令', starDB,
      ['PC 月卡 170、纪行 330、最高档 3290', 'https://www.pttweb.cc/bbs/C_Chat/M.1683627265.A.CE4'],
      ['官方档位对照', 'https://www.pttweb.cc/bbs/MiHoYo/M.1630207470.A.A4A'],
      ['两档纪行讨论', 'https://pttcomics.com/C_Chat/t/46106627?sort=msg'])
  },
  THB: {
    prices: [35, 179, 549, 1100, 1800, 3700, 179, 349, 729],
    source: verified('泰区 miHoYo 网页与游戏内九项价格（2022，已含当地税费）',
      'https://beta.byteside.one/gaming/fillup-compare-genshin/', ['星铁泰区九项一致', starDB],
      ['原神六档', crystals])
  },
  MYR: {
    prices: [3.90, 19.90, 59.90, 129.90, 199.90, 399.90, 19.90, 39.90, 79.90],
    source: verified('原神 MYR - PC 六档，首档取 3.90，不取星铁表中的 4.90', crystals,
      ['当地玩家的月卡及两档战令记录', 'https://forum.lowyat.net/topic/5034282/+640'],
      ['星铁月卡、战令及后五档核对', starDB])
  },
  SGD: {
    prices: [1.48, 6.98, 21.98, 44.98, 68.98, 148.98, 6.98, 14.98, 29.98],
    source: combined('原神含 PC 的新加坡六档；月卡与两档战令采用星铁地区表，战令未独立核实平台',
      crystals + '?diff=1367519&oldid=1367350', ['星铁月卡、两档战令', starDB],
      ['新加坡玩家月卡记录', 'https://forums.hardwarezone.com.sg/threads/gpgt-genshin-impact-is-everywhere.6393907/page-6'])
  },
  GBP: {
    prices: [0.99, 4.99, 14.99, 29.99, 49.99, 99.99, 4.99, 9.99, 19.99],
    source: verified('绝区零 Wiki 英镑 PC 六档', 'https://zenless-zone-zero.fandom.com/wiki/Monochrome_Market#Regional_Pricing',
      ['英区月卡和两档战令', 'https://www.pocketgamer.com/genshin-impact/which-microtransactions-should-you-buy-in-genshin-impact-if-any/'],
      ['星铁英国九项一致', starDB])
  },
  AUD: {
    prices: [1.49, 7.99, 22.99, 46.99, 79.99, 159.99, 7.99, 14.99, 29.99],
    source: combined('原神 AUD - PC 六档（最高档 159.99）；星铁地区表补月卡与战令，非同一游戏整套实测',
      crystals + '?commentId=4400000000000513748#AUD_-_PC', ['星铁月卡与战令，直充价有差异', starDB],
      ['澳区战令价格对照（公开索引）', 'https://www.buffget.com/zh-CN/news/honkai-star-rail-oneiric-shards-top-up-dollar027-per-pull'])
  },
  RUB: {
    prices: [99, 449, 1390, 2790, 4690, 8990, 449, 899, 1790],
    source: verified('绝区零 Wiki 卢布 PC 直购六档', 'https://zenless-zone-zero.fandom.com/wiki/Monochrome_Market#Regional_Pricing',
      ['俄语攻略摘录的游戏官方商店九项', 'https://donatov.blog/post/donat-v-zenless-zone-zero-bp-podpiska-monohromy-i-platnye-nabory-v-zzz'],
      ['月卡与两档战令的官方标价对照', 'https://habr.com/ru/companies/ggsel_marketplace/articles/1111290/'])
  }
}
