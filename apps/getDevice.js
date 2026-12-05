import plugin from '../../../lib/plugins/plugin.js'
import common from '../../../lib/common/common.js'
import getDeviceFp from '../model/getDeviceFp.js'
import MysInfo from '../model/mys/mysInfo.js'
import Cfg from '../model/Cfg.js'

export class getDevice extends plugin {
  constructor () {
    super({
      name: 'genshin·绑定设备',
      dsc: '绑定设备',
      event: 'message',
      priority: Cfg.getConfig('config').priority,
      rule: [
        {
            reg: '^#*(原神|星铁|星布)?绑定设备$',
            fnc: 'bindDevice'
        },
        {
            reg: '^#*(原神|星铁|星布)?解绑设备$',
            fnc: 'deleteBind'
        },
        {
            reg: '^#*(原神|星铁|星布)?绑定设备帮助$',
            fnc: 'bindDeviceHelp'
        }
      ]
    })
  }

  async bindDevice(e) {
    const uid = await MysInfo.getUid(e, false)
    if (!uid) return false
    const game = e.game
    if (/^(18|[1-9])[0-9]{8}/i.test(uid)) {
      await this.reply('国际服不需要绑定设备')
      return false
    }
    await redis.set(`genshin:getDevice:${e.user_id}:uid`, uid, {
      EX: 120
    })
    await redis.set(`genshin:getDevice:${e.user_id}:game`, game, {
      EX: 120
    })
    //先throw一步
    this.setContext('toBindDevice')
    await this.reply(`为UID ${uid}绑定设备，请发送设备信息(建议私聊发送)，或者发送“取消”取消绑定`, false, { at: true, recallMsg: 100 })
  }
  async toBindDevice() {
    const uid = await redis.get(`genshin:getDevice:${this.e.user_id}:uid`)
    const game = await redis.get(`genshin:getDevice:${this.e.user_id}:game`)
    let ckUser = await MysInfo.checkUidBing(uid, game)
    let ck = ckUser?.ck
    let ltuid = ck?.match(/ltuid_v2=(\d+)/)?.[1]
    if (!ltuid) {
      this.reply('无ltuid_v2信息，请重新绑定cookie')
      this.finish('toBindDevice')
      return false
    }
    const msg = this.e.msg.trim()
    if (msg.includes('取消')) {
      await this.reply('已取消', false, { at: true, recallMsg: 100 })
      this.finish('toBindDevice')
      return false
    }
    try {
      const info = JSON.parse(msg)
      if (!info) {
        this.reply('设备信息格式错误', false, { at: true, recallMsg: 100 })
        return false
      }
      if (!!info?.device_id && !!info.device_fp) {
        await Promise.all([
          redis.set(`genshin:device_fp:${ltuid}:fp`, info.device_fp),
          redis.set(`genshin:device_fp:${ltuid}:id`, info.device_id),
          // 记录指纹对应的设备，避免后续换成其他 device_id 时继续复用旧指纹
          redis.set(`genshin:device_fp:${ltuid}:fp_device`, String(info.device_id)),
          redis.del(`genshin:device_fp:${ltuid}:bind`),
          // 同一米游社账号的 ZZZ 键会被自动兑换作为回退读取，重绑时一并清理
          redis.del(`ZZZ:DEVICE_FP:${ltuid}:FP`),
          redis.del(`ZZZ:DEVICE_FP:${ltuid}:ID`),
          redis.del(`ZZZ:DEVICE_FP:${ltuid}:BIND`),
          redis.del(`ZZZ:DEVICE_FP:${ltuid}:FP_DEVICE`)
        ])
        await this.reply(`绑定设备成功${this.e.isGroup ? '\n请撤回设备信息' : ''}`, false, { at: true, recallMsg: 100 })
        this.finish('toBindDevice')
        return false
      }
      if (
        !info?.deviceName ||
        !info?.deviceBoard ||
        !info?.deviceModel ||
        !info?.oaid ||
        !info?.androidVersion ||
        !info?.deviceFingerprint ||
        !info?.deviceProduct
      ) {
        this.reply('设备信息格式错误', false, { at: true, recallMsg: 100 })
        return false
      }
      await Promise.all([
        redis.del(`genshin:device_fp:${ltuid}:fp`),
        redis.del(`genshin:device_fp:${ltuid}:id`),
        redis.del(`genshin:device_fp:${ltuid}:fp_device`),
        redis.del(`ZZZ:DEVICE_FP:${ltuid}:FP`),
        redis.del(`ZZZ:DEVICE_FP:${ltuid}:ID`),
        redis.del(`ZZZ:DEVICE_FP:${ltuid}:BIND`),
        redis.del(`ZZZ:DEVICE_FP:${ltuid}:FP_DEVICE`)
      ])
      await redis.set(`genshin:device_fp:${ltuid}:bind`, JSON.stringify(info))
      // 传入账号固定设备ID，保证新指纹与后续自动兑换/签到使用的 device_id 一致
      const { deviceFp } = await getDeviceFp.Fp(uid, ck, game, undefined, undefined, ckUser?.device)
      if (!deviceFp) {
        await this.reply('绑定设备失败')
        return false
      }
      logger.debug(`[LTUID:${ltuid}]绑定设备成功，deviceFp:${deviceFp}`)
      await this.reply(`绑定设备成功${this.e.isGroup ? '\n请撤回设备信息' : ''}`, false, { at: true, recallMsg: 100 })
    } catch (error) {
      this.reply('设备信息格式错误', false, { at: true, recallMsg: 100 })
      return false
    } finally {
      this.finish('toBindDevice')
      return false
    }
  }
  async deleteBind(e) {
    const uid = await MysInfo.getUid(e, false)
    if (!uid) return false
    if (/^(18|[1-9])[0-9]{8}/i.test(uid)) return false
    let ck = await MysInfo.checkUidBing(uid, e)
    ck = ck?.ck
    let ltuid = ck?.match(/ltuid_v2=(\d+)/)?.[1]
    if (!ltuid) {
      await this.reply('无ltuid_v2信息，请重新绑定cookie', false, { at: true, recallMsg: 100 })
      return false
    }
    await Promise.all([
      redis.del(`genshin:device_fp:${ltuid}:fp`),
      redis.del(`genshin:device_fp:${ltuid}:bind`),
      redis.del(`genshin:device_fp:${ltuid}:id`),
      redis.del(`genshin:device_fp:${ltuid}:fp_device`),
      // 自动兑换会回退读取 ZZZ 键，解绑时一并清理，避免解绑后仍沿用旧设备
      redis.del(`ZZZ:DEVICE_FP:${ltuid}:FP`),
      redis.del(`ZZZ:DEVICE_FP:${ltuid}:ID`),
      redis.del(`ZZZ:DEVICE_FP:${ltuid}:BIND`),
      redis.del(`ZZZ:DEVICE_FP:${ltuid}:FP_DEVICE`)
    ])
    await this.reply('解绑设备成功', false, { at: true, recallMsg: 100 })
  }
  async bindDeviceHelp(e) {
    let gametype = e.game == 'pet' ? '，' : e.game == 'sr' ? '*' : '#'
    const msgs = [
      '[绑定设备帮助]',
      '方法一：',
      '1、使用抓包软件抓取米游社APP的请求',
      '2、在请求头内找到【x-rpc-device_id】和【x-rpc-device_fp】',
      '3、自行构造如下格式的设备信息：',
      '{"device_id": "x-rpc-device_id的内容", "device_fp": "x-rpc-device_fp的内容"}',
      '4、给机器人发送"(#|*|，)绑定设备"指令',
      '5、机器人会提示发送设备信息',
      '6、粘贴自行构造的设备信息，并发送',
      '7、提示绑定成功', 
      '方法二（仅适用于安卓设备）：',
      '1、使用常用米游社手机下载下面链接的APK文件，并安装',
      'https://ghproxy.mihomo.me/https://raw.githubusercontent.com/forchannot/get_device_info/main/app/build/outputs/apk/debug/app-debug.apk',
      '2、打开后点击按钮复制',
      '3、给机器人发送"(#|*|，)绑定设备"指令',
      '4、机器人会提示发送设备信息',
      '5、粘贴已复制的设备信息，并发送',
      '6、提示绑定成功',
      '[解绑设备]',
      '1、发送"(#|*|，)解绑设备"即可',
      '2、提示解绑成功'
    ],
    msg = msgs.join('\n')
    await this.reply([await common.makeForwardMsg(e, msg), segment.button([
      { text: `${gametype}绑定设备`, callback: `${gametype}绑定设备` },
      { text: `${gametype}解绑设备`, callback: `${gametype}解绑设备` }
    ])])
  }
}