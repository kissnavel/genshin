import plugin from '../../../lib/plugins/plugin.js'
import gsCfg from '../model/gsCfg.js'
import User from '../model/user.js'

const bindPetStarCodeReg = /^#?星布绑定星空码([\s\S]*)$/
const deletePetStarCodeReg = /^#?星布(?:删除|解绑)星空码([\s\S]*)$/

export class user extends plugin {
  constructor(e) {
    super({
      name: '用户绑定',
      dsc: '米游社ck绑定，游戏uid绑定',
      event: 'message',
      priority: 300,
      rule: [
        {
          reg: '^#?(体力|[Cc](oo)?[Kk](ie)?)帮助',
          fnc: 'ckHelp'
        },
        {
          reg: '^#[Cc](oo)?[Kk](ie)?代码$',
          fnc: 'ckCode'
        },
        {
          reg: /^#绑定c(oo)?k(ie)?$/i,
          fnc: 'bingCk'
        },
        {
          reg: '(.*)_MHYUUID(.*)',
          event: 'message.private',
          fnc: 'noLogin'
        },
        {
          reg: /^#?(原神|星铁|绝区零|未定|崩三|崩二|星布|因缘)?我的c(oo)?k(ie)?$/i,
          event: 'message',
          fnc: 'myCk'
        },
        {
          reg: /^#?(原神|星铁|绝区零|未定|崩三|崩二|星布|因缘)?删除c(oo)?k(ie)?$/i,
          fnc: 'delCk'
        },
        {
          reg: /^#?(原神|星铁|绝区零|未定|崩三|崩二|星布|因缘)?(删除|解绑)uid(\s|\+)*([0-9]{1,2})?$/i,
          fnc: 'delUid'
        },
        {
          reg: bindPetStarCodeReg,
          fnc: 'bindPetStarCode'
        },
        {
          reg: deletePetStarCodeReg,
          fnc: 'deletePetStarCode'
        },
        {
          reg: /^#?(星布|因缘)绑定uid$/i,
          fnc: 'promptGameUid'
        },
        {
          reg: /^#(原神|星铁|绝区零|未定|崩三|崩二|星布|因缘)?绑定(uid)?(\s|\+)*(([1-9][0-9]|[1-9])[0-9]{8}|[1-9][0-9]{5,7})$/i,
          fnc: 'bingUid'
        },
        {
          reg: /^#(原神|星铁|绝区零|未定|崩三|崩二|星布|因缘)?(我的)?(uid)[0-9]{0,2}$/i,
          fnc: 'showUid'
        },
        {
          reg: /^#\\s*(检查|我的)*c(oo)?k(ie)?(状态)*$/i,
          fnc: 'checkCkStatus'
        },
        {
          reg: '^#(接受)?绑定(主|子)?(用户|账户|账号)(\\[[a-zA-Z0-9_\\-:\\]+\\]){0,2}$',
          fnc: 'bindNoteUser'
        },
        {
          reg: '^#(删除绑定|取消绑定|解除绑定|解绑|删除|取消)(主|子)(用户|账户|账号)$',
          fnc: 'bindNoteUser'
        }
      ]
    })
    this.User = new User(e)
  }

  async init() {
    /** 加载旧的绑定ck json */
    await this.loadOldData()
  }

  /** 接受到消息都会执行一次 */
  accept() {
    if (!this.e.msg) return
    if (/ltoken_v2/.test(this.e.msg) && /(ltuid_v2|ltmid_v2|account_mid_v2)/.test(this.e.msg)) {
      if (this.e.isGroup) {
        this.reply('请私聊发送Cookie', false, { at: true })
        return true
      }
      this.e.ck = this.e.msg
      this.e.msg = '#绑定Cookie'
      return true
    }

    if (/^#?(原神)?绑定uid$/i.test(this.e.msg)) {
      this.setContext("saveUid")
      this.reply("请发送绑定的原神uid", false, { at: true })
      return true
    }

    if (/^#?星铁绑定uid$/i.test(this.e.msg)) {
      this.setContext("saveSrUid")
      this.reply("请发送绑定的星铁uid", false, { at: true })
      return true
    }

    if (/^#?绝区零绑定uid$/i.test(this.e.msg)) {
      this.setContext("saveZzzUid")
      this.reply("请发送绑定的绝区零uid", false, { at: true })
      return true
    }

    if (/^#?未定绑定uid$/i.test(this.e.msg)) {
      this.setContext("saveWdUid")
      this.reply("请发送绑定的未定uid", false, { at: true })
      return true
    }
    if (/^#?崩三绑定uid$/i.test(this.e.msg)) {
      this.setContext("saveBh3Uid")
      this.reply("请发送绑定的崩三uid", false, { at: true })
      return true
    }
    if (/^#?崩二绑定uid$/i.test(this.e.msg)) {
      this.setContext("saveBh2Uid")
      this.reply("请发送绑定的崩二uid", false, { at: true })
      return true
    }
  }

  promptGameUid() {
    const isPet = /^#?星布/.test(this.e.msg)
    this.setContext(isPet ? 'savePetUid' : 'saveHnaUid')
    this.reply(`请发送绑定的${isPet ? '星布' : '因缘'}uid`, false, { at: true })
    return true
  }

  /** 绑定原神uid */
  saveUid() {
    if (!this.e.msg) return
    let uid = this.e.msg.match(/(18|[1-9])[0-9]{8}/g)
    if (!uid) {
      this.reply("原神UID输入错误", false, { at: true })
      return
    }
    this.e.msg = "#绑定" + this.e.msg
    this.bingUid()
    this.finish("saveUid")
  }

  /** 绑定星铁uid */
  saveSrUid() {
    if (!this.e.msg) return
    let uid = this.e.msg.match(/(18|[1-9])[0-9]{8}/g)
    if (!uid) {
      this.reply("星铁UID输入错误", false, { at: true })
      return
    }
    this.e.msg = "#星铁绑定" + this.e.msg
    this.e.isSr = true
    this.e.game = 'sr'
    this.bingUid()
    this.finish("saveSrUid")
  }

  /** 绑定绝区零uid */
  saveZzzUid() {
    if (!this.e.msg) return
    let uid = this.e.msg.match(/(1[0-9]|[1-9])[0-9]{8}|[1-9][0-9]{7}/g)
    if (!uid) {
      this.reply("绝区零UID输入错误", false, { at: true })
      return
    }
    this.e.msg = "#绝区零绑定" + this.e.msg
    this.e.isSr = false
    this.e.game = 'zzz'
    this.bingUid()
    this.finish("saveZzzUid")
  }

  /** 绑定未定uid */
  saveWdUid() {
    if (!this.e.msg) return
    let uid = this.e.msg.match(/[1-9][0-9]{7,8}/g)
    if (!uid) {
      this.reply("未定UID输入错误", false, { at: true })
      return
    }
    this.e.msg = "#未定绑定" + this.e.msg
    this.e.isSr = false
    this.e.game = 'wd'
    this.bingUid()
    this.finish("saveWdUid")
  }

  /** 绑定崩三uid */
  saveBh3Uid() {
    if (!this.e.msg) return
    let uid = this.e.msg.match(/[1-9][0-9]{7,9}/g)
    if (!uid) {
      this.reply("崩三UID输入错误", false, { at: true })
      return
    }
    this.e.msg = "#崩三绑定" + this.e.msg
    this.e.isSr = false
    this.e.game = 'bh3'
    this.bingUid()
    this.finish("saveBh3Uid")
  }

  /** 绑定崩二uid */
  saveBh2Uid() {
    if (!this.e.msg) return
    let uid = this.e.msg.match(/[1-9][0-9]{5,7}/g)
    if (!uid) {
      this.reply("崩二UID输入错误", false, { at: true })
      return
    }
    this.e.msg = "#崩二绑定" + this.e.msg
    this.e.isSr = false
    this.e.game = 'bh2'
    this.bingUid()
    this.finish("saveBh2Uid")
  }

  /** 绑定星布谷地uid */
  savePetUid() {
    if (!this.e.msg) return
    let uid = this.e.msg.match(/[1-9][0-9]{8}/g)
    if (!uid) {
      this.reply("星布UID输入错误", false, { at: true })
      return
    }
    this.e.msg = "#星布绑定" + this.e.msg
    this.e.isSr = false
    this.e.game = 'pet'
    this.bingUid()
    this.finish("savePetUid")
  }

  /** 绑定因缘精灵uid */
  saveHnaUid() {
    if (!this.e.msg) return
    let uid = this.e.msg.match(/[1-9][0-9]{8}/g)
    if (!uid) {
      this.reply("因缘UID输入错误", false, { at: true })
      return
    }
    this.e.msg = "#因缘绑定" + this.e.msg
    this.e.isSr = false
    this.e.game = 'hna'
    this.bingUid()
    this.finish("saveHnaUid")
  }

  /** 未登录ck */
  async noLogin() {
    this.reply('绑定Cookie失败\n请先【登录米游社】或【登录通行证】再获取Cookie')
  }

  /** #ck代码 */
  async ckCode() {
    await this.reply('javascript:(()=>{prompt(\'\',document.cookie)})();')
  }

  /** ck帮助 */
  async ckHelp() {
    let set = gsCfg.getConfig('mys', 'set')
    await this.reply(`Cookie绑定配置教程：${set.cookieDoc}\n获取Cookie后【私聊发送】进行绑定`)
  }

  /** 绑定ck */
  async bingCk() {
    let set = gsCfg.getConfig('mys', 'set')

    if (!this.e.ck) {
      await this.reply(`请【私聊】发送米游社Cookie，获取教程：\n${set.cookieDoc}`)
      return
    }

    await this.User.bing()
  }

  /** 删除ck */
  async delCk() {
    let msg = await this.User.delCk()
    await this.reply(msg)
  }

  /** 绑定uid */
  async bingUid() {
    await this.User.bingUid()
  }

  async bindPetStarCode() {
    const args = bindPetStarCodeReg.exec(this.e.msg)?.[1]?.trim()
    const match = /^([1-9][0-9]{8})\s*([A-Z0-9]{8})$/.exec(args ?? '')
    if (match) return this.User.bindPetStarCode(match[1], match[2])
    if (/^[A-Z0-9]{8}$/.test(args ?? '')) return this.User.bindPetStarCode('', args)
    return this.reply('用法：，绑定星空码 AB12CD34（当前星布 UID）\n也可指定 UID：，绑定星空码 123456789 AB12CD34\n星空码须为 8 位，仅可使用数字和大写英文字母。')
  }

  async deletePetStarCode() {
    const uid = deletePetStarCodeReg.exec(this.e.msg)?.[1]?.trim() ?? ''
    if (uid && !/^[1-9][0-9]{8}$/.test(uid)) {
      return this.reply('用法：，删除星空码（当前星布 UID）\n也可指定 UID：，删除星空码 123456789')
    }
    return this.User.deletePetStarCode(uid)
  }

  /** #uid */
  async showUid() {
    let index = this.e.msg.match(/[0-9]{1,2}/g)
    if (index && index[0]) {
      await this.User.toggleUid(index[0])
    } else {
      await this.User.showUid()
    }
  }

  async delUid() {
    let index = this.e.msg.match(/[0-9]{1,2}$/g)
    if (!index) {
      this.e.reply(`删除uid请带上序号\n例如：#删除uid1\n发送【#uid】可查看绑定的uid以及对应的序号`)
      return true;
    }
    let uidIdx = index && index[0]
    let game = this.e
    if (uidIdx) {
      await this.User.delUid(uidIdx, game)
    }
  }

  /** 我的ck */
  async myCk() {
    if (this.e.isGroup) {
      await this.reply('请私聊查看')
      return
    }
    await this.User.myCk()
  }

  /** 加载旧的绑定ck json */
  async loadOldData() {
    await this.User.loadOldDataV2()
    await this.User.loadOldDataV3()
    await this.User.loadOldUid()
  }

  /** 检查用户CK状态 **/
  async checkCkStatus() {
    await this.User.checkCkStatus()
  }

  async bindNoteUser() {
    await this.User.bindNoteUser()
  }
}