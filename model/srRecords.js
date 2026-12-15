import srChallenge from './challenge.js'
import MysApi from './mys/mysApi.js'
import MysInfo from './mys/mysInfo.js'
import { enrichChallengeExCons } from './srExCons.js'

// 总览只接收 UID；单场战绩还可以在 UID 前指定序号。
const overview = /(?:\s*\d{3,})?\s*$/
const archive = /(?:\s*\d{1,2}\s+\d{3,}|\s*\d+)?\s*$/
const modes = [
  { name: '模拟宇宙', cmd: /(本期|上期)?(模拟)?宇宙/, api: 'srRogue', tpl: 'rogue' },
  { name: '寰宇蝗灾', cmd: /(寰宇)?蝗灾/, api: 'srRogueLocust', tpl: 'rogue_locust' },
  { name: '差分宇宙', cmd: /差分(宇宙)?/, api: 'srRogueTourn', tpl: 'rogueTourn' },
  { name: '常规演算', cmd: /常规(差分(宇宙)?|演算)(战绩|回顾|战报|记录)?/, api: 'srRogueTourn', tpl: 'rogueTournNormal', archive: true },
  { name: '周期演算', cmd: /(本期|上期|本周|上周|周期)(差分(宇宙)?|演算)(战绩|回顾|战报|记录)?/, api: 'srRogueTourn', tpl: 'rogueTournWeek', archive: true },
  { name: '货币战争', cmd: /货币(战争)?|币战/, api: 'srGridFight', tpl: 'gridFight' },
  { name: '货币战争战绩', cmd: /(货币(战争)?|币战)(战绩|回顾|战报|记录)/, api: 'srGridFight', tpl: 'gridFightArchive', archive: true }
].map(mode => ({
  ...mode,
  reg: new RegExp(`^#*星铁?(?:${mode.cmd.source})${mode.archive ? archive.source : overview.source}`)
}))

function formatTime (time) {
  if (!time) return ''
  const pad = n => String(n ?? 0).padStart(2, '0')
  return `${time.year}.${pad(time.month)}.${pad(time.day)} ${pad(time.hour)}:${pad(time.minute)}:${pad(time.second)}`
}

function damageRanking (lineup) {
  if (!lineup?.damage_list?.length) return []
  // 不同类型可能使用相同的数字 ID，按伤害来源分别匹配图标。
  const roles = [...(lineup.front_roles || []), ...(lineup.back_roles || [])]
  const sources = {
    DamageTypeTrait: [lineup.trait_list, 'trait_id'],
    DamageTypeAugment: [lineup.augment_list, 'augment_id'],
    DamageTypePortal: [lineup.portal_list, 'portal_id'],
    DamageTypeSpotLight: [lineup.spot_light_list, 'spot_light_id']
  }
  return lineup.damage_list.map(({ id, damage, damage_type: type }) => ({
    id, type, damage: Math.max(0, Number(damage) || 0)
  })).sort((a, b) => b.damage - a.damage).slice(0, 5).map((item, i, top) => {
    const { id, type, damage } = item
    const [list, key] = sources[type] || [roles, 'role_id']
    const entity = list?.find(r => String(r[key]) === String(id) || (list === roles && String(r.avatar_id) === String(id)))
    const percent = top[0].damage ? (damage / top[0].damage * 100).toFixed(2) : 0
    const damageStr = damage >= 1e8 ? (damage / 1e8).toFixed(1) + '亿'
      : damage >= 1e4 ? (damage / 1e4).toFixed(1) + '万' : damage.toFixed(0)
    return { ...item, entity: entity || {}, percent, damageStr }
  })
}

function overviewData (data, mode, last) {
  if (mode.api === 'srRogue') {
    const periodName = last ? '上期' : '本期'
    const period = last ? data.last_record : data.current_record
    if (!data.basic_info || !period?.basic) return `暂无${periodName}模拟宇宙数据`
    return { role: data.role, basic_info: data.basic_info, periodName, last_record: period }
  }
  if (mode.api === 'srRogueLocust' && !data.basic?.cnt) return '暂无寰宇蝗灾数据'
  if (mode.api === 'srGridFight' && !data.grid_fight_brief) return '暂无货币战争数据'
  if (mode.api === 'srRogueTourn') {
    if (!data.basic) return '暂无差分宇宙数据'
    const brief = data.basic?.weekly_record_brief
    const title = ['', 'I', 'II', 'III', 'IV', 'V'][brief?.common_info_v2?.id]
    if (title) brief.title = title
    const latest = data.normal_detail?.records?.[0]
    if (latest) latest.format_finish_time = formatTime(latest.finish_time)
  }
  return data
}

function archiveData (data, mode, last, index) {
  const grid = mode.api === 'srGridFight'
  const weekly = mode.tpl === 'rogueTournWeek'
  const periodName = last ? '上期' : '本期'
  const detail = weekly ? (last ? data.last_week_detail : data.cur_week_detail) : data.normal_detail
  const records = (grid ? data.grid_fight_archive_list : detail?.records) || []
  const record = records[index - 1]
  if (!record) return `未找到${weekly ? periodName : ''}${mode.name}第${index}条记录，共${records.length}条记录`
  const archiveInfo = { index_of_archive: `${index} / ${records.length}`, archiveCount: records.length }
  if (grid) {
    return {
      grid_fight_brief: data.grid_fight_brief,
      record,
      ...archiveInfo,
      damageData: damageRanking(record.lineup)
    }
  }
  return {
    role: data.role,
    basic: data.basic,
    record: { ...record, format_finish_time: formatTime(record.finish_time) },
    ...archiveInfo,
    buffs_count: (record.buffs || []).reduce((n, group) => n + (group.items?.length || 0), 0),
    periodName,
    weekly_name: detail.weekly_name,
    weekly_buff_desc: (detail.weekly_buff_desc || []).map(text => text.replace(/^●\s*/, ''))
  }
}

// 保留指定 UID 和 @ 查询的目标；普通群聊按钮仍查询点击者自己的账号。
function recordButtons (mode, last, index, count, target) {
  const suffix = target ? ` ${target}` : ''
  const button = (text, cmd = text) => ({ text, callback: cmd + suffix })
  const grid = mode.api === 'srGridFight'
  const rows = []
  if (grid) {
    rows.push([button('*货币战争'), button('*货币战绩')])
  } else {
    const universe = [button('本期宇宙', '*模拟宇宙'), button('上期宇宙', '*上期模拟宇宙'), button('*蝗灾')]
    const tourn = ['*差分宇宙', '*常规演算', '*本期演算', '*上期演算'].map(cmd => button(cmd))
    rows.push(universe, tourn)
    if (mode.api === 'srRogueTourn') rows.reverse()
  }

  if (mode.archive && count > 1) {
    const cmd = grid ? '*货币战绩' : mode.tpl === 'rogueTournNormal' ? '*常规演算' : last ? '*上期演算' : '*本期演算'
    const pages = []
    if (index > 1) pages.push(button('上一场', cmd + (index - 1)))
    // 序号最多两位，三位及以上会被指令解析为 UID。
    if (index < count && index < 99) pages.push(button('下一场', cmd + (index + 1)))
    rows.unshift(pages)
  }
  return rows
}

export default class SrRecords extends srChallenge {
  static rules = modes.map(mode => ({ reg: mode.reg.source, fnc: 'srRecords' }))

  static async get (e) {
    const mode = modes.find(item => item.reg.test(e.msg))
    if (!mode) return false
    if (e.msg.includes('周期')) {
      await e.reply('请指定周期演算的期数，例如发送【*本期演算】或【*上期演算2】。')
      return false
    }
    const nums = e.msg.match(/\d+/g) || []
    const index = nums[0]?.length <= 2 ? Number(nums.shift()) || 1 : 1
    const last = /上期|上周/.test(e.msg)
    e.game = 'sr'
    const model = new SrRecords(e)
    // 排除战绩序号后，复用深渊的指定 UID、@ 和本人查询逻辑。
    const uid = await model.userUid(e, nums[0] || null)
    if (!uid) return false
    const ck = await model.userCk(e, uid)
    if (!ck) return false

    await e.reply(`正在获取${mode.name}数据，请稍后……`)
    const api = new MysApi(uid, ck, {}, '', '', e.game)
    const fp = await api.getData('getFp')
    if (fp?.retcode !== 0) {
      await e.reply('暂时无法获取设备信息，请稍后重试。')
      return false
    }
    const params = { headers: { 'x-rpc-device_fp': fp.data?.device_fp } }
    if (mode.api === 'srRogue') params.schedule_type = last ? '2' : '1'
    const res = await api.getData(mode.api, { ...params })
    const info = new MysInfo(e)
    info.uid = uid
    const result = await info.checkCode(res, mode.api, api, params, true)
    if (result?.retcode !== 0 || !result.data) {
      await e.reply(`${mode.name}查询失败：${result?.message || '请稍后重试'}`)
      return false
    }

    const view = mode.archive ? archiveData(result.data, mode, last, index) : overviewData(result.data, mode, last)
    if (typeof view === 'string') {
      await e.reply(view)
      return false
    }
    const screen = model.screenData
    const folder = mode.api === 'srGridFight' ? 'gridFight' : 'rogue'
    const data = {
      ...view,
      ...screen,
      recordButtons: recordButtons(mode, last, index, view.archiveCount, nums[0] || e.at ? uid : null),
      uid,
      saveId: uid,
      quality: 80,
      tplFile: `${screen.pluResPath}html/${folder}/${mode.tpl}.html`,
      srtempFile: `${screen.srtempFile}${mode.tpl}`
    }
    return folder === 'rogue' ? enrichChallengeExCons(data) : data
  }
}
