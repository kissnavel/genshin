import { gcLog } from './gcLog.js'

/** Milky 私聊文件以通知到达，沿用抽卡记录的用户上下文，不注册其他指令。 */
export class gcLogFile extends gcLog {
  constructor() {
    super()
    this.event = 'notice.offline.file'
    this.rule = []
  }
}
