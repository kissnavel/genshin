import plugin from '../../../lib/plugins/plugin.js'
import common from '../../../lib/common/common.js'
import BBsSign from '../model/bbsSign.js'
import MysSign from '../model/sign.js'
import Cfg from '../model/Cfg.js'
import { isSignWhitelistGroup } from '../model/SignTaskNotice.js'
import moment from 'moment'

let command = Cfg.getConfig('command')
export class sign extends plugin {
    constructor() {
        super({
            name: 'genshin·签到',
            dsc: '游戏及社区签到',
            event: 'message',
            priority: Cfg.getConfig('config').priority,
            rule: [
                {
                    reg: '^#?(重新)?(全部签到|签到任务)$',//使用#重新全部签到时请确保同时没有正在进行的相同的签到任务
                    permission: 'master',
                    fnc: 'Task'
                },
                {
                    reg: '^#?社区(重新)?(全部签到|签到任务)$',//使用#社区重新全部签到时请确保同时没有正在进行的相同的签到任务
                    permission: 'master',
                    fnc: 'bbsTask'
                },
                {
                    reg: `^#?${command.sign}$`,
                    fnc: 'sign',
                },
                {
                    reg: `^#?${command.bbssign}$`,
                    fnc: 'bbsSign',
                }
            ]
        })
        this.config = Cfg.getConfig('config')
        this.white = Cfg.getConfig('white')
        this.task = [
            {
                cron: this.config.signTime,
                name: '签到任务',
                fnc: () => this.Task()
            },
            {
                cron: this.config.bbsSignTime,
                name: '米游社社区签到任务',
                fnc: () => this.bbsTask()
            }
        ]
    }

    async Task() {
        await new MysSign(this.e).signTask(!!this?.e?.msg)
        return
    }

    async bbsTask() {
        await new BBsSign(this.e).bbsTask(!!this?.e?.msg)
        return
    }

    async sign(e) {
        if (!await this.checkwhite(e)) return
        await MysSign.sign(e)
        return
    }

    async bbsSign(e) {
        if (!await this.checkwhite(e)) return
        const start = moment().unix()
        const name = e.msg?.replace(/(米游社|mys|社区|签到|#)/g, '')
        const list = await BBsSign.bbsSign(e, name)
        if (!list) return
        const duration = Cfg.countTime(moment().unix() - start) || '0秒'
        logger.info(`社区签到结束，用时 ${duration}`)
        if (await new BBsSign(e).replyWithImage(list, duration)) return

        const completed = list.filter(res => res.retcode === 0 || res.retcode === 100).length
        const summary = `社区签到结束，已签完 ${completed}/${list.length} 个账号，总用时 ${duration}`
        const msgs = await common.makeForwardMsg(e, list.map(res => res.message))
        await e.reply(summary, false, { at: true })
        await e.reply(msgs)
    }

    async checkwhite(e) {
        if (e.isMaster) return true
        if (this.config.whiteSign && Array.isArray(this.white.Group) && this.white.Group.length > 0 &&
            !isSignWhitelistGroup(this.white.Group, e)) {
            try {
                await e.reply('本群不可签到')
            } catch (error) {
                logger.warn(`[genshin][签到群白名单] 拒绝提示发送失败：${error?.message ?? error}`)
            }
            return false
        }
        return true
    }
}
