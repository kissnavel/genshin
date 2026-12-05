import plugin from '../../../lib/plugins/plugin.js'
import crypto from 'node:crypto'
import botCfg from '../../../lib/config/config.js'
import common from '../../../lib/common/common.js'
import Cfg from '../model/Cfg.js'
import MysApi from '../model/mys/mysApi.js'
import MysInfo from '../model/mys/mysInfo.js'
import MysUtil from '../model/mys/MysUtil.js'
import { getCnCodes } from '../model/CnCodes.js'
import { getLiveCodes } from '../model/LiveCodes.js'
import { sendSignTaskNotice } from '../model/SignTaskNotice.js'

// 兑换码账本去重：同一账号+游戏+码 只兑换一次
const LEDGER_TTL = 60 * 60 * 24 * 30 // 30 天
// 可重试失败的最大尝试次数，超过后停止请求并只通知一次
const MAX_RETRY_ATTEMPTS = 10
// 无效码需要确认的次数，避免源站提前收录/未生效的码被一次判死
const INVALID_CONFIRM_ATTEMPTS = 3
// 尝试计数保留时间
const ATTEMPT_TTL = 60 * 60 * 24 * 7 // 7 天
// 账号级并发数默认值；实际值可在配置中覆盖
const DEFAULT_ACCOUNT_CONCURRENCY = 3
// 单码兑换的最小间隔，包含随机抖动后也不低于该值，降低风控概率
const MIN_REDEEM_INTERVAL = 5200
// 打码配置哈希：变化时自动重置失败码重试次数
const API_HASH_KEY = 'genshin:autoExchange:apiHash'
// 重试纪元：递增后旧的重试计数全部失效（配置变化或主人手动重置）
const RETRY_EPOCH_KEY = 'genshin:autoExchange:retryEpoch'
// 启动账号快照（首次写入后不再覆盖，避免重启导致窗口期账号被误收录）
const SNAPSHOT_KEY = 'genshin:autoExchange:snapshot'
// 当前扫描使用的新纪元；每次扫描开始时从 Redis 读取
let attemptEpoch = ''
// 扫描任务是否正在运行，防止并发
let scanning = false
// 关闭开关后立即中止当前扫描
let scanAborted = false

const GAME_NAME = { gs: '原神', sr: '崩坏：星穹铁道', zzz: '绝区零', pet: '星布谷地' }
const AUTO_GAMES = ['gs', 'sr', 'zzz', 'pet']
// 明确终态：成功后无需重试；used/expired/not_eligible/no_role 是账号+码维度的终态
const TERMINAL_STATUSES = new Set(['success', 'used', 'expired', 'not_eligible', 'no_role'])
// 日志用状态中文说明
const STATUS_TEXT = {
  success: '兑换成功',
  used: '已兑换过',
  expired: '已过期',
  invalid: '兑换码无效',
  not_eligible: '等级不足，无法兑换',
  no_role: '该区服无角色',
  captcha: '验证码未通过',
  ck_expired: 'CK失效',
  failed: '兑换失败',
  unknown: '结果未知',
  device_unavailable: '设备不可用'
}

function normalizeCode (code) {
  return String(code || '').trim()
}

function codeKey (code) {
  return normalizeCode(code).toLowerCase()
}

/** 生成随机设备 ID（UUID 格式） */
function randomDeviceId () {
  return MysUtil.getDeviceGuid()
}

/**
 * 替换 cookie 里的 _MHYUUID 值，返回新的 cookie 字符串。
 * 原 cookie 形如 "xxx; _MHYUUID=旧值; "，这里把旧值换成指定设备。
 */
function replaceDeviceInCk (ck, newDeviceId) {
  if (!ck) return ck
  if (/;\s*_MHYUUID=/.test(ck)) {
    return ck.replace(/(;\s*_MHYUUID=)[^;]*(;?)/, `$1${newDeviceId}$2`)
  }
  return `${ck.trim()}${ck.trim().endsWith(';') ? '' : ';'} _MHYUUID=${newDeviceId}; `
}

/** 兑换接口的提示信息可能在不同层级，统一取出来用于分类 */
function resultMessage (res) {
  return String(res?.data?.msg || res?.data?.message || res?.message || '').replace(/\s+/g, ' ').trim()
}

/**
 * CK/登录失效判断。
 * 同时兼容 message 与 data.message 里的登录失效提示，
 * 且必须配合登录类 retcode，避免把普通“系统错误”误判为 CK 失效。
 */
function isLoginFailure (res, retcode, message) {
  if (MysApi.isLoginError(res)) return true
  if (![-1, -100, 1001, 10001, 10103].includes(retcode)) return false
  return /(登录|login|未登录|ck|cookie).{0,12}(失效|过期|无效|错误|失败)|请先登录|未登录|login\s*(failed|required|expired)/i.test(message)
}

function isUsedMessage (message) {
  return /(兑换码|cdk|cdkey|礼包码|激活码|兑换).{0,12}(已经|已|重复).{0,6}(使用|兑换|领取|用过)|已(使用|兑换|领取)过?|重复领取|already\s*(used|redeemed)|has\s*been\s*(used|redeemed)/i.test(message)
}

function isExpiredMessage (message) {
  return /(兑换码|cdk|cdkey|礼包码|激活码|兑换).{0,12}(已|已经)?(过期|失效|到期)|^(已|已经)?(过期|失效|到期)$|(cdk|cdkey|code).{0,12}expired|expired.{0,12}(cdk|cdkey|code)/i.test(message)
}

function isInvalidMessage (message) {
  return /(兑换码|cdk|cdkey|礼包码|激活码).{0,12}(不存在|无效|错误|不正确|格式|未生效|尚未生效)|(不存在|无效|错误|不正确|格式).{0,6}(兑换码|cdk|cdkey|礼包码|激活码)|^(不存在|无效|错误|格式错误|不正确)$|invalid\s*(cdk|cdkey|code)/i.test(message)
}

export class autoExchange extends plugin {
  constructor () {
    super({
      name: 'genshin·自动兑换码',
      dsc: '前瞻直播兑换码自动兑换',
      event: 'message',
      priority: Cfg.getConfig('config').priority,
      rule: [
        {
          reg: /^#?(开启|关闭|启用|禁用)自动兑换$/,
          fnc: 'toggle'
        },
        {
          reg: /^#?重置兑换重试$/,
          fnc: 'resetRetry'
        }
      ]
    })
    this.config = Cfg.getConfig('config')
    this.autoExchangeEnable = this.config.autoExchangeEnable
    // 定时任务需在 super 之后挂到实例上，Miao-Yunzai 只读取 this.task
    this.task = [
      {
        cron: this.config.autoExchangeTime || '0 0/30 * * * ?',
        name: '自动兑换码任务',
        fnc: () => this.autoRedeemTask()
      }
    ]
    // 启动时记录账号快照：首次升级迁移用它区分“升级前已存在”和“升级后才绑定”的账号，
    // 避免窗口期内新绑定的账号被误标记为已就绪而拿不到当前兑换码。
    this.accountSnapshot = null
    this.accountSnapshotReady = this.loadAccountSnapshot()
  }

  /**
   * 读取启动时账号快照；返回 null 表示快照不可用，迁移时回退为按当前账号全量标记。
   * 快照首次写入 Redis 后不再覆盖，避免升级后再次重启把窗口期新账号也收录进去。
   * 空快照无法区分“本来没有账号”和“数据库读取失败”，按不可用处理。
   */
  async loadAccountSnapshot () {
    try {
      let saved = await redis.get(SNAPSHOT_KEY)
      if (saved) {
        let snapshot = JSON.parse(saved)
        if (snapshot && typeof snapshot === 'object') {
          this.accountSnapshot = snapshot
          return snapshot
        }
      }
    } catch (error) {
      logger.warn(`[自动兑换码] 读取启动快照失败，将重新抓取：${error?.message || error}`)
    }

    let snapshot = null
    try {
      let { cks } = await Cfg.getcks(true, '', false, AUTO_GAMES)
      let captured = {}
      let total = 0
      for (let game of AUTO_GAMES) {
        captured[game] = Object.keys(cks[game] || {})
        total += captured[game].length
      }
      if (total > 0) {
        snapshot = captured
        try {
          await redis.set(SNAPSHOT_KEY, JSON.stringify(captured), { NX: true })
          // 并发启动时以先写入的快照为准
          let stored = await redis.get(SNAPSHOT_KEY)
          if (stored) {
            try {
              let parsed = JSON.parse(stored)
              if (parsed && typeof parsed === 'object') snapshot = parsed
            } catch (error) {
              // 已有快照损坏时保留本次抓取结果
            }
          }
        } catch (error) {
          logger.warn(`[自动兑换码] 保存启动快照失败，本轮使用内存快照：${error?.message || error}`)
        }
      }
    } catch (error) {
      logger.warn(`[自动兑换码] 启动时账号快照读取失败，首次迁移按当前账号处理：${error?.message || error}`)
    }
    this.accountSnapshot = snapshot
    return snapshot
  }

  /** 开关命令 */
  async toggle () {
    if (!this.e.isMaster) {
      return this.e.reply('该命令仅主人可用')
    }
    // e.msg 保留 # 前缀，用 includes 判断，避免 ^ 锚定失效
    let enabled = this.e.msg.includes('开启') || this.e.msg.includes('启用')
    // 读取整份配置，改字段后整份写回（setConfig 第二个参数是完整数据对象）
    let config = Cfg.getConfig('config')
    config.autoExchangeEnable = enabled
    await Cfg.setConfig('config', config)
    this.config = Cfg.getConfig('config')
    this.autoExchangeEnable = this.config.autoExchangeEnable
    // 关闭时让正在执行的扫描尽快结束
    scanAborted = !enabled
    return this.e.reply(`自动兑换码已${enabled ? '开启' : '关闭'}`)
  }

  /** 手动重置失败码重试次数（仅主人） */
  async resetRetry () {
    if (!this.e.isMaster) {
      return this.e.reply('该命令仅主人可用')
    }
    try {
      await redis.incr(RETRY_EPOCH_KEY)
      return this.e.reply('已重置，下一轮扫描会重新尝试此前失败的兑换码')
    } catch (error) {
      return this.e.reply(`重置失败：${error?.message || error}`)
    }
  }

  /** 打码配置变化时递增重试纪元，让旧的重试计数失效（首次运行不触发） */
  async checkApiConfigChanged () {
    let hash = crypto.createHash('sha256').update(JSON.stringify(Cfg.getConfig('api') || {})).digest('hex')
    try {
      let prev = await redis.get(API_HASH_KEY)
      if (prev && prev !== hash) {
        await redis.incr(RETRY_EPOCH_KEY)
        logger.info('[自动兑换码] 打码配置已变化，失败码重试计数已重置')
      }
      if (prev !== hash) await redis.set(API_HASH_KEY, hash)
    } catch (error) {
      logger.warn(`[自动兑换码] 检查打码配置变化失败：${error?.message || error}`)
    }
  }

  /** 读取当前重试纪元；Redis 异常时按空纪元处理 */
  async getRetryEpoch () {
    try {
      return String(await redis.get(RETRY_EPOCH_KEY) || '')
    } catch (error) {
      logger.warn(`[自动兑换码] 读取重试纪元失败，本轮沿用旧纪元：${error?.message || error}`)
      return attemptEpoch
    }
  }

  /** 定时任务入口 */
  async autoRedeemTask () {
    // 每次重新读取配置，避免开关命令修改后仍用缓存旧值
    this.config = Cfg.getConfig('config')
    if (!this.config.autoExchangeEnable) {
      logger.info('[自动兑换码] 开关未开启，跳过本轮')
      return
    }
    if (scanning) {
      logger.info('[自动兑换码] 上一轮扫描尚未完成，跳过本轮')
      return
    }
    scanning = true
    scanAborted = false
    logger.info('[自动兑换码] 开始本轮扫描')
    try {
      await this.scanAndRedeem()
    } catch (error) {
      logger.error(`[自动兑换码] 任务执行异常：${error?.message || error}`)
    } finally {
      scanning = false
    }
  }

  /** 核心：扫描兑换码 -> 全员兑换 -> 汇总通知 */
  async scanAndRedeem () {
    // 自动兑换游戏列表独立于“签到游戏”配置
    const games = AUTO_GAMES
    const { cks } = await Cfg.getcks(true, '', false, games)
    let summary = []
    // 各游戏因网页接口不支持而跳过的 B服账号数量
    let biliSkips = {}

    // 打码配置变化时（或主人手动触发后），递增纪元让旧的重试计数失效
    await this.checkApiConfigChanged()
    // 在配置检查之后读取纪元，保证本轮就能用上重置后的新纪元
    attemptEpoch = await this.getRetryEpoch()

    // 单码间隔（毫秒）：配置值不会低于 MIN_REDEEM_INTERVAL
    const baseInterval = Math.max(MIN_REDEEM_INTERVAL, Number(this.config.autoExchangeInterval) || 6000)
    logger.info(`[自动兑换码] 单码间隔 ${baseInterval}ms（最低 ${MIN_REDEEM_INTERVAL}ms）`)

    for (let game of games) {
      if (scanAborted) {
        logger.info('[自动兑换码] 任务已关闭，中止本轮扫描')
        return
      }

      // 1. 获取当前可用兑换码；源读取失败也要继续，用于初始化空基线
      let codes = []
      let fetchError = null
      try {
        let result = await getCnCodes(game)
        codes = [...new Set((result?.codes || []).map(normalizeCode).filter(Boolean))]
      } catch (error) {
        fetchError = error
        logger.warn(`[自动兑换码] ${GAME_NAME[game]} 国服兑换码获取失败：${error?.message || error}`)
      }

      // 官方前瞻直播码：第三方源往往滞后，这里作为补充；失败不影响主流程
      try {
        let live = await getLiveCodes(game)
        if (live?.codes?.length) {
          logger.info(`[自动兑换码] ${GAME_NAME[game]} 官方前瞻码 ${live.codes.length} 个${live.title ? `（${live.title}）` : ''}`)
          codes = [...new Set([...codes, ...live.codes.map(normalizeCode).filter(Boolean)])]
        }
      } catch (error) {
        logger.warn(`[自动兑换码] ${GAME_NAME[game]} 官方前瞻码获取失败：${error?.message || error}`)
      }

      // 2. 先整理国服账号。基线初始化时要给现存账号打“已就绪”标记，
      // 这样后面新绑定的账号才会走补兑，老账号不会回头兑换历史码。
      let gameCks = cks[game] || {}
      let allUidList = Object.keys(gameCks)
      let uidList = allUidList.filter(uid => this.isCnAccount(game, uid, gameCks[uid]))
      if (uidList.length !== allUidList.length) {
        logger.info(`[自动兑换码] ${GAME_NAME[game]} 已跳过 ${allUidList.length - uidList.length} 个国际服账号`)
      }
      // 米游社网页兑换接口不认B服（渠道服）角色，提前跳过，避免每轮无效请求
      let biliCount = uidList.filter(uid => this.isBilibiliAccount(game, uid)).length
      if (biliCount) {
        biliSkips[game] = biliCount
        uidList = uidList.filter(uid => !this.isBilibiliAccount(game, uid))
        logger.info(`[自动兑换码] ${GAME_NAME[game]} 已跳过 ${biliCount} 个B服账号（网页接口不支持，请游戏内兑换）`)
      }
      logger.info(`[自动兑换码] ${GAME_NAME[game]} 当前可用码 ${codes.length} 个，国服账号 ${uidList.length} 个${fetchError ? '（第三方码源读取失败）' : ''}`)

      // 老版本升级时没有账号就绪标记：首次只给现存账号补标记，不触发补兑。
      // 之后的账号再出现时才会被识别为“新账号”并补兑当前可用码。
      let accountsInitialized = await this.ensureAccountsInitialized(game, uidList)
      if (!accountsInitialized) {
        logger.warn(`[自动兑换码] ${GAME_NAME[game]} 账号就绪状态初始化失败，本轮跳过`)
        continue
      }

      // 3. 基线初始化与“当前是否有码 / 是否有国服账号”解耦。
      // 否则首次无码、无国服账号或源站失败时不会写基线，等下一批新码出现会把它们当历史码跳过。
      let knownCodes
      try {
        knownCodes = await this.getBaseline(game)
      } catch (error) {
        logger.error(`[自动兑换码] ${GAME_NAME[game]} 读取兑换码基线失败：${error?.message || error}`)
        continue
      }
      if (knownCodes === null) {
        let saved = await this.saveBaseline(game, codes)
        if (saved) {
          if (fetchError && !codes.length) {
            logger.info(`[自动兑换码] ${GAME_NAME[game]} 首次运行且码源读取失败，已建立空基线，后续新码将正常兑换`)
          } else if (fetchError) {
            logger.info(`[自动兑换码] ${GAME_NAME[game]} 首次运行，第三方码源读取失败，已记录 ${codes.length} 个官方前瞻码，不兑换历史码`)
          } else {
            logger.info(`[自动兑换码] ${GAME_NAME[game]} 首次运行，已记录 ${codes.length} 个现有兑换码，不兑换历史码`)
          }
        } else {
          logger.warn(`[自动兑换码] ${GAME_NAME[game]} 首次运行基线写入失败，下次任务将重试`)
        }
        continue
      }

      // 第三方源整体失败时，只要官方前瞻码拿到了也继续兑换
      if (!codes.length || !uidList.length) continue

      let newCodes = codes.filter(code => !knownCodes.has(codeKey(code)))

      // 没有全局新码时，仍需检查是否有未就绪的新账号需要补兑当前可用码
      if (!newCodes.length) {
        let hasPendingAccount = false
        for (let uid of uidList) {
          if (!(await this.isAccountReady(game, uid))) {
            hasPendingAccount = true
            break
          }
        }
        if (!hasPendingAccount) {
          logger.info(`[自动兑换码] ${GAME_NAME[game]} 无新兑换码，跳过`)
          continue
        }
        logger.info(`[自动兑换码] ${GAME_NAME[game]} 无新码，但存在待补兑的新账号`)
      } else {
        logger.info(`[自动兑换码] ${GAME_NAME[game]} 检测到 ${newCodes.length} 个新兑换码，${uidList.length} 个国服账号`)
      }

      // 存在失败结果的兑换码不写入基线，下一轮会继续尝试；
      // 已处理的账号由账本去重，不会重复提交。
      let unfinishedCodes = new Set()
      let newCodeKeys = new Set(newCodes.map(codeKey))
      let ctx = { codes, newCodes, newCodeKeys, unfinishedCodes, baseInterval }

      // 4. 账号级受控并发处理；关闭开关后 worker 会在下一个检查点退出
      let concurrency = Math.max(1, Math.min(8, Number(this.config.autoExchangeConcurrency) || DEFAULT_ACCOUNT_CONCURRENCY))
      let cursor = 0
      let workerCount = Math.min(concurrency, uidList.length)
      await Promise.all(Array.from({ length: workerCount }, async () => {
        while (!scanAborted) {
          // 兼容面板直接改配置：每个账号开始前重新确认一次开关
          try {
            if (!Cfg.getConfig('config').autoExchangeEnable) {
              scanAborted = true
              break
            }
          } catch (error) {
            logger.warn(`[自动兑换码] 读取开关配置失败，继续本轮：${error?.message || error}`)
          }
          let index = cursor++
          if (index >= uidList.length) break
          let uid = uidList[index]
          try {
            let item = await this.processAccount(game, uid, gameCks[uid], ctx)
            if (item) summary.push(item)
          } catch (error) {
            logger.error(`[自动兑换码] ${GAME_NAME[game]} UID:${uid} 处理异常：${error?.message || error}`)
            // 账号处理异常时保留这些码，避免基线推进后该账号漏掉
            for (let code of newCodes) unfinishedCodes.add(codeKey(code))
          }
        }
      }))
      if (scanAborted) {
        logger.info('[自动兑换码] 任务已关闭，本轮中止，未完成的码保留到下次任务')
        return
      }

      // 5. 只有所有账号都已得到终态的兑换码才进入基线
      let completedCodes = newCodes.filter(code => !unfinishedCodes.has(codeKey(code)))
      if (completedCodes.length) {
        await this.saveBaseline(game, new Set([...knownCodes, ...completedCodes.map(codeKey)]))
        logger.info(`[自动兑换码] ${GAME_NAME[game]} 已将 ${completedCodes.length} 个新码写入基线`)
      } else if (newCodes.length) {
        logger.info(`[自动兑换码] ${GAME_NAME[game]} 有 ${newCodes.length - completedCodes.length} 个新码未完成，保留到下一轮`)
      }
    }

    if (scanAborted) return

    // 6. 群聊汇总通知
    if (summary.length) {
      await this.sendSummary(summary, biliSkips)
      logger.info('[自动兑换码] 本轮结束，汇总已推送')
    } else {
      logger.info('[自动兑换码] 本轮结束，无需要推送的结果')
    }
  }

  /** 单个账号兑换；首次接入的账号会补兑当前所有可用码 */
  async processAccount (game, uid, ckInfo, ctx) {
    let qq = ckInfo.qq
    let perCodeResults = []
    let accountReady = await this.isAccountReady(game, uid)
    // CK 更新后重置失败码的重试计数，避免修好 CK 后仍因达到重试上限而无法补兑
    await this.resetAttemptsIfCkChanged(game, uid, ckInfo, ctx.codes)
    let candidates = accountReady ? ctx.newCodes : ctx.codes
    if (!candidates.length) return null
    if (!accountReady) {
      logger.info(`[自动兑换码] ${GAME_NAME[game]} UID:${uid} 首次纳入自动兑换，补兑当前 ${candidates.length} 个可用码`)
    }
    let catchupSettled = true
    // 本轮因账本命中直接跳过的码数量，用于判断账号是否“全部已处理”
    let ledgerSkipped = 0

    // 设备优先级：明确绑定ID > 绑定资料 > 已有固定设备 > CK原设备 > 新建固定设备
    let deviceId = await this.getPreferredDeviceId(ckInfo, uid)
    logger.info(`[自动兑换码] ${GAME_NAME[game]} UID:${uid} 开始处理 ${candidates.length} 个码（${accountReady ? '仅新码' : '首次补兑'}，设备 ${deviceId || '不可用'}）`)
    if (!deviceId) {
      // 无法得到与绑定资料一致的设备ID时宁可暂缓，避免混搭设备触发风控
      let unavailableResults = []
      let devicePending = false
      for (let code of candidates) {
        if (scanAborted) {
          catchupSettled = false
          break
        }
        if (await this.isDone(game, uid, code)) continue
        // 设备不可用无法确认结果，这部分账号必须保持“未就绪”，修好设备后继续补兑
        devicePending = true
        let attempts = await this.bumpAttempts(game, uid, code)
        if (attempts > MAX_RETRY_ATTEMPTS) {
          if (ctx.newCodeKeys.has(codeKey(code))) ctx.unfinishedCodes.add(codeKey(code))
          continue
        }
        let result = this.buildRedeemResult(code, 'device_unavailable', attempts)
        if (!result.terminal && ctx.newCodeKeys.has(codeKey(code))) ctx.unfinishedCodes.add(codeKey(code))
        if (result.notify) unavailableResults.push(result)
      }
      if (devicePending) {
        catchupSettled = false
        logger.warn(`[自动兑换码] ${GAME_NAME[game]} UID:${uid} 设备不可用，本轮暂缓 ${candidates.length} 个码`)
      }
      await this.finishAccountCatchup(game, uid, accountReady, candidates, catchupSettled)
      if (!unavailableResults.length) return null
      return {
        qq,
        uid,
        game,
        gameName: GAME_NAME[game],
        results: unavailableResults,
        failed: unavailableResults.filter(result => !result.terminal)
      }
    }

    for (let i = 0; i < candidates.length; i++) {
      if (scanAborted) {
        catchupSettled = false
        break
      }
      let code = candidates[i]
      // 账本去重：已兑换过则跳过
      if (await this.isDone(game, uid, code)) {
        ledgerSkipped++
        continue
      }
      let attempts = await this.bumpAttempts(game, uid, code)
      // 超过重试上限后不再请求，但仍不写入基线，方便以后新增账号时继续尝试
      if (attempts > MAX_RETRY_ATTEMPTS) {
        // 仍未能确认结果，账号不能算完成补兑；CK 更新后会重置计数并重试
        catchupSettled = false
        if (attempts === MAX_RETRY_ATTEMPTS + 1) {
          logger.info(`[自动兑换码] ${GAME_NAME[game]} UID:${uid} ${code} 已达到重试上限，暂停请求`)
        }
        if (ctx.newCodeKeys.has(codeKey(code))) ctx.unfinishedCodes.add(codeKey(code))
        continue
      }
      let outcome
      try {
        outcome = await this.redeemOne(game, uid, code, ckInfo, deviceId)
      } catch (error) {
        logger.error(`[自动兑换码] ${GAME_NAME[game]} UID:${uid} 兑换 ${code} 异常：${error?.message || error}`)
        outcome = { status: 'unknown', message: error?.message || '兑换异常' }
      }
      let result = this.buildRedeemResult(code, outcome.status, attempts, outcome.message)
      if (result.terminal) {
        await this.markDone(game, uid, code)
      } else if (ctx.newCodeKeys.has(codeKey(code))) {
        ctx.unfinishedCodes.add(codeKey(code))
      }
      // 账号侧失败（CK失效、验证码、结果未知等）即使重试耗尽也不能算已完成补兑，
      // 否则修好 CK 后会跳过这些旧码
      if (!result.terminal) catchupSettled = false
      // 只把需要通知的结果放进汇总：首次失败、终态、或达到重试上限时通知一次
      if (result.notify) perCodeResults.push(result)
      // 单码间隔 + 随机抖动（±30%），最终不低于 MIN_REDEEM_INTERVAL，降低请求频率、规避节奏识别；最后一个码不再等待
      if (!scanAborted && i < candidates.length - 1) {
        let jitter = ctx.baseInterval * (0.7 + Math.random() * 0.6)
        await common.sleep(Math.max(MIN_REDEEM_INTERVAL, Math.round(jitter)))
      }
    }

    await this.finishAccountCatchup(game, uid, accountReady, candidates, catchupSettled)

    if (perCodeResults.length) {
      let okCount = perCodeResults.filter(result => result.status === 'success').length
      let failCount = perCodeResults.filter(result => !result.terminal).length
      logger.info(`[自动兑换码] ${GAME_NAME[game]} UID:${uid} 本轮完成：成功 ${okCount} 个，失败 ${failCount} 个`)
    }

    // 汇总该账号结果；全部码都已被账本跳过时也返回一条“跳过”记录用于统计
    if (!perCodeResults.length) {
      if (scanAborted || ledgerSkipped !== candidates.length) return null
      return { qq, uid, game, gameName: GAME_NAME[game], results: [], failed: [], skipped: true }
    }
    return {
      qq,
      uid,
      game,
      gameName: GAME_NAME[game],
      results: perCodeResults,
      failed: perCodeResults.filter(result => !result.terminal)
    }
  }

  /** 首次接入账号的补兑全部落定后，标记为已就绪，后续只看全局新码 */
  async finishAccountCatchup (game, uid, accountReady, candidates, settled) {
    if (accountReady || !candidates.length || !settled || scanAborted) return
    await this.markAccountReady(game, uid)
    logger.info(`[自动兑换码] ${GAME_NAME[game]} UID:${uid} 补兑完成，已标记为就绪`)
  }

  /** 构造兑换结果：terminal 决定是否写账本/进基线，notify 决定是否推送 */
  buildRedeemResult (code, status, attempts, message = '') {
    let terminal = TERMINAL_STATUSES.has(status)
    if (status === 'invalid') terminal = attempts >= INVALID_CONFIRM_ATTEMPTS
    let exhausted = !terminal && attempts >= MAX_RETRY_ATTEMPTS
    return {
      code,
      status,
      message,
      attempts,
      terminal,
      exhausted,
      notify: terminal || attempts === 1 || exhausted
    }
  }

  /** 失败原因文案（群汇总与私聊明细共用） */
  failureReason (failed) {
    let reason = failed.status === 'captcha' ? '验证码未过'
      : failed.status === 'ck_expired' ? 'CK失效'
      : failed.status === 'unknown' ? '结果未知'
      : failed.status === 'device_unavailable' ? '设备不可用'
      : failed.status === 'invalid' ? '无效码待确认'
      : '兑换失败'
    if (failed.exhausted) reason += '（已停止重试）'
    return reason
  }

  /** 判断账号是否为国服；这里只推断区服，不发起请求 */
  isCnAccount (game, uid, ckInfo) {
    let mysApi = new MysApi(uid, ckInfo.ck, { game, device: ckInfo.device_id, log: false })
    return /cn_|_cn/.test(mysApi.server)
  }

  /** B服（渠道服）网页兑换接口不认角色，跳过避免无效请求 */
  isBilibiliAccount (game, uid) {
    if (game !== 'gs' && game !== 'sr') return false
    return String(uid || '').charAt(0) === '5'
  }

  /** 兑换单个码，返回状态 */
  async redeemOne (game, uid, code, ckInfo, deviceId) {
    // 用账号固定设备替换 cookie 里的 _MHYUUID
    let ck = replaceDeviceInCk(ckInfo.ck, deviceId)
    // 构造 MysInfo 需要的伪事件对象（checkCode 会用到 e.game 判断游戏类型）
    let fakeE = { game, uid, user_id: ckInfo.qq, noTips: true }
    let mysInfo = new MysInfo(fakeE)
    mysInfo.uid = uid
    mysInfo.ckUser = {
      ck,
      device: deviceId
    }
    mysInfo.ckInfo = { ck, uid }

    let mysApi = new MysApi(uid, ck, { game, device: deviceId })
    try {
      // 显式传入 deviceId，避免被账号已绑定的 Redis 设备 ID 覆盖
      let res = await mysApi.getData('useCdk', { cdk: code, deviceId })
      if (res === false || !res) {
        logger.info(`[自动兑换码] UID:${uid} 兑换 ${code}：接口无返回`)
        return { status: 'unknown', message: '接口无返回' }
      }
      // checkCode 内部会处理 CK 失效刷新、验证码（geetest/test-nine）等，
      // 遇到 1034/10035 会自动走打码流程（api.yaml 配置 type=0 即 test_nine）
      res = await mysInfo.checkCode(res, 'useCdk', mysApi, { cdk: code, deviceId }, true)
      if (res === false) {
        logger.info(`[自动兑换码] UID:${uid} 兑换 ${code}：验证码或校验未通过`)
        return { status: 'unknown', message: '验证码或校验未通过' }
      }

      let retcode = Number(res?.retcode)
      let message = resultMessage(res)

      let status = 'failed'
      if (retcode === 0) {
        status = 'success'
      } else if ([1034, 10035].includes(retcode)) {
        // 验证码流程后仍返回验证码错误：打码失败/未配打码服务
        status = 'captcha'
      } else if (isLoginFailure(res, retcode, message)) {
        status = 'ck_expired'
      } else if (retcode === -2011) {
        // 冒险等阶不足属于账号级永久限制，重试无意义
        status = 'not_eligible'
      } else if (retcode === -1073) {
        // 该区服没有角色，属于账号级永久限制，重试无意义
        status = 'no_role'
      } else if (isUsedMessage(message) || retcode === -2017) {
        status = 'used'
      } else if (isExpiredMessage(message) || [-2018, -2020].includes(retcode)) {
        status = 'expired'
      } else if (isInvalidMessage(message) || [-2016, -2001, -2002].includes(retcode)) {
        status = 'invalid'
      }

      // 终态判断、账本写入和重试次数由上层 scanAndRedeem 统一处理
      logger.info(`[自动兑换码] UID:${uid} 兑换 ${code}：${STATUS_TEXT[status] || status}${message ? `（${String(message).slice(0, 80)}）` : ''}`)
      return { status, message }
    } finally {
      // CK 自动刷新成功后，本轮后续兑换码复用新 CK，避免反复拿旧 CK 请求和刷新
      if (mysApi.cookie && mysApi.cookie !== ck) {
        ckInfo.ck = mysApi.cookie
        logger.info(`[自动兑换码] UID:${uid} CK 已自动刷新`)
      }
      ckInfo.device_id = deviceId
    }
  }

  /** 账号固定设备 key：同一米游社账号跨游戏共用一个设备 */
  deviceKey (ckInfo, uid) {
    let identity = String(ckInfo.ltuid || `${ckInfo.qq || ''}:${uid}`)
    let hash = crypto.createHash('sha256').update(identity).digest('hex')
    return `genshin:autoExchange:device:${hash}`
  }

  /** 标记该固定设备由自动兑换生成，避免其生成的指纹被误判为用户绑定指纹 */
  deviceSourceKey (ckInfo, uid) {
    return `${this.deviceKey(ckInfo, uid)}:source`
  }

  /** 读取用户通过“绑定设备”写入的 ID、资料、指纹以及指纹对应的设备 */
  async getBoundDeviceState (ckInfo) {
    let ltuid = String(ckInfo.ltuid || MysApi.getLtuid(ckInfo.ck) || '')
    if (!ltuid) return { ltuid: '', id: '', profile: '', fp: '', fpDevice: '' }
    let [genshinId, zzzId, genshinProfile, zzzProfile, genshinFp, zzzFp, genshinFpDevice, zzzFpDevice] = await Promise.all([
      redis.get(`genshin:device_fp:${ltuid}:id`),
      redis.get(`ZZZ:DEVICE_FP:${ltuid}:ID`),
      redis.get(`genshin:device_fp:${ltuid}:bind`),
      redis.get(`ZZZ:DEVICE_FP:${ltuid}:BIND`),
      redis.get(`genshin:device_fp:${ltuid}:fp`),
      redis.get(`ZZZ:DEVICE_FP:${ltuid}:FP`),
      redis.get(`genshin:device_fp:${ltuid}:fp_device`),
      redis.get(`ZZZ:DEVICE_FP:${ltuid}:FP_DEVICE`)
    ])
    return {
      ltuid,
      id: genshinId || zzzId || '',
      profile: genshinProfile || zzzProfile || '',
      fp: genshinFp || zzzFp || '',
      // 指纹来源与 fp 保持一致：genshin 有指纹时用 genshin 的映射，否则用 ZZZ 的
      fpDevice: String((genshinFp ? genshinFpDevice : zzzFpDevice) || '')
    }
  }

  /**
   * 设备优先级（与签到、手动兑换保持一致）：
   * 1. 用户明确绑定的 device_id（配套绑定 device_fp）；
   * 2. 用户绑定资料（包含 device_id 时直接使用，否则使用 CK 原设备 ID）；
   * 3. 自动兑换已生成的固定设备（保持既有账号设备不变）；
   * 4. CK 原设备 ID（插件其它功能也在使用，避免同账号设备不一致）；
   * 5. 以上都没有时生成并保存固定随机设备。
   */
  async getPreferredDeviceId (ckInfo, uid) {
    let state
    try {
      state = await this.getBoundDeviceState(ckInfo)
    } catch (error) {
      // 无法确认绑定状态时不能贸然随机，优先使用 CK 原设备
      logger.warn(`[自动兑换码] UID:${uid} 读取绑定设备失败，使用CK原设备：${error?.message || error}`)
      return ckInfo.device_id || null
    }

    if (!state.ltuid) return ckInfo.device_id || null
    if (state.id) return state.id

    let profileDeviceId = ''
    if (state.profile) {
      try {
        let profile = JSON.parse(state.profile)
        profileDeviceId = String(profile?.device_id || profile?.deviceId || '').trim()
      } catch (error) {
        logger.warn(`[自动兑换码] UID:${uid} 绑定设备资料无法解析：${error?.message || error}`)
      }
    }

    // 用户明确绑定的资料优先于自动兑换生成的固定随机设备，
    // 否则先跑过自动兑换再绑定设备时，会继续用旧随机设备搭配新绑定指纹。
    if (state.profile) {
      if (profileDeviceId) return profileDeviceId
      if (ckInfo.device_id) return ckInfo.device_id
      logger.warn(`[自动兑换码] UID:${uid} 存在绑定设备资料但没有可用device_id，本轮暂缓兑换`)
      return null
    }

    let sourceKey = this.deviceSourceKey(ckInfo, uid)
    let randomSource = ''
    let randomDeviceId = ''
    try {
      [randomSource, randomDeviceId] = await Promise.all([
        redis.get(sourceKey),
        redis.get(this.deviceKey(ckInfo, uid))
      ])
    } catch (error) {
      logger.warn(`[自动兑换码] UID:${uid} 读取自动设备标记失败，使用CK原设备：${error?.message || error}`)
      return ckInfo.device_id || null
    }

    // 自动兑换自己生成的固定设备及其指纹，保持整套随机设备，不与绑定资料混搭。
    // 标记中同时记录设备ID，避免设备 key 被单独删除后复用旧指纹。
    // Redis 没有标记时 get 返回 null，必须先转成字符串再判断。
    let sourceMark = String(randomSource || '')
    let sourceDeviceId = sourceMark.startsWith('random:') ? sourceMark.slice('random:'.length) : ''
    if (randomDeviceId && sourceDeviceId === randomDeviceId) return randomDeviceId

    // source 与设备 key 暂时不一致时，以指纹实际绑定的设备为准
    if (state.fp && state.fpDevice && sourceDeviceId && state.fpDevice === sourceDeviceId) {
      return sourceDeviceId
    }

    // 设备 key 被清理但 source 仍在：继续使用 source 中记录的设备
    if (sourceDeviceId && !randomDeviceId && !state.fpDevice) return sourceDeviceId

    // 指纹/设备 key 能对应上但 source 标记丢失时，恢复标记并继续使用同一设备
    if (state.fp && randomDeviceId && (!state.fpDevice || state.fpDevice === randomDeviceId)) {
      try {
        await redis.set(sourceKey, `random:${randomDeviceId}`)
      } catch (error) {
        logger.warn(`[自动兑换码] UID:${uid} 恢复自动设备标记失败：${error?.message || error}`)
      }
      return randomDeviceId
    }

    // 只有指纹、没有绑定资料和自动设备记录时，沿用 CK 原设备
    if (state.fp) {
      if (ckInfo.device_id) return ckInfo.device_id
      logger.warn(`[自动兑换码] UID:${uid} 存在设备指纹但没有可用device_id，本轮暂缓兑换`)
      return null
    }

    // 没有绑定、没有历史指纹和固定设备时，优先使用 CK 原设备，与签到/手动兑换保持一致
    if (ckInfo.device_id) return ckInfo.device_id

    return await this.getStableDeviceId(ckInfo, uid)
  }

  /** 获取账号固定随机设备；只有确认无绑定信息且 Redis 可用时才使用 */
  async getStableDeviceId (ckInfo, uid) {
    let key = this.deviceKey(ckInfo, uid)
    let sourceKey = this.deviceSourceKey(ckInfo, uid)
    try {
      let saved = await redis.get(key)
      if (saved) {
        await redis.set(sourceKey, `random:${saved}`)
        return saved
      }
      let deviceId = randomDeviceId()
      let claimed = await redis.set(key, deviceId, { NX: true })
      let current = claimed ? deviceId : await redis.get(key)
      if (!current) return null
      await redis.set(sourceKey, `random:${current}`)
      return current
    } catch (error) {
      // Redis 不可用时无法保证设备固定，本轮不使用一次性随机设备
      logger.warn(`[自动兑换码] UID:${uid} 无法保存固定设备，本轮暂缓兑换：${error?.message || error}`)
      return null
    }
  }

  /** 兑换码基线 key */
  baselineKey (game) {
    return `genshin:autoExchange:baseline:${game}`
  }

  /** 返回已见过的兑换码集合；null 表示尚未建立基线 */
  async getBaseline (game) {
    let raw = await redis.get(this.baselineKey(game))
    if (raw === null) return null
    let codes = JSON.parse(raw)
    if (!Array.isArray(codes)) throw new Error('基线数据格式错误')
    return new Set(codes.map(codeKey).filter(Boolean))
  }

  /** 保存兑换码基线 */
  async saveBaseline (game, codes) {
    try {
      let keys = [...new Set([...codes].map(codeKey).filter(Boolean))]
      await redis.set(this.baselineKey(game), JSON.stringify(keys))
      return true
    } catch (error) {
      logger.error(`[自动兑换码] ${GAME_NAME[game]} 保存兑换码基线失败：${error?.message || error}`)
      return false
    }
  }

  /** 账本 key */
  ledgerKey (game, uid, code) {
    let hash = crypto.createHash('sha256').update(`${game}:${uid}:${codeKey(code)}`).digest('hex')
    return `genshin:autoExchange:done:${hash}`
  }

  async isDone (game, uid, code) {
    try {
      return !!(await redis.get(this.ledgerKey(game, uid, code)))
    } catch (error) {
      return false
    }
  }

  async markDone (game, uid, code) {
    try {
      await redis.set(this.ledgerKey(game, uid, code), '1', { EX: LEDGER_TTL })
    } catch (error) {
      logger.error(`[自动兑换码] 记录账本失败：${error.message}`)
    }
  }

  /** 重试计数 key：同一账号+游戏+码；带上纪元，重置后旧计数自动失效 */
  attemptKey (game, uid, code) {
    let hash = crypto.createHash('sha256').update(`${game}:${uid}:${codeKey(code)}`).digest('hex')
    return `genshin:autoExchange:attempt:${attemptEpoch ? `${attemptEpoch}:` : ''}${hash}`
  }

  /** 累计尝试次数；Redis 异常时按首次处理，避免直接放弃 */
  async bumpAttempts (game, uid, code) {
    let key = this.attemptKey(game, uid, code)
    try {
      let count = Number(await redis.incr(key)) || 1
      if (count === 1) await redis.expire(key, ATTEMPT_TTL)
      return count
    } catch (error) {
      logger.warn(`[自动兑换码] 读取重试次数失败，按首次尝试处理：${error?.message || error}`)
      return 1
    }
  }

  /**
   * CK 变化（或首次记录）时清空该账号当前的兑换尝试计数：
   * CK 失效/刷新后重新获得重试机会，已耗尽次数的旧码也能再次补兑。
   */
  async resetAttemptsIfCkChanged (game, uid, ckInfo, codes) {
    let ckHash = crypto.createHash('sha256').update(String(ckInfo?.ck || '')).digest('hex')
    let key = `genshin:autoExchange:ck:${game}:${uid}`
    try {
      let prev = await redis.get(key)
      if (prev === ckHash) return
      await Promise.all(codes.map(code => redis.del(this.attemptKey(game, uid, code))))
      if (prev) logger.info(`[自动兑换码] ${GAME_NAME[game]} UID:${uid} CK 已更新，失败码重试次数已重置`)
      await redis.set(key, ckHash)
    } catch (error) {
      logger.warn(`[自动兑换码] UID:${uid} 检查 CK 变化失败：${error?.message || error}`)
    }
  }

  accountKey (game, uid) {
    return `genshin:autoExchange:account:${game}:${uid}`
  }

  /** 账号是否已完成首次接入；Redis 异常时按已就绪处理，避免重复补兑历史码 */
  async isAccountReady (game, uid) {
    try {
      return !!(await redis.get(this.accountKey(game, uid)))
    } catch (error) {
      logger.warn(`[自动兑换码] UID:${uid} 读取账号就绪标记失败，按已就绪处理：${error?.message || error}`)
      return true
    }
  }

  async markAccountReady (game, uid) {
    try {
      await redis.set(this.accountKey(game, uid), '1')
      return true
    } catch (error) {
      logger.warn(`[自动兑换码] UID:${uid} 写入账号就绪标记失败：${error?.message || error}`)
      return false
    }
  }

  async markAccountsReady (game, uids) {
    if (!uids.length) return true
    let results = await Promise.all(uids.map(uid => this.markAccountReady(game, uid)))
    return results.every(Boolean)
  }

  /**
   * 每个游戏只执行一次账号状态迁移：
   * 升级/首次运行时把启动快照里已有的账号标记为已就绪，避免它们补兑历史码；
   * 快照之后才绑定的账号不标记，会补兑当前可用码。
   * 快照读取失败时回退为按当前账号全量标记，避免误伤大量老账号。
   */
  async ensureAccountsInitialized (game, uids) {
    let key = `genshin:autoExchange:accounts:${game}`
    try {
      if (await redis.get(key)) return true
    } catch (error) {
      logger.warn(`[自动兑换码] ${GAME_NAME[game]} 读取账号迁移标记失败：${error?.message || error}`)
      return false
    }

    let snapshot = this.accountSnapshot
    if (!snapshot && this.accountSnapshotReady) {
      try {
        snapshot = await this.accountSnapshotReady
      } catch (error) {
        snapshot = null
      }
    }

    let toMark = uids
    if (snapshot) {
      let existing = new Set(snapshot[game] || [])
      toMark = uids.filter(uid => existing.has(uid))
      let lateCount = uids.length - toMark.length
      if (lateCount > 0) {
        logger.info(`[自动兑换码] ${GAME_NAME[game]} 检测到 ${lateCount} 个升级后新绑定账号，将补兑当前可用码`)
      }
    }

    let marked = await this.markAccountsReady(game, toMark)
    if (!marked) return false
    try {
      await redis.set(key, '1')
      return true
    } catch (error) {
      logger.warn(`[自动兑换码] ${GAME_NAME[game]} 写入账号迁移标记失败：${error?.message || error}`)
      return false
    }
  }

  /** 群聊汇总通知 */
  async sendSummary (summary, biliSkips = {}) {
    // 成功次数按“账号 × 兑换码”统计，同时单独统计涉及多少个码
    let successCount = 0
    let successCodes = new Set()
    let failedAccounts = summary.filter(item => item.failed.length > 0)
    let terminalCounts = { used: 0, expired: 0, invalid: 0 }
    for (let item of summary) {
      for (let result of item.results) {
        if (result.status === 'success') {
          successCount++
          successCodes.add(result.code)
        }
        if (!result.terminal) continue
        if (Object.hasOwn(terminalCounts, result.status)) terminalCounts[result.status]++
      }
    }

    // 按游戏统计账号维度：完成 / 跳过 / 验证码失败 / 账号异常 / 兑换失败
    let gameStats = {}
    for (let item of summary) {
      let game = item.game || 'unknown'
      if (!gameStats[game]) {
        gameStats[game] = { completed: 0, skipped: 0, captcha: 0, accountError: 0, failed: 0 }
      }
      let stats = gameStats[game]
      if (item.skipped) {
        stats.skipped++
        continue
      }
      let statuses = item.results.map(result => result.status)
      if (statuses.includes('success')) {
        stats.completed++
      } else if (statuses.includes('captcha')) {
        stats.captcha++
      } else if (statuses.some(status => ['ck_expired', 'no_role', 'not_eligible'].includes(status))) {
        stats.accountError++
      } else if (statuses.length && statuses.every(status => ['used', 'expired'].includes(status))) {
        stats.skipped++
      } else if (statuses.length) {
        stats.failed++
      }
    }

    let publicLines = ['【自动兑换码】兑换结果汇总']
    publicLines.push(`成功兑换 ${successCount} 次${successCodes.size ? `（涉及 ${successCodes.size} 个兑换码）` : ''}`)
    let terminalParts = []
    if (terminalCounts.used) terminalParts.push(`${terminalCounts.used} 次已兑换`)
    if (terminalCounts.expired) terminalParts.push(`${terminalCounts.expired} 次已过期`)
    if (terminalParts.length) publicLines.push(`另有 ${terminalParts.join('、')}（未计入失败）`)

    publicLines.push('')
    for (let game of AUTO_GAMES) {
      let stat = gameStats[game] || { completed: 0, skipped: 0, captcha: 0, accountError: 0, failed: 0 }
      let biliCount = Number(biliSkips[game]) || 0
      let parts = [
        `完成 ${stat.completed} 个账号`,
        `跳过 ${stat.skipped} 个`,
        `验证码失败 ${stat.captcha} 个`,
        `账号异常 ${stat.accountError} 个`
      ]
      if (stat.failed) parts.push(`兑换失败 ${stat.failed} 个`)
      let bili = biliCount ? `（另有B服账号 ${biliCount} 个已跳过）` : ''
      publicLines.push(`【${GAME_NAME[game]}】${parts.join('，')}${bili}`)
    }

    // 失败按 游戏 -> 原因 归类，群消息直接展示游戏和原因，便于定位
    let byGame = {}
    for (let item of failedAccounts) {
      let gameName = item.gameName || GAME_NAME[item.game] || item.game || '未知游戏'
      if (!byGame[gameName]) byGame[gameName] = {}
      for (let failed of item.failed) {
        let reason = this.failureReason(failed)
        byGame[gameName][reason] = byGame[gameName][reason] || new Set()
        byGame[gameName][reason].add(item.qq)
      }
    }

    if (failedAccounts.length) {
      publicLines.push('')
      publicLines.push('兑换失败明细：')
      for (let gameName of Object.keys(byGame)) {
        publicLines.push(`【${gameName}】`)
        for (let reason of Object.keys(byGame[gameName])) {
          let qqs = [...byGame[gameName][reason]].filter(qq => qq != null && qq !== '').map(String)
          publicLines.push(`${reason}：${qqs.join('、')}`)
        }
      }
    }

    let cfg = Cfg.getConfig('config')
    let groups = cfg.autoExchangePushGroup
    if (!Array.isArray(groups)) groups = groups == null || groups === '' ? [] : [groups]
    let masterQQ = botCfg.masterQQ
    let master = botCfg.master
    let masterList = Array.isArray(masterQQ) ? masterQQ : [masterQQ].filter(Boolean)
    let hasMaster = masterList.length > 0 || Object.keys(master || {}).length > 0

    let publicMsg = publicLines.join('\n')

    // 主人私聊明细：在汇总基础上补充账号 UID、兑换码和接口原文
    let detailLines = [...publicLines]
    if (failedAccounts.length) {
      detailLines.push('')
      detailLines.push('失败明细（账号/兑换码）：')
      for (let item of failedAccounts) {
        let gameName = item.gameName || GAME_NAME[item.game] || item.game || '未知游戏'
        for (let failed of item.failed) {
          let message = failed.message ? `：${String(failed.message).slice(0, 80)}` : ''
          detailLines.push(`【${gameName}】UID:${item.uid}（QQ:${item.qq}）${failed.code}：${this.failureReason(failed)}${message}`)
        }
      }
    }
    let detailMsg = detailLines.join('\n')

    if (groups.length) {
      await sendSignTaskNotice(publicMsg, {
        manual: false,
        groups,
        label: '自动兑换码群推送',
        waitForGroup: () => common.sleep(1000)
      })
      if (hasMaster && failedAccounts.length) {
        await sendSignTaskNotice(detailMsg, {
          manual: false,
          groups: [],
          masterQQ,
          master,
          label: '自动兑换码明细推送'
        })
      }
    } else {
      await sendSignTaskNotice(detailMsg, {
        manual: false,
        groups: [],
        masterQQ,
        master,
        label: '自动兑换码推送'
      })
    }
  }
}
