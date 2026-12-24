import plugin from '../../../lib/plugins/plugin.js'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import fetch from 'node-fetch'
import yaml from 'yaml'
import Cfg from '../model/Cfg.js'
import NoteUser from '../model/mys/NoteUser.js'
import MysApi from '../model/mys/mysApi.js'
import { games, parsePayLink, PayData, PayError } from '../model/payLogRequest.js'
import { mergeRecords, renderImgData } from '../model/payLogData.js'
import { currencyCode, currencyList, markets, preferenceFile, readPreference, priceSource } from '../model/payLogCurrency.js'
import { rateCommand, rateQuery } from '../model/payRateQuery.js'

const currencyCommand = /^#?(?:原神|星铁|星穹铁道|绝区零|\*|%|％)?(设置|查看|重置)?(?:充值|支付)(?:货币|币种|地区)\s*([^\s]{0,20})$/
const currencyHelp = `国际服统一估价币种（默认日元）\n${currencyList}\n设置：#充值货币 美元 或 #充值货币 USD\n查看：#充值货币　重置：#充值货币 重置\n比价：#充值汇率　各档价格：#充值汇率 日元\n本人所有国际服角色共用，国服固定人民币。不改变实际支付。`

const command = /^#?(原神|星铁|星穹铁道|绝区零|\*|%|％)?(更新)?(充值|消费)(记录|统计)(帮助)?$/
const serviceLink = /https:\/\/\S*(?:user-game-search|self-help-query|bill-record-user|customer-claim|player-log|user\.mihoyo\.com|auth_appid=csc)/i
const pending = new Set()

function gameOf (prefix, e) {
  if (prefix === '原神') return 'gs'
  if (['星铁', '星穹铁道', '*'].includes(prefix)) return 'sr'
  if (prefix) return 'zzz'
  return e.game || (e.isSr ? 'sr' : e.isZzz ? 'zzz' : 'gs')
}

// 只读取发起者自己的当前角色，不接受 @、任意指定 UID 或公共 CK。
async function boundUser (e) {
  // 消费信息只允许登录绑定者查看，不沿用战绩查询的主子账号代查。
  const owner = String(e.originalUserId || e.user_id || '')
  if (!owner || /[\\/\0]/.test(owner) || owner === '.' || owner === '..' || /^[A-Za-z]:/.test(owner)) throw new PayError('用户标识无效')
  return { owner, user: await NoteUser.create(owner) }
}

function currentRole ({ owner, user }, game) {
  const uid = String(user.getUid(game) || '')
  const role = uid && user.getUidData(uid, game)
  const mys = role?.type === 'ck' && user.mysUsers[role.ltuid]
  if (!/^\d{6,10}$/.test(uid) || !mys?.ck || !mys.hasUid(uid, game) || String(mys.ltuid) !== MysApi.getLtuid(mys.ck)) {
    throw new PayError(`请先登录绑定本人的${games[game].name}账号，并切换到对应的已登录 UID`)
  }
  const api = new MysApi(uid, mys.ck, { game, device: mys.device, log: false })
  const overseas = !/cn_|_cn/.test(api.server)
  if (mys.type && (mys.type === 'hoyolab') !== overseas) throw new PayError('账号与角色区服不一致，请刷新绑定信息')
  return { owner, game, uid, overseas, region: api.server, mys, api }
}

// 统一偏好只需本人任意一个已登录的国际服角色；查流水仍严格校验指定游戏的当前角色。
async function preferenceOwner (e) {
  const binding = await boundUser(e)
  let mainland = false
  for (const game of Object.keys(games)) {
    try {
      const role = currentRole(binding, game)
      if (role.overseas) return role
      mainland = true
    } catch (error) {
      if (!(error instanceof PayError)) throw error
    }
  }
  throw new PayError(mainland ? '国服固定按人民币标价统计。请先切换到本人已登录的国际服角色。' : '请先绑定本人任一游戏的国际服角色并切换到对应的已登录 UID。')
}

async function getPayKey ({ owner, mys, api, overseas }) {
  const request = () => api.getData(overseas ? 'AuthKeyByCookieToken' : 'AuthKey', { auth_appid: 'csc' }, false, true)
  // 国际服优先使用当前绑定，授权过期才通过本人的绑定刷新一次。
  if (overseas) {
    const result = await request()
    if (Number(result?.retcode) === 0 && result?.data?.authkey) return result.data.authkey
    if (![-100, -101, 10001].includes(Number(result?.retcode))) throw new PayError('国际服客服授权失败，请稍后重试')
  }
  const sks = await Cfg.getsks(false, owner, false)
  const sk = sks[`${mys.ltuid}_${owner}`]
  if (!sk?.sk || String(sk.userId) !== owner || String(sk.stuid) !== String(mys.ltuid) || (sk.type === 'hoyolab') !== overseas) {
    throw new PayError('未找到当前角色的有效登录信息，请重新绑定本人账号或私聊使用官方客服查询链接')
  }
  if (overseas) {
    const fresh = await MysApi.exchangeCkBySk(sk)
    if (!fresh.ok || MysApi.getLtuid(fresh.ck) !== String(mys.ltuid)) throw new PayError('国际服登录失效，请重新绑定')
    api.cookie = fresh.ck
  } else {
    api.cookie = sk.sk
  }
  const result = await request()
  if (Number(result?.retcode) !== 0 || !result?.data?.authkey) throw new PayError('客服授权失败，请重新登录本人账号')
  return result.data.authkey
}

function load (file) {
  if (!fs.existsSync(file)) return {}
  const data = yaml.parse(fs.readFileSync(file, 'utf8'))
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new PayError('充值存档格式异常，未覆盖原存档')
  return data
}

function save (file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(temp, yaml.stringify(data), { flag: 'wx', mode: 0o600 })
    fs.renameSync(temp, file)
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp)
  }
}

export class payLog extends plugin {
  dirPath = path.resolve('./data/payLog')

  constructor () {
    super({
      name: '充值记录', dsc: '原神、星铁、绝区零充值记录与消费统计', event: 'message', priority: 299,
      rule: [
        { reg: rateCommand, fnc: 'payRate' },
        { reg: currencyCommand, fnc: 'payCurrency' },
        { reg: command, fnc: 'payLog' },
        { reg: serviceLink, fnc: 'getAuthKey' }
      ]
    })
  }

  async payRate (e) {
    const match = rateCommand.exec(e.msg)
    if (!match) return false
    const { text, overview } = await rateQuery(match[1])
    let image
    if (overview) {
      try {
        image = await this.renderImg('genshin', 'html/payLog/payRate', overview, { retType: 'base64' })
      } catch { /* 无可用渲染器时直接发送文字汇率 */ }
    }
    await e.reply(image || text)
    return true
  }

  async payCurrency (e) {
    const match = currencyCommand.exec(e.msg)
    if (!match) return false
    const [, action, input] = match
    if (e.at) return e.reply('只能查看或设置本人的充值币种')
    if (['帮助', '列表', '支持'].includes(input) || (action === '设置' && !input)) return e.reply(currencyHelp)
    if (input && (action === '查看' || action === '重置')) return e.reply(currencyHelp)
    const reset = action === '重置' || ['重置', '默认', '恢复默认'].includes(input)
    const code = currencyCode(input)
    if (input && !reset && !code) return e.reply(`暂不支持该币种，未更改设置。\n${currencyHelp}`)
    try {
      const owner = await preferenceOwner(e)
      if (reset || code) save(preferenceFile(this.dirPath, owner), { currency: reset ? null : code })
      const pref = readPreference(this.dirPath, owner, load)
      const market = markets[pref.code]
      const result = reset ? '已恢复默认' : code ? '已设置' : pref.custom ? '当前设置' : '默认'
      await e.reply(`国际服统一估价 · ${result}：${market.name}（${pref.code}）\n本人原神、星铁、绝区零的国际服角色共用，国服不变。\n基准来源：${priceSource(market.source)}\n各档价格：#充值汇率 ${pref.code}\n查记录：#充值记录 / *充值记录 / %充值记录`)
    } catch (error) {
      await e.reply(error instanceof PayError ? error.message : '充值币种设置读取或保存失败，请稍后重试')
    }
    return true
  }

  async payLog (e) {
    const match = command.exec(e.msg)
    if (!match) return false
    const game = gameOf(match[1], e)
    if (!Object.hasOwn(games, game)) return false
    if (match[5]) return this.payLogHelp(e)
    return this.query(e, game, Boolean(match[2]))
  }

  async getAuthKey (e) {
    if (/auth_appid=webview_gacha|gacha_info|gacha_record/i.test(e.msg)) return false
    if (!e.msg.includes('authkey=')) return false
    if (e.isGroup || e.group) return e.reply('客服链接含登录授权，请立即撤回，不要在群内发送。')
    const link = parsePayLink(e.msg)
    if (!link) return e.reply('无法识别官方客服自助查询链接，请检查游戏和区服。')
    return this.query(e, link.game, true, link)
  }

  async query (e, game, update, link) {
    if (e.at) return e.reply('充值记录仅限查询本人当前角色')
    let lock
    try {
      const role = currentRole(await boundUser(e), game)
      const { uid, owner, overseas, region, api } = role
      if (link && link.overseas !== overseas) throw new PayError('客服链接与当前角色区服不符')
      // 新记录按用户、游戏、区服和 UID 隔离。旧原神 YAML 保留原样，只读兼容。
      const preference = overseas ? readPreference(this.dirPath, role, load) : undefined
      const userKey = encodeURIComponent(owner)
      const file = path.join(this.dirPath, game, overseas ? 'os' : 'cn', userKey, `${uid}.yaml`)
      if (pending.has(file)) return e.reply('该角色的充值记录正在更新，请稍候')
      lock = file
      pending.add(lock)
      let data = load(file)
      if (fs.existsSync(file) && (String(data.uid) !== uid || data.game !== game || data.region !== region ||
        data.overseas !== overseas || !Array.isArray(data.rows))) throw new PayError('存档角色、区服或格式不符，未覆盖原存档')
      if (!data.uid && !update && game === 'gs' && !overseas) {
        const legacy = load(path.join(this.dirPath, `${owner}.yaml`))[uid]
        if (String(legacy?.uid) === uid && Array.isArray(legacy.monthData)) data = legacy
      }
      if (!data.uid || update) {
        await e.reply(`正在查询${games[game].name}充值记录，请稍候…`)
        const key = link?.authKey || await getPayKey(role)
        const client = new PayData(key, { game, uid, region, overseas, agent: await api.getAgent(), transport: fetch })
        const rows = await client.filtrateData()
        if (!rows.length) throw new PayError('官方本次未返回充值记录，原存档未变动')
        data = mergeRecords({ game, uid, region, overseas }, data.rows || [], rows)
        save(file, data)
      }
      const img = await renderImgData(data, preference)
      await e.reply(await this.renderImg('genshin', 'html/payLog/payLog', img, { retType: 'base64' }))
    } catch (error) {
      await e.reply(error instanceof PayError ? error.message : '充值记录查询、存档或渲染失败，请稍后重试')
    } finally {
      if (lock) pending.delete(lock)
    }
    return true
  }

  payLogHelp (e) {
    return e.reply('群聊和私聊均可查询本人当前已登录角色（国服、国际服），群聊结果全群可见。\n原神：#充值记录\n星穹铁道：*充值记录\n绝区零：%充值记录\n首次查询自动获取，之后查看存档。用相同前缀发送「更新充值记录」重新查询。\n也可私聊发送本人官方客服自助查询链接，不能使用抽卡链接。国服按人民币标价估算；国际服按三款游戏共用的地区参考价估算，默认日元，设置一次对本人全部国际服角色生效。不是实际账单，无法确认价格的商品单列。\n设置示例：#充值货币 美元\n查看支持币种：#充值货币列表\n无需登录：#充值汇率 查看 648 元档比价，#充值汇率 日元 查看各档价格与差价。')
  }
}
