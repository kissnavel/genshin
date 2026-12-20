import { setTimeout as sleep } from 'node:timers/promises'

// 只使用固定的客服查询地址；私聊链接仅用于识别游戏、区服和本次授权，不请求用户提供的 URL。
export const games = {
  gs: { name: '原神', currency: '创世结晶', biz: 'hk4e', path: 'hk4e_self_help_query/User',
    info: 'GetUserInfo', income: 'GetCrystalLog', pass: 'GetBattlePath' },
  sr: { name: '星穹铁道', currency: '古老梦华', biz: 'hkrpg', path: 'hkrpg_self_help_inquiry',
    info: 'UserInfo/GetUserInfo', income: 'Dreams/GetList', pass: 'BattleBass/GetList' },
  zzz: { name: '绝区零', currency: '菲林底片', biz: 'nap', path: 'nap_self_help_query',
    info: 'UserInfo/GetUserInfo', income: 'Coin/GetList', pass: 'Coin/GetList', gift: 'Coin/GetList' }
}

export class PayError extends Error {}

export function parsePayLink (message) {
  const match = message.match(/https:\/\/[^\s<>]+/i)
  if (!match) return null
  let url
  try { url = new URL(match[0].replaceAll('&amp;', '&')) } catch { return null }
  if (!/\.(mihoyo\.com|miyoushe\.com|hoyoverse\.com|hoyolab\.com)$/.test(url.hostname)) return null
  const query = new URLSearchParams(url.search)
  if (url.hash.includes('?')) {
    for (const [k, v] of new URLSearchParams(url.hash.slice(url.hash.indexOf('?')))) {
      if (!query.has(k)) query.set(k, v)
    }
  }
  const authKey = query.get('authkey')?.replaceAll(' ', '+')
  if (!authKey || (query.has('auth_appid') && query.get('auth_appid') !== 'csc')) return null
  const biz = query.get('game_biz') || ''
  const game = Object.keys(games).find(key => [games[key].biz + '_cn', games[key].biz + '_global'].includes(biz))
  if (!game && biz) return null
  const overseas = /\.(hoyoverse\.com|hoyolab\.com)$/.test(url.hostname)
  if (game && overseas !== biz.endsWith('_global')) return null
  const pathGame = /hkrpg/.test(url.pathname) ? 'sr' : /nap-self-help/.test(url.pathname) ? 'zzz' : /hk4e/.test(url.pathname) ? 'gs' : ''
  if (pathGame && game && pathGame !== game) return null
  return { game: game || pathGame || 'gs', overseas, authKey }
}

function endpoint (game, overseas, kind, key, cursor) {
  const api = games[game]
  const biz = `${api.biz}_${overseas ? 'global' : 'cn'}`
  let host = `public-operation-${api.biz}${overseas ? '-sg.hoyoverse.com' : '.mihoyo.com'}`
  if (game === 'gs' && !overseas && kind !== 'pass') host = 'hk4e-api.mihoyo.com'
  if (game === 'sr' && !overseas && kind === 'info') host = 'api-takumi.mihoyo.com'
  const url = new URL(`https://${host}/common/${api.path}/${api[kind]}`)
  const params = url.searchParams
  for (const [k, v] of Object.entries({
    sign_type: '2', authkey_ver: '1', auth_appid: 'csc', game_biz: biz, lang: 'zh-cn',
    app_client: 'bbs', bbs_game_role_required: biz, authkey: key
  })) params.set(k, v)
  if (game === 'gs') params.set('selfquery_type', kind === 'pass' ? '8' : '1')
  if (kind === 'info') return url
  params.set('size', '20')
  params.set('end_id', cursor)
  if (kind === 'income') {
    params.set('add_type', 'produce')
    if (game === 'sr') params.set('page_id', '4')
    if (game === 'zzz') params.set('source_point', 'SvcCenterSelf')
  }
  if (game === 'zzz') {
    params.set('coin_type', { income: 'monochrome_film', pass: 'battle_pass', gift: 'purchase_gift' }[kind])
  }
  return url
}

const labels = { info: '角色', income: '充值', pass: '战令', gift: '礼包' }

export class PayData {
  #key
  constructor (key, { game, overseas, uid, region, agent, transport = globalThis.fetch, wait = sleep }) {
    if (!key || !Object.hasOwn(games, game)) throw new PayError('缺少客服授权或游戏信息')
    this.#key = key
    this.game = game
    this.overseas = overseas
    this.uid = String(uid)
    this.region = region
    this.agent = agent
    this.transport = transport
    this.wait = wait
  }

  async request (kind, cursor = '') {
    const url = endpoint(this.game, this.overseas, kind, this.#key, cursor)
    let ret
    try {
      const response = await this.transport(url.toString(), {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(20000), agent: this.agent,
        headers: { Accept: 'application/json', 'Accept-Language': 'zh-CN,zh;q=0.9',
          Referer: this.overseas ? 'https://cs.hoyoverse.com/' : 'https://webstatic.mihoyo.com/' }
      })
      if (!response.ok) throw new PayError(`${labels[kind]}查询失败（HTTP ${response.status}）`)
      ret = await response.json()
    } catch (error) {
      // 网络错误可能含有完整 URL，不将其写入日志或回复。
      if (error instanceof PayError) throw error
      throw new PayError(`${labels[kind]}查询网络异常或响应格式错误`)
    }
    if ([-100, -101].includes(Number(ret?.retcode)) || /unknown auth appid/i.test(ret?.message)) {
      throw new PayError(`${labels[kind]}查询授权无效或过期，请重新登录或使用新的客服链接`)
    }
    if (![0, '0'].includes(ret?.retcode) || !ret.data) {
      const code = /^-?\d+$/.test(String(ret?.retcode)) ? ret.retcode : '未知'
      throw new PayError(`${labels[kind]}查询失败（错误码 ${code}）`)
    }
    return ret.data
  }

  async pages (kind) {
    const rows = new Map()
    let cursor = ''
    for (let page = 0; page < 500; page++) {
      const { list } = await this.request(kind, cursor)
      if (!Array.isArray(list)) throw new PayError(`${labels[kind]}记录格式异常`)
      if (!list.length) return [...rows.values()]
      const before = rows.size
      for (const row of list) {
        if (!row || (row.uid != null && String(row.uid) !== this.uid)) throw new PayError('流水与当前角色不符')
        const time = row.datetime || row.time
        let name = row.reason || row.action || row.type
        if (kind === 'pass') name = row.battle_path_type || row.buy_play_name || row.item_name
        if (kind === 'gift') name = row.item_name
        if (kind === 'income' && this.game === 'gs' && row.type === '购买空月祝福') name = row.type
        if (typeof time !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])-\d{2}/.test(time)) throw new PayError('流水缺少有效日期')
        const id = row.id == null ? '' : String(row.id)
        if ((typeof row.id === 'number' && !Number.isSafeInteger(row.id)) || (id && !/^\d+$/.test(id)) || (!id && kind === 'income')) {
          throw new PayError('流水 ID 不完整，无法安全合并')
        }
        const amount = kind === 'income' ? row.add_num ?? row.num : 0
        if (!/^[+-]?\d+$/.test(String(amount)) || !Number.isSafeInteger(Number(amount))) throw new PayError('流水数量格式异常')
        // 部分纪行、无名勋礼数据没有 ID。仅保存去重和统计所需字段，不保存 IP 等原始信息。
        const label = typeof name === 'string' ? name : ''
        const key = `${kind}:${id || `${time}:${label}`}`
        rows.set(key, { key, kind, time, label, amount: Number(amount) })
      }
      // 原神纪行、星铁战令等列表可能忽略游标，短页已是最后一页。
      if (list.length < 20) return [...rows.values()]
      const next = String(list.at(-1).id ?? '')
      if (!next || next === cursor || before === rows.size) throw new PayError(`${labels[kind]}分页未前进，无法确认记录完整`)
      cursor = next
      await this.wait(500)
    }
    throw new PayError('超过流水分页上限')
  }

  async filtrateData () {
    const role = await this.request('info')
    if (String(role.uid) !== this.uid || (role.region && this.region && role.region !== this.region)) {
      throw new PayError('客服记录与当前游戏 UID 或区服不符，请先切换到本人对应角色')
    }
    const rows = []
    for (const kind of this.game === 'zzz' ? ['income', 'pass', 'gift'] : ['income', 'pass']) {
      rows.push(...await this.pages(kind))
    }
    return rows
  }
}
