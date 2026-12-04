import plugin from '../../../lib/plugins/plugin.js'
import loader from '../../../lib/plugins/loader.js'

/** 星铁命令前缀 */
const srReg = /^#?(\*|崩坏星穹铁道|星穹铁道|星铁|星轨|穹轨|星穹|崩铁|铁道|sr(?![a-z\d_]))+/
/** 绝区零命令前缀 */
const zzzReg = /^#?(%|％|绝区零|绝区|(?:zzz|3z)(?![a-z\d_]))+/
/** 未定事件簿命令前缀 */
const wdReg = /^#?(&|未定事件簿|未定|wd(?![a-z\d_]))+/
/** 崩坏三命令前缀 */
const bh3Reg = /^#?(！|!|崩坏三|崩三|(?:bh3|bbb)(?![a-z\d_]))+/
/** 崩坏二命令前缀 */
const bh2Reg = /^#?(￥|¥|崩坏学园2|崩坏二|崩二|(?:bh2|bb)(?![a-z\d_]))+/

const gameAliases = [
  [/^#?(?:[，,]|星布谷地|星布|谷地|planet|pet|xbgd|xb)\s*/, 'pet', '星布'],
  [/^#?(?:[。.]|(?:崩坏)?因缘(?:精灵)?|精灵|hna|yyjl|jl)\s*/, 'hna', '因缘']
]

function hasGameRule(e, canonical, suffix) {
  // TRSS 缓存插件实例，Miao 通过 class 为当前消息创建实例。
  for (const entry of loader.priority) {
    try {
      const registered = entry.plugin || new entry.class(e)
      if (!registered.rule?.length) continue
      if (!loader.checkDisable({ name: registered.name, e }) || !loader.filtEvent(e, registered)) continue
      for (const rule of registered.rule) {
        if (rule.event && !loader.filtEvent(e, rule)) continue
        const reg = new RegExp(rule.reg)
        if (!reg.test(canonical)) continue
        // 排除同样匹配无关前缀的通用规则，避免把普通消息转成指令。
        reg.lastIndex = 0
        if (!reg.test(`#无关${suffix}`)) return true
      }
    } catch {
      // 个别插件无法检查时，不影响其他已注册规则。
    }
  }
  return false
}

export class dealReg extends plugin {
  constructor() {
    super({
      name: 'genshin·命令替换',
      dsc: '命令前缀替换',
      event: 'message',
      priority: -Infinity
    })
  }

  accept(e) {
    const { msg } = e
    if (typeof msg !== 'string' || !msg) return

    if (srReg.test(msg)) {
      e.game = 'sr'
      e.msg = e.msg.replace(srReg, '#星铁')
    } else if (zzzReg.test(e.msg)) {
      e.game = 'zzz'
      e.msg = e.msg.replace(zzzReg, '#绝区零')
    } else if (wdReg.test(e.msg)) {
      e.game = 'wd'
      e.msg = e.msg.replace(wdReg, '#未定')
    } else if (bh3Reg.test(e.msg)) {
      e.game = 'bh3'
      e.msg = e.msg.replace(bh3Reg, '#崩三')
    } else if (bh2Reg.test(e.msg)) {
      e.game = 'bh2'
      e.msg = e.msg.replace(bh2Reg, '#崩二')
    } else {
      for (const [prefix, game, name] of gameAliases) {
        const match = prefix.exec(msg)
        if (!match) continue
        const suffix = msg.slice(match[0].length)
        const canonical = `#${name}${suffix}`
        if (suffix && hasGameRule(e, canonical, suffix)) {
          e.game = game
          e.msg = canonical
        }
        break
      }
    }
  }
}
