import md5 from 'md5'
import _ from 'lodash'
import fetch from 'node-fetch'
import cfg from '../../../../lib/config/config.js'
import getDeviceFp from '../getDeviceFp.js'
import ApiTool from './apiTool.js'

let HttpsProxyAgent = ''
export default class MysApi {
  /**
   * @param uid 游戏uid
   * @param cookie 米游社cookie
   * @param option 其他参数
   * @param option.log 是否显示日志
   * @param isSr 是否星铁
   * @param device 设备device_id
   */
  constructor(uid, cookie, option = { game: 'gs', device: '' }, Server = '', Biz = '', game = '') {
    this.uid = uid
    this.cookie = cookie
    this.game = game || option.game
    this.server = Server || this.getServer()
    this.biz = Biz
    this.apiTool = new ApiTool(this.uid, this.server, this.game, this.biz)
    /** 5分钟缓存 */
    this.cacheCd = 300

    this._device = option.device || this.device
    this.option = {
      log: true,
      ...option
    }

    this.types = [
      'test_nine',
      'recognize',
      'results',
      'in',
      'res',
      'qrCodeLogin',
      'qrCodeQuery',
      'AuthKey',
      'AuthKeyByCookieToken',
      'exchange',
      'getBySToken',
      'material'
    ]

    this.gttypes = [
      'recognize',
      'results'
    ]
  }

  /** ltuid -> 刷新结果缓存，避免同一次查询内重复刷新 */
  static ckRefreshCache = new Map()
  /** ltuid -> 刷新中的 Promise，避免并发重复刷新 */
  static ckRefreshTasks = new Map()
  /** 刷新结果缓存时间(ms) */
  static ckRefreshCacheTtl = 60 * 1000
  /** stoken列表短时缓存，避免多账号刷新时反复读取yaml */
  static skScanCache = null
  /** ltuid:region -> 星布活动会话 e_hyg_token 缓存 */
  static hygTokenCache = new Map()
  /** e_hyg_token 缓存时间(ms) */
  static hygTokenCacheTtl = 30 * 60 * 1000
  /** 换取失败后的冷却(ms)，避免 CK 失效时每条指令都去打 badge 接口 */
  static hygTokenFailTtl = 60 * 1000
  /** ltuid:region -> 最近一次换取失败的时间戳 */
  static hygTokenFailAt = new Map()
  /** 正在刷新 CK 的 ltuid：刷新内部回读星布数据时不再递归刷新，避免自锁 */
  static hygRefreshing = new Set()
  /** ltuid:region:uid -> 正在领取 e_hyg_token 的 Promise，并发时复用同一次领取 */
  static hygMintTasks = new Map()
  /** ltuid -> 上次领取 token 的时间：badge 登录太频繁会让新 token 直接失效，必须限流 */
  static hygMintAt = new Map()
  /** ltuid -> 上次领取时用的 CK 指纹：CK 变过说明旧 token 已作废，限流要让位给立即重领 */
  static hygMintHash = new Map()
  /** 同一通行证两次领取的最小间隔(ms) */
  static hygMintInterval = 3 * 60 * 1000

  /** 从ck中解析ltuid */
  static getLtuid(ck = '') {
    let ret = String(ck || '').match(/(?:ltuid_v2|account_id_v2|stuid)=(\d+)/)
    return ret ? ret[1] : ''
  }

  /** 是否为ck登录失效返回 */
  static isLoginError(res) {
    if (!res) return false
    let retcode = Number(res.retcode)
    if (![-1, -100, 1001, 10001, 10103].includes(retcode)) return false
    return /(登录|login|ck失效|cookie.*失效)/i.test(res.message || '')
  }

  /**
   * 自动刷新ck
   * @param ck 失效的ck
   * @returns {Promise<{ok: boolean, ck?: string, ltuid?: string, qq?: string, reason?: string}>}
   */
  static async refreshCk(ck, uid, game, force = false) {
    let ltuid = MysApi.getLtuid(ck)
    if (!ltuid) return { ok: false, reason: '无法解析ltuid' }

    let cache = MysApi.ckRefreshCache.get(ltuid)
    if (!force && cache && Date.now() - cache.at < MysApi.ckRefreshCacheTtl) return cache.ret

    if (MysApi.ckRefreshTasks.has(ltuid)) return await MysApi.ckRefreshTasks.get(ltuid)

    let task = MysApi.doRefreshCk(ltuid, uid, game)
    MysApi.ckRefreshTasks.set(ltuid, task)
    let ret
    try {
      ret = await task
    } finally {
      MysApi.ckRefreshTasks.delete(ltuid)
    }
    MysApi.ckRefreshCache.set(ltuid, { at: Date.now(), ret })
    return ret
  }

  /** SK 换票是通行证级操作，不用角色区服推断游戏。 */
  static async exchangeCkBySk(sk) {
    if (!sk?.stuid || !sk?.stoken || !sk?.mid) {
      return { ok: false, reason: 'stoken信息不完整' }
    }

    const overseas = sk.type ? sk.type === 'hoyolab' : !/cn_|_cn/.test(sk.region)
    const stoken = sk.sk || `stuid=${sk.stuid};stoken=${sk.stoken};mid=${sk.mid}`
    const api = new MysApi(sk.stuid, stoken, { game: 'bbs', log: false }, overseas ? 'os_asia' : 'cn_gf01')
    const valid = res => res?.retcode == null || Number(res.retcode) === 0
    let ltoken, cookieToken
    if (overseas) {
      const res = await api.getData('getBySToken')
      const tokens = res?.data?.tokens
      if (!valid(res) || !Array.isArray(tokens)) return { ok: false, reason: res?.message || '接口返回为空' }
      const getToken = (type, index) => tokens.find(t => Number(t?.token_type) === type)?.token ||
        (tokens[index]?.token_type == null ? tokens[index]?.token : undefined)
      ltoken = getToken(2, 0)
      cookieToken = getToken(4, 1)
    } else {
      const ltokenRes = await api.getData('exchange', { token: sk.stoken, type: 2, mid: sk.mid })
      if (!valid(ltokenRes) || !ltokenRes?.data?.token?.token) return { ok: false, reason: ltokenRes?.message || '获取ltoken_v2失败' }
      const cookieRes = await api.getData('exchange', { token: sk.stoken, type: 4, mid: sk.mid })
      if (!valid(cookieRes) || !cookieRes?.data?.token?.token) return { ok: false, reason: cookieRes?.message || '获取cookie_token_v2失败' }
      ltoken = ltokenRes.data.token.token
      cookieToken = cookieRes.data.token.token
    }
    if (!ltoken || !cookieToken) return { ok: false, reason: '换取Cookie返回的令牌不完整' }
    return {
      ok: true,
      ck: `ltoken_v2=${ltoken};ltuid_v2=${sk.stuid};account_id_v2=${sk.stuid};cookie_token_v2=${cookieToken};ltmid_v2=${sk.mid};account_mid_v2=${sk.mid};`
    }
  }

  /** 星布（hyg）是否国服 */
  static isHygCn(server = '', biz = '') {
    return /hyg_cn/i.test(biz) || /^prod_gf_cn$/.test(server) || /cn_|_cn/.test(server)
  }

  /** 从响应头取出 e_hyg_token，兼容 node-fetch 合并后的 Set-Cookie */
  static pickHygToken(headers) {
    if (!headers) return ''
    /** 收集所有 Set-Cookie：node-fetch v2 只有 raw()，undici 才有 getSetCookie()，get() 常只返回第一条 */
    const lists = []
    if (typeof headers.raw === 'function') lists.push(headers.raw()['set-cookie'] || [])
    if (typeof headers.getSetCookie === 'function') lists.push(headers.getSetCookie() || [])
    if (typeof headers.get === 'function') {
      const raw = headers.get('set-cookie')
      if (raw) lists.push(String(raw).split(/,(?=\s*[^;,]+=)/))
    }
    for (const list of lists) {
      for (const item of list || []) {
        const ret = String(item || '').match(/(?:^|;\s*)e_hyg_token=([^;,\s]+)/)
        if (ret) {
          try {
            return ret[1].includes('%') ? decodeURIComponent(ret[1]) : ret[1]
          } catch {
            return ret[1]
          }
        }
      }
    }
    return ''
  }

  /** badge 选角登录，换取星布活动侧 e_hyg_token（只依赖现有 CK，不额外查角色） */
  static async fetchHygToken({ cookie, server, uid, biz = '', agent }) {
    if (!cookie || !server || !uid) return { ok: false, reason: '缺少参数' }
    /** badge 请求不能夹带旧 e_hyg_token，否则服务端会把旧 token 原样回显 */
    cookie = MysApi.stripHygToken(cookie)
    const cn = MysApi.isHygCn(server, biz)
    const gameBiz = cn ? 'hyg_cn' : 'hyg_global'
    const url = cn
      ? `https://api-takumi.mihoyo.com/common/badge/v1/login/account?game_biz=${gameBiz}&lang=zh-cn`
      : `https://sg-act-public-api.hoyoverse.com/common/badge/v1/login/account?game_biz=${gameBiz}&lang=zh-cn`
    const headers = {
      'Content-Type': 'application/json',
      Cookie: cookie,
      'x-rpc-app_version': cn ? '2.118.1' : '4.23.0',
      'x-rpc-client_type': cn ? '2' : '4',
      'x-rpc-app_id': cn ? 'bll8iq97cem8' : 'c9oqaq3s3gu8',
      'User-Agent': cn
        ? 'Mozilla/5.0 (Linux; Android 13; XQ-BC52 Build/61.2.A.0.472A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/111.0.5563.116 Mobile Safari/537.36 miHoYoBBS/2.120.0'
        : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Referer: cn ? 'https://act.mihoyo.com/' : 'https://act.hoyoverse.com/'
    }
    /** 实测：badge 登录带 x-rpc-device_id 时仍然返回 token，但该 token 查市集必 -100（不带设备标识才有效），所以这里不带 device */
    let response
    try {
      response = await fetch(url, {
        method: 'post',
        headers,
        body: JSON.stringify({ game_biz: gameBiz, lang: 'zh-cn', region: server, uid: String(uid) }),
        timeout: 15000,
        ...(agent ? { agent } : {})
      })
    } catch (error) {
      return { ok: false, reason: error.message }
    }
    const res = await response.json().catch(() => null)
    const token = MysApi.pickHygToken(response.headers)
    if (!token) return { ok: false, res, reason: res?.message || '未下发 e_hyg_token' }
    return { ok: true, token, res }
  }

  /** CK 指纹：e_hyg_token 与签发它的会话绑定，CK 一变旧 token 必须整批作废 */
  static ckHash(ck) {
    const base = MysApi.stripHygToken(ck)
    return md5(base).slice(0, 12)
  }

  /** 去掉 CK 里的 e_hyg_token：活动 token 是独立凭证，混在登录 CK 里会让服务端回显旧 token */
  static stripHygToken(ck) {
    return String(ck || '').split(';').map(part => part.trim())
      .filter(part => part && !/^e_hyg_token=/i.test(part)).join('; ')
  }

  /**
   * 作废某通行证缓存的活动会话：服务端已经判定 token 无效时必须丢弃，
   * 否则 30 分钟的缓存会让插件一直带着一个死 token 重试。
   */
  static async invalidateHygToken(ltuid, server, uid, biz = '') {
    if (!ltuid) return
    const key = MysApi.hygTokenKey(ltuid, server, uid, biz)
    MysApi.hygTokenCache.delete(key)
    try {
      await redis.del(`genshin:hyg_token:${key}`)
    } catch { }
  }

  static hygTokenKey(ltuid, server, uid, biz = '') {
    /** 实测同一通行证下两个星布角色各自登录互不影响，但同一角色重复登录会顶掉上一个 token，故按角色分键 */
    return `${ltuid}:${/^hyg_cn/.test(String(server || '') + String(biz || '')) ? 'cn' : 'os'}:${uid}`
  }

  /** 只作废“CK 指纹已经对不上”的会话；CK 没变时保留 token，避免反复领取把彼此顶掉 */
  static async pruneHygTokens(ltuid, ck) {
    if (!ltuid) return
    const prefix = `${ltuid}:`
    const hash = MysApi.ckHash(ck)
    for (const [key, val] of [...MysApi.hygTokenCache.entries()]) {
      if (String(key).startsWith(prefix) && val?.hash && val.hash !== hash) {
        MysApi.hygTokenCache.delete(key)
        /** 换了 CK 就要允许立刻重领，失败冷却也一并清掉，否则会白等一分钟 */
        MysApi.hygTokenFailAt.delete(key)
      }
    }
    try {
      const keys = await redis.keys(`genshin:hyg_token:${ltuid}:*`)
      for (const key of keys || []) {
        const raw = await redis.get(key)
        let parsed = null
        try { parsed = raw ? JSON.parse(raw) : null } catch { }
        if (!parsed || parsed.hash !== hash) await redis.del(key)
      }
    } catch { }
  }

  /** 仅用本实例 CK 换 e_hyg_token；CK 由 upCookie/自动刷新维护，这里只负责领取与复用，失败返回空串 */
  async ensureHygToken() {
    if (this.game !== 'pet') return ''
    /** 历史 CK 里可能残留 e_hyg_token（旧版本写回），一律剥掉后按当前会话重新领，避免把作废 token 一直带着发 */
    if (/e_hyg_token=/i.test(this.cookie || '')) this.cookie = MysApi.stripHygToken(this.cookie)

    const ltuid = MysApi.getLtuid(this.cookie) || this.uid
    const key = MysApi.hygTokenKey(ltuid, this.server, this.uid, this.biz)

    /** CK 交给 upCookie/自动刷新维护；这里不再每次查询都换 CK（换 CK 会把刚领到的 token 全部作废） */

    const hash = MysApi.ckHash(this.cookie)
    const failedAt = MysApi.hygTokenFailAt.get(key) || 0
    if (Date.now() - failedAt < MysApi.hygTokenFailTtl) {
      logger.debug(`[星布] UID ${this.uid} e_hyg_token 换取冷却中，本次跳过`)
      return ''
    }
    const cached = MysApi.hygTokenCache.get(key)
    if (cached && cached.hash === hash && Date.now() - cached.at < MysApi.hygTokenCacheTtl) {
      this.appendHygToken(cached.token)
      return cached.token
    }
    /** 跨进程复用前先核对 CK 指纹：CK 换过就必须重新领取 */
    try {
      const saved = await redis.get(`genshin:hyg_token:${key}`)
      if (saved) {
        const parsed = JSON.parse(saved)
        if (parsed?.token && parsed.hash === hash) {
          MysApi.hygTokenCache.set(key, { token: parsed.token, uid: String(this.uid), hash, at: Date.now() })
          this.appendHygToken(parsed.token)
          return parsed.token
        }
      }
    } catch { }

    /** 同一角色重复登录会把上一个 token 顶掉，所以按角色限流；但 CK 换过时旧 token 已作废，必须立即重领 */
    const mintAt = MysApi.hygMintAt.get(String(this.uid)) || 0
    const mintHash = MysApi.hygMintHash.get(String(this.uid)) || ''
    if (Date.now() - mintAt < MysApi.hygMintInterval && mintHash === hash) {
      const reuse = MysApi.hygTokenCache.get(key)
      if (reuse?.token && reuse.hash === hash) {
        this.appendHygToken(reuse.token)
        return reuse.token
      }
      logger.debug(`[星布] UID ${this.uid} 距上次领取不足 ${MysApi.hygMintInterval / 60000} 分钟（${Math.round((Date.now() - mintAt) / 1000)}s 前），本次不再登录`)
      return ''
    }

    /** 同一账号并发时只能有一个在领 token：新 token 会顶掉旧 token，并发领取等于互相打死 */
    const inflight = MysApi.hygMintTasks.get(key)
    if (inflight) {
      const tok = await inflight.catch(() => '')
      if (tok) {
        this.appendHygToken(tok)
        return tok
      }
    }

    const agent = await this.getAgent()
    const task = (async () => {
      const mint = cookie => MysApi.fetchHygToken({
        cookie,
        server: this.server,
        uid: this.uid,
        biz: this.biz,
        agent
      })
      let ret = await mint(this.cookie)
      /** badge 用旧 CK 会被判登录失效：强制刷新一次 CK 再领，避免首次查询撞在过期 CK 上 */
      /** 刷新进行中（ckRefreshTasks 里已有该 ltuid）时不再强制刷新，否则会等自己而死锁 */
      if (!ret.ok && Number(ret.res?.retcode) === -100 && !MysApi.ckRefreshTasks.has(String(ltuid))) {
        const refresh = await MysApi.refreshCk(this.cookie, this.uid, this.game, true).catch(() => ({ ok: false }))
        if (refresh.ok && refresh.ck) {
          this.cookie = MysApi.stripHygToken(refresh.ck)
          ret = await mint(this.cookie)
        }
      }
      if (!ret.ok) {
        MysApi.hygTokenFailAt.set(key, Date.now())
        logger.warn(`[星布] UID ${this.uid} 获取 e_hyg_token 失败（retcode=${ret.res && ret.res.retcode} ${ret.reason}），请确认该账号已绑定可用的 stoken`)
        return ''
      }
      MysApi.hygTokenFailAt.delete(key)
      MysApi.hygMintAt.set(String(this.uid), Date.now())
      MysApi.hygMintHash.set(String(this.uid), hash)
      MysApi.hygTokenCache.set(key, { token: ret.token, uid: String(this.uid), hash, at: Date.now() })
      try {
        await redis.set(`genshin:hyg_token:${key}`, JSON.stringify({ token: ret.token, hash }), { EX: 1800 })
      } catch { }
      return ret.token
    })()

    MysApi.hygMintTasks.set(key, task)
    let token = ''
    try {
      token = await task
    } finally {
      if (MysApi.hygMintTasks.get(key) === task) MysApi.hygMintTasks.delete(key)
    }
    if (token) this.appendHygToken(token)
    logger.debug(`[星布] 领取结果 uid=${this.uid} ltuid=${ltuid} token=${token ? token.length + '字符' : '空'}`)
    return token
  }

  /** 把 e_hyg_token 拼到本实例 CK（不改写用户保存的 CK） */
  appendHygToken(token) {
    if (!token) return
    const base = MysApi.stripHygToken(this.cookie)
    this.cookie = base ? `${base}; e_hyg_token=${token}` : `e_hyg_token=${token}`
  }

  static pickHygTokenFromCookie(cookie = '') {
    return String(cookie || '').match(/(?:^|;\s*)e_hyg_token=([^;,\s]+)/)?.[1] || ''
  }

  /** 用stoken刷新ck并写回MysUsers */
  static async doRefreshCk(ltuid, uid, game) {
    MysApi.hygRefreshing.add(String(ltuid))
    try {
      const [{ default: Cfg }, { default: MysUser }] = await Promise.all([
        import('../Cfg.js'),
        import('./MysUser.js')
      ])

      /** 查找该ltuid对应的stoken（短时缓存，避免多账号刷新时反复扫描yaml） */
      let sks
      if (MysApi.skScanCache && Date.now() - MysApi.skScanCache.at < 10 * 1000) {
        sks = MysApi.skScanCache.sks
      } else {
        sks = await Cfg.getsks(true, '', false)
        MysApi.skScanCache = { at: Date.now(), sks }
      }
      let sk = Object.values(sks || {}).find(v => v && String(v.stuid) === String(ltuid))
      if (!sk) return { ok: false, reason: '无stoken' }

      const { ok, ck, reason } = await MysApi.exchangeCkBySk(sk)
      if (!ok) return { ok: false, reason }

      let mys = await MysUser.create(sk.stuid)
      if (!mys || !mys.ck) return { ok: false, reason: 'ck记录不存在' }

      mys.setCkData({ ck })
      await mys.save()
      try {
        await mys.initCache()
      } catch (error) {
        logger.error(`[自动刷新ck]ltuid:${ltuid} 刷新缓存失败：${error.message}`)
      }
      try {
        if (sk.userId && mys.getUids('pet').length) {
          const { default: NoteUser } = await import('./NoteUser.js')
          const user = await NoteUser.create({ user_id: sk.userId })
          // 每次 CK 刷新后都按新会话回读一次市集：token 与展示角色都是跟着新会话重建的，不能因为星空码已存在就跳过。
          if (user.mysUsers[mys.ltuid]) {
            const roles = await mys.getGameRole(mys.type === 'hoyolab' ? 'hoyolab' : 'mys')
            if (roles && Number(roles.retcode) === 0 && Array.isArray(roles.data?.list)) {
              await MysApi.syncPetStarCodes(user, mys, roles.data.list.filter(role => mys.getGameKey(role.game_biz) === 'pet'), { ck })
            }
          }
        }
      } catch (error) {
        logger.warn(`[星布] 刷新后同步异常：${error.message}`)
      }
      logger.mark(`[自动刷新ck]ltuid:${ltuid} qq:${sk.userId} 刷新成功`)
      /** CK 真变了才作废旧会话；没变就继续复用，避免反复领取 token 互相顶掉 */
      await MysApi.pruneHygTokens(ltuid, ck)
      return { ok: true, ck, ltuid: String(ltuid), qq: sk.userId }
    } catch (error) {
      logger.error(`[自动刷新ck]ltuid:${ltuid} 刷新异常：${error.message}`)
      return { ok: false, reason: '刷新异常' }
    } finally {
      MysApi.hygRefreshing.delete(String(ltuid))
    }
  }

  /** 用调用方传入的本次绑定或刷新 CK 查询市集，不回读共享账号对象的 CK。 */
  static async syncPetStarCodes(user, mys, petRoles = [], { ck } = {}) {
    if (!ck) return
    const boundUids = new Set(mys.getUids('pet'))
    const seenUids = new Set()
    const isOk = res => res?.retcode === 0 || res?.retcode === '0'
    const retcode = res => /^-?\d+$/.test(String(res?.retcode)) ? String(res.retcode) : '无'
    const playerUid = res => isOk(res) ? String(res.data?.player?.uid ?? '') : ''
    const createApi = ({ game_uid, game_biz, region }) => new MysApi(
      String(game_uid), ck, { game: 'pet', device: mys.device, log: false }, region, game_biz
    )
    const marketHome = api => api.getData('market_home', {}, false, true)
    const selectRole = api => api.getData('account', {
      headers: { 'Content-Type': 'application/json' }
    }, false, true)
    // 逐角色回读市集：星布展示角色跟着会话走，不能假设绑定时那一次就是当前展示的角色。
    let initialRole
    let displayedUid = ''
    let attemptedSwitch = false
    try {
      for (const role of petRoles) {
        const uid = String(role.game_uid || '')
        if (!boundUids.has(uid) || seenUids.has(uid)) continue
        seenUids.add(uid)

        let stage = '初始化市集请求'
        try {
          const api = createApi(role)
          // 仅首次探测当前展示角色，其余角色使用 account 选角。
          let res = null
          if (seenUids.size === 1) {
            stage = 'market_home'
            try {
              res = await marketHome(api)
            } catch {
              logger.warn(`[星布] UID ${uid} 初次 market_home 请求异常，将尝试选角后重查`)
            }
            displayedUid = playerUid(res)
            if (boundUids.size > 1 && boundUids.has(displayedUid)) {
              initialRole = petRoles.find(item => String(item.game_uid) === displayedUid && item.game_biz === role.game_biz)
            }
          }
          if (playerUid(res) !== uid) {
            attemptedSwitch = true
            displayedUid = '' // 即使请求失败，服务端也可能已经切换。
            stage = 'account'
            const switched = await selectRole(api)
            if (!isOk(switched)) {
              logger.warn(`[星布] UID ${uid} 切换到该角色失败（account retcode: ${retcode(switched)}）`)
              continue
            }
            stage = 'market_home'
            res = await marketHome(api)
            displayedUid = playerUid(res)
          }

          // 切换后也必须核对响应 UID，避免把别的角色的星空码写进来。
          const code = res?.data?.visit_code?.code
          if (!isOk(res)) {
            const tok = MysApi.pickHygTokenFromCookie(api.cookie)
            logger.warn(`[星布] UID ${uid} 的 market_home 查询失败（retcode: ${retcode(res)}，msg: ${res?.message || '空'}，e_hyg_token: ${tok ? `已带(${tok.length})` : '缺失'}）`)
          } else if (playerUid(res) !== uid) {
            logger.warn(`[星布] UID ${uid} 的 market_home 未返回目标角色，未保存星空码`)
          } else if (typeof code !== 'string' || !code.trim()) {
            /** 角色没开启联机模式时本来就没有星空码，属于正常情况，不当失败处理 */
            logger.mark(`[星布] UID ${uid} 市集已连通（未开联机，暂无星空码）`)
          } else if (String(user.getGameDs('pet').data[uid]?.starCode || '') === code.trim()) {
            logger.mark(`[星布] UID ${uid} 市集已连通，星空码未变化`)
          } else {
            stage = '保存星空码'
            if (await user.setPetStarCode(uid, code.trim())) {
              logger.mark(`[星布] UID ${uid} 市集已连通，星空码已更新`)
            } else {
              logger.warn(`[星布] UID ${uid} 不在当前用户的绑定列表，未保存星空码`)
            }
          }
        } catch {
          logger.warn(`[星布] 同步 UID ${uid} 的星空码失败（${stage} 异常），已跳过`)
        }
      }
    } finally {
      if (attemptedSwitch && initialRole && displayedUid !== String(initialRole.game_uid)) {
        let restored = false
        try {
          const api = createApi(initialRole)
          restored = isOk(await selectRole(api)) && playerUid(await marketHome(api)) === String(initialRole.game_uid)
        } catch {
          // 恢复失败不影响已保存的 CK 和星空码。
        }
        if (!restored) logger.warn(`[星布] 同步结束后未能恢复市集展示 UID ${initialRole.game_uid}`)
      }
    }
  }

  /* eslint-disable quotes */
  get device() {
    if (!this._device) this._device = this.getGuid()
    return this._device
  }

  getUrl(type, data = {}) {
    let urlMap = this.apiTool.getUrlMap({ ...data, deviceId: this.device })
    if (!urlMap[type]) return false

    let { url, query = '', body = '', config = '', types = '', sign = ''  } = urlMap[type]

    if (query) url += `?${query}`
    if (body) body = JSON.stringify(body)

    this.forumid = data.forumid || ''
    let headers = this.getHeaders(types, query, body, sign)

    // 如果有设备指纹，写入设备指纹
    if (data.deviceFp) {
      headers['x-rpc-device_fp'] = data.deviceFp
      // 兼容喵崽
      this._device_fp = { data: { device_fp: data.deviceFp } }
    }

    // 如果有设备ID，写入设备ID（传入的，这里是绑定设备方法1中的设备ID）
    if (data.deviceId) headers['x-rpc-device_id'] = data.deviceId

    // 如果有绑定设备信息，写入绑定设备信息，否则写入默认设备信息
    if (data?.deviceInfo && data?.modelName && data?.osVersion) {
      const osVersion = data.osVersion
      const modelName = data.modelName
      const deviceBrand = data.deviceInfo?.split('/')[0]
      const deviceDisplay = data.deviceInfo?.split('/')[3]
      try {
        headers['x-rpc-device_name'] = `${deviceBrand} ${modelName}`
        headers['x-rpc-device_model'] = modelName
        headers['x-rpc-csm_source'] = 'myself'
        // 国际服不需要绑定设备，故写入的'User-Agent'为国服
        headers['User-Agent'] = `Mozilla/5.0 (Linux; Android ${osVersion}; ${modelName} Build/${deviceDisplay}; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/111.0.5563.116 Mobile Safari/537.36 miHoYoBBS/2.118.1`
      } catch (error) {
        logger.error(`[genshin]设备信息解析失败：${error.message}`)
      }
    } else {
      try {
        headers['x-rpc-device_name'] = 'Sony XQ-BC52'
        headers['x-rpc-device_model'] = 'XQ-BC52'
        headers['x-rpc-csm_source'] = 'myself'
      } catch (error) {
        logger.error(`[genshin]设备信息解析失败：${error.message}`)
      }
    }

    if (type == 'deviceLogin' || type == 'saveDevice') {
      try {
        headers['x-rpc-sys_version'] = '13'
        headers['x-rpc-client_type'] = '2'
        headers['x-rpc-channel'] = 'miyousheluodi'
        headers['x-rpc-csm_source'] = 'home'
        headers['Host'] = 'bbs-api.miyoushe.com'
        headers['User-Agent'] = 'okhttp/4.9.3'
        headers['Referer'] = 'https://app.mihoyo.com/'
        headers['DS'] = this.getDs2()
      } catch (error) {
        logger.error(`[genshin]设备信息解析失败：${error.message}`)
      }
    }

    if (type == 'material') {
      headers['x-rpc-client_type'] = '4'
      headers['Referer'] = 'https://bbs-api-os.hoyolab.com/'
    }

    return { url, headers, body, config }
  }

  getServer() {
    const _uid = String(this.uid)
    const isSr = this.game == 'sr'
    const isZzz = this.game == 'zzz'
    const isWd = this.game == 'wd'
    const isPet = this.game == 'pet'
    if (isPet) {
      switch (_uid.slice(0, -8)) {
        case '6':
          return 'prod_official_us'// 美服
        case '7':
          return 'prod_official_eu'// 欧服
        case '8':
          return 'prod_official_asia'// 亚服
        case '9':
          return 'prod_official_cht'// 港澳台服
      }
    } else if (isWd) {
      switch (_uid.slice(0, -7)) {
        case '11':
          return 'cn_prod_bb01'// B服
        case '21':
          return 'cn_prod_mix01'// 渠道服(华为)
        case '10':
          return 'tw_prod_wd01'// 台服
        case '20':
          return 'glb_prod_wd01'// 国际服
      }
    } else if (isZzz) {
      switch (_uid.slice(0, -8)) {
        case '10':
          return 'prod_gf_us'// 美服
        case '15':
          return 'prod_gf_eu'// 欧服
        case '13':
          return 'prod_gf_jp'// 亚服
        case '17':
          return 'prod_gf_sg'// 港澳台服
      }
    } else {
      switch (_uid.slice(0, -8)) {
        case '5':
          return isSr ? 'prod_qd_cn' : 'cn_qd01'// B服
        case '6':
          return isSr ? 'prod_official_usa' : 'os_usa'// 美服
        case '7':
          return isSr ? 'prod_official_eur' : 'os_euro'// 欧服
        case '8':
        case '18':
          return isSr ? 'prod_official_asia' : 'os_asia'// 亚服
        case '9':
          return isSr ? 'prod_official_cht' : 'os_cht'// 港澳台服
      }
    }
    return isWd ? 'cn_prod_gf01' : (isPet| isZzz || isSr) ? 'prod_gf_cn' : 'cn_gf01'// 官服
  }

  async getData(type, data = {}, cached = false, refreshed = false) {
    /** 保留原始请求参数，ck刷新成功后重试使用；同时避免修改调用方传入的对象 */
    let originData = { ...data }
    data = { ...data }
    if (!this.types.includes(type)) {
      let ltuid
      if (this.game == 'bbs') {
        ltuid = this.uid
      } else {
        ltuid = MysApi.getLtuid(this.cookie)
      }
      if (ltuid) {
        let bindInfo = await redis.get(`genshin:device_fp:${ltuid}:bind`) || await redis.get(`ZZZ:DEVICE_FP:${ltuid}:BIND`)
        if (bindInfo) {
          try {
            bindInfo = JSON.parse(bindInfo)
            data = {
              ...data,
              productName: bindInfo?.deviceProduct,
              deviceType: bindInfo?.deviceName,
              modelName: bindInfo?.deviceModel,
              oaid: bindInfo?.oaid,
              osVersion: bindInfo?.androidVersion,
              deviceInfo: bindInfo?.deviceFingerprint,
              board: bindInfo?.deviceBoard
            }
          } catch (error) {
            bindInfo = null
          }
        }
        const { deviceFp } = await getDeviceFp.Fp(this.uid, this.cookie, this.game, this.biz, this.server)
        if (deviceFp) data = {
          ...data,
          deviceFp: deviceFp
        }
        let device_id = await redis.get(`genshin:device_fp:${ltuid}:id`) || await redis.get(`ZZZ:DEVICE_FP:${ltuid}:ID`)
        if (device_id) data = {
          ...data,
          deviceId: device_id
        }
      }
    }

    if (!this.types.includes(type)) {
      if (!this._device_fp && !data?.Getfp && !data?.headers?.['x-rpc-device_fp']) {
        this._device_fp = await this.getData('getFp', {
          ...data,
          Getfp: true
        })
      }
      if (type === 'getFp' && !data?.Getfp) return this._device_fp
    }

    let { url, headers, body, config } = this.getUrl(type, data)

    if (!url) return false

    // 星布市集依赖本次选角，不能复用切换前的响应。
    const petMarketSession = this.game === 'pet' && (type === 'account' || type === 'market_home')
    // account（badge 登录）本身就会下发新 token，不能提前领；只有 market_home 需要先补齐会话。
    if (petMarketSession && type !== 'account') await this.ensureHygToken()
    const isPayAuth = data.auth_appid === 'csc' && (type === 'AuthKey' || type === 'AuthKeyByCookieToken')
    let cacheKey = this.cacheKey(type, data)
    // 授权只属于当前请求的账号，不能按 UID 跨用户复用。
    if (!petMarketSession && !isPayAuth) {
      let cahce = await redis.get(cacheKey)
      if (cahce) return JSON.parse(cahce)
    }

    /** 记录本次请求实际使用的ck，刷新后判断是否需要重试 */
    let reqCk = this.cookie
    headers.Cookie = this.cookie

    if (data.headers) {
      headers = { ...headers, ...data.headers }
      delete data.headers
    }

    if (type == 'sign' && (data.validate || data.geetest_validate)) {
      headers["x-rpc-challenge"] = data.challenge || data.geetest_challenge
      headers["x-rpc-validate"] = data.validate || data.geetest_validate
      headers["x-rpc-seccode"] = `${data.validate || data.geetest_validate}|jordan`
    }

    if (!this.types.includes(type)) {
      if (type !== 'getFp' && !headers['x-rpc-device_fp'] && this._device_fp?.data?.device_fp) {
        headers['x-rpc-device_fp'] = this._device_fp.data.device_fp
      }
    }

    let param = {
      headers,
      agent: await this.getAgent(),
      timeout: 10000
    }
    if (isPayAuth) {
      param.redirect = 'error'
      param.headers['Content-Type'] = 'application/json; charset=utf-8'
    }
    if (body) {
      param.method = 'post'
      param.body = body
    } else {
      param.method = 'get'
    }
    let response = {}
    let start = Date.now()
    if (petMarketSession) {
      /** 活动侧只认本次领到的会话：发送前强制覆盖 Cookie，避免上层 headers 里的旧 CK 把 e_hyg_token 盖掉 */
      if (!param.headers) param.headers = {}
      /** 星布活动接口不校验 DS，也不需要签名：统一不带，避免把签到用的签名头带进活动域 */
      delete param.headers.DS
      delete param.headers.ds
      /** 设备标识会和活动会话绑定：带上反而让服务端判 -100，活动域一律不带 */
      delete param.headers['x-rpc-device_id']
      delete param.headers['x-rpc-device_fp']
      /**
       * 活动接口只回传 e_hyg_token 作为凭证，用户的 CK 不往活动域发送；
       * 但领 token 的 badge 接口必须用 CK，且 badge 请求里不能夹带 e_hyg_token，
       * 否则服务端会把夹带的旧 token 原样回显，新 token 根本发不出来。
       */
      const hygToken = (String(this.cookie).match(/e_hyg_token=([^;,\s]+)/) || [])[1] || ''
      const cleanCk = MysApi.stripHygToken(this.cookie)
      const isBadgeLogin = /\/common\/badge\/v1\/login\//.test(url)
      param.headers.Cookie = hygToken && !isBadgeLogin ? `e_hyg_token=${hygToken}` : cleanCk
    }
    if (this.gttypes.includes(type)) {
      param = {
        method: 'post',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: config
      }
    }

    try {
      response = await fetch(url, param)
    } catch (error) {
      logger.error(error.toString())
      return false
    }

    if (!response.ok) {
      if (type === 'useCdk' && /cn_|_cn/.test(this.server) && response.status === 429) {
        logger.warn(`[米游社接口][${type}][${this.uid}] HTTP 429 兑换接口限流`)
        // 429 可能没有 JSON 响应体，直接保留 HTTP 状态供兑换结果使用。
        return { api: type, httpStatus: 429, retcode: null, retryAfter: response.headers?.get('retry-after') || '' }
      }
      logger.error(`[米游社接口][${type}][${this.uid}] ${response.status} ${response.statusText}`)
      return false
    }
    if (this.option.log) {
      logger.mark(`[米游社接口][${type}][${this.uid}] ${Date.now() - start}ms`)
    }
    let res = await response.json()

    if (!res) {
      logger.mark('mys接口没有返回')
      return false
    }

    res.api = type

    if (petMarketSession && type === 'account' && (res.retcode === 0 || res.retcode === '0')) {
      // badge 登录若下发选角 Cookie，仅供此 API 实例紧接着查询市集，不写回用户 CK。
      const badge = MysApi.pickHygToken(response.headers)
      if (badge) {
        const key = MysApi.hygTokenKey(MysApi.getLtuid(this.cookie) || this.uid, this.server, this.uid, this.biz)
        MysApi.hygTokenCache.set(key, { token: badge, uid: String(this.uid), hash: MysApi.ckHash(this.cookie), at: Date.now() })
        this.appendHygToken(badge)
      }
    }

    /**
     * 活动会话失效时不再立刻重登：badge 登录越频繁，新 token 越会被判定失效（实测连续登录后 token 直接不可用，
     * 静默几分钟再登一次就恢复）。这里只提示 + 让上层走缓存/稍后重试。
     */
    if (petMarketSession && type === 'market_home' && MysApi.isLoginError(res)) {
      /** 服务端不认这个 token：立刻作废，下一次查询（3 分钟窗口外）重新登录领取 */
      await MysApi.invalidateHygToken(MysApi.getLtuid(reqCk) || this.uid, this.server, this.uid, this.biz)
      if (!this._hygWarned) {
        this._hygWarned = true
        logger.warn(`[星布] UID ${this.uid} 活动会话未生效（${res.message}）：已作废旧 token，${MysApi.hygMintInterval / 60000} 分钟后自动重新登录`)
      }
    }

    if (cached && !petMarketSession && !isPayAuth) this.cache(res, cacheKey)

    /** 社区签到使用 SK，不能换成 CK 重试；保留原始登录失效结果 */
    const isBbsSk = this.game === 'bbs' && /(?:^|;)\s*stoken\s*=/.test(reqCk)
    /** ck失效：自动刷新后重试一次，成功则继续查询 */
    if (!isBbsSk && !refreshed && !/exchange|getBySToken/.test(type) && MysApi.isLoginError(res)) {
      let refresh = await MysApi.refreshCk(reqCk, this.uid, this.game)
      if (refresh.ok && refresh.ck !== reqCk) {
        this.cookie = MysApi.stripHygToken(refresh.ck)
        return await this.getData(type, originData, cached, true)
      }
    }

    return res
  }

  getHeaders(types, query = '', body = '', sign = false) {
    const header = {
      'x-rpc-app_version': '2.118.1',
      'x-rpc-client_type': '5',
      'x-rpc-device_id': this._device,
      'User-Agent': 'Mozilla/5.0 (Linux; Android 13; XQ-BC52 Build/61.2.A.0.472A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/111.0.5563.116 Mobile Safari/537.36 miHoYoBBS/2.118.1',
      Referer: 'https://act.mihoyo.com/'
    }

    const header_os = {
      'x-rpc-app_version': '4.23.0',
      'x-rpc-client_type': '2',
      'x-rpc-device_id': this._device,
      'User-Agent': 'Mozilla/5.0 (Linux; Android 13; XQ-BC52 Build/61.2.A.0.472A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/111.0.5563.116 Mobile Safari/537.36 miHoYoBBSOversea/4.23.0',
      Referer: 'https://act.hoyolab.com/'
    }

    const header_bbs = {
      'x-rpc-app_version': '2.118.1',
      'x-rpc-channel': 'miyousheluodi',
      'x-rpc-client_type': '2',
      Referer: 'https://app.mihoyo.com/',
      'User-Agent': 'okhttp/4.9.3',
      'x-rpc-device_id': this._device,
      'x-rpc-device_model': 'XQ-BC52',
      'x-rpc-device_name': 'Sony XQ-BC52',
      'x-rpc-sys_version': '13'
    }

    let client
    if (/_cn/.test(this.biz) || /cn_|_cn/.test(this.server)) {
      client = header
    } else {
      client = header_os
    }

    let signgame = this.game == 'pet' ? 'hyg' : this.game == 'wd' ? 'nxx' : this.game == 'bh2' ? 'bh2' : this.game == 'bh3' ? 'bh3' : this.game == 'zzz' ? 'zzz' : this.game == 'sr' ? 'hkrpg' : 'hk4e'
    let x_rpc = {
      'x-rpc-device_model': 'XQ-BC52',
      'x-rpc-device_name': 'Sony XQ-BC52',
      'x-rpc-sys_version': '13',
      'x-rpc-signgame': signgame,
      'x-rpc-platform': 'android'
    }

    switch (types) {
      // 细分签到
      case 'sign':
        if (/_cn/.test(this.biz) || /cn_|_cn/.test(this.server))
          return {
            ...header,
            ...x_rpc,
            'X-Requested-With': 'com.mihoyo.hyperion',
            'x-rpc-channel': 'miyousheluodi',
            DS: this.SignDs()
          }
        else
          return {
            ...header_os,
            ...x_rpc,
            'X-Requested-With': 'com.mihoyo.hoyolab',
            'x-rpc-channel': 'google',
            DS: this.SignDs()
          }
      case 'bbs':
        return {
          ...header_bbs,
          DS: (sign ? this.bbsDs(query, body) : this.SignDs('7a047e46eadd8693f09513e55bdf6bd8'))
        }
      case 'qrcode':
        return {
          'Host': 'passport-api.miyoushe.com',
          'x-rpc-device_os': 'Windows 10 64-bit',
          'x-rpc-lifecycle_id': 'ad09f4ea50',
          'x-rpc-app_id': 'bll8iq97cem8',
          'x-rpc-device_id': this._device,
          'x-rpc-device_name': 'Chrome',
          'x-rpc-device_fp': '38d805974f6af',
          'x-rpc-client_type': '4',
          'x-rpc-game_biz': 'bbs_cn',
          'x-rpc-sdk_version': '2.54.0',
          'x-rpc-device_model': 'Chrome 149.0.0.0',
          'Content-Type': 'application/json',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36',
          'Connection': 'Keep-Alive',
          'Accept-Encoding': 'gzip, deflate, br'
        }
      case 'hoyocode':
        return {
          ...header_os
        }
      case 'authkey':
        return {
          ...header_bbs,
          DS: this.getDs2()
        }
      case 'exchange':
        return {
          ...header,
          'x-rpc-app_id': 'bll8iq97cem8'
        }
      case 'getBySToken':
        return {
          ...header_os,
          'x-rpc-app_id': 'c9oqaq3s3gu8'
        }
      case 'noheader':
        return {}
    }
    return {
      ...client,
      DS: this.getDs(query, body)
    }
  }

  getDs(q = '', b = '') {
    let n = ''
    if (/_cn/.test(this.biz) || /cn_|_cn/.test(this.server)) {
      n = 'xV8v4Qu54lUKrEYFZkJhB8cuOh9Asafs'
    } else {
      n = 'okr4obncj8bw5a65hbnn5oo6ixjc3l9w'
    }
    let t = Math.round(new Date().getTime() / 1000)
    let r = Math.floor(Math.random() * 900000 + 100000)
    let DS = md5(`salt=${n}&t=${t}&r=${r}&b=${b}&q=${q}`)
    return `${t},${r},${DS}`
  }

  getDs2() {
    let t = Math.round(new Date().getTime() / 1000)
    let r = this.randomString(6)
    let DS = md5(`salt=7a047e46eadd8693f09513e55bdf6bd8&t=${t}&r=${r}`)
    return `${t},${r},${DS}`
  }

  bbsDs(q = '', b, salt = 't0qEgfub6cvueAPgR5m9aQWWVciEer7v') {
    let t = Math.floor(Date.now() / 1000)
    let r = _.random(100001, 200000)
    let DS = md5(`salt=${salt}&t=${t}&r=${r}&b=${b}&q=${q}`)
    return `${t},${r},${DS}`
  }

  SignDs(salt = 'jEpJb9rRARU2rXDA9qYbZ3selxkuct9a') {
    let t = Math.floor(Date.now() / 1000)
    let r = this.randomString(6)
    let DS = md5(`salt=${salt}&t=${t}&r=${r}`)
    return `${t},${r},${DS}`
  }

  getGuid() {
    function S4() {
      return (((1 + Math.random()) * 0x10000) | 0).toString(16).substring(1)
    }

    return (S4() + S4() + '-' + S4() + '-' + S4() + '-' + S4() + '-' + S4() + S4() + S4())
  }

  randomString(length = 32) {
    let randomStr = ''
    for (let i = 0; i < length; i++) {
      randomStr += _.sample('abcdefghijklmnopqrstuvwxyz0123456789')
    }
    return randomStr
  }

  cacheKey(type, data) {
    return 'Yz:genshin:mys:cache:' + md5(this.uid + type + JSON.stringify(data))
  }

  async cache(res, cacheKey) {
    if (!res || res.retcode !== 0) return
    redis.setEx(cacheKey, this.cacheCd, JSON.stringify(res))
  }

  async getAgent() {
    let proxyAddress = cfg.bot.proxyAddress
    if (!proxyAddress) return null
    if (proxyAddress === 'http://0.0.0.0:0') return null

    if (/_cn/.test(this.biz) || /cn_|_cn/.test(this.server)) return null

    if (HttpsProxyAgent === '') {
      HttpsProxyAgent = await import('https-proxy-agent').catch((err) => {
        logger.error(err)
      })

      HttpsProxyAgent = HttpsProxyAgent ? HttpsProxyAgent.HttpsProxyAgent : undefined
    }

    if (HttpsProxyAgent) {
      return new HttpsProxyAgent(proxyAddress)
    }

    return null
  }
}