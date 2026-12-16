// https://uigf.org/zh/standards/uigf.html
export const games = {
  gs: { key: 'hk4e', name: '原神', pools: { 100: '新手', 200: '常驻', 301: '角色', 302: '武器', 500: '集录' } },
  sr: { key: 'hkrpg', name: '星铁', pools: { 1: '常驻', 2: '新手', 11: '角色', 12: '光锥', 21: '角色联动', 22: '光锥联动' } }
}

const languages = 'de-de en-us es-es fr-fr id-id it-it ja-jp ko-kr pt-pt ru-ru th-th tr-tr vi-vn zh-cn zh-tw'.split(' ')
const timePattern = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/
const poolType = type => String(type) === '400' ? '301' : String(type)
const serverZone = uid => ({ 6: -5, 7: 1 })[String(uid)[0]] ?? 8

function compareId(a, b) {
  const x = String(a.id), y = String(b.id)
  return x.length - y.length || (x === y ? 0 : x < y ? -1 : 1)
}

// 本地旧记录按时间倒序保存。为缺 ID 的同秒多抽依次补号，保证导出再导入时仍能匹配。
function localRows(rows) {
  const ids = new Set(rows.map(row => String(row.id)))
  return [...rows].reverse().map(row => {
    if (row.id != null && row.id !== '') return row
    const ms = Date.parse(String(row.time).replace(' ', 'T') + 'Z')
    if (!Number.isFinite(ms)) throw new Error('本地记录时间无效，无法补全 ID')
    // 留出卡池号，避免不同卡池同秒补号在分池回读时发生变化。
    let id = BigInt(ms) * 1000000n + BigInt(poolType(row.gacha_type)) * 1000n
    while (ids.has(String(id))) id++
    ids.add(String(id))
    return { ...row, id: String(id) }
  })
}

export function mergePool(local, incoming) {
  const type = poolType(incoming[0]?.gacha_type)
  const rows = local.map(row => row.gacha_type ? row : { ...row, gacha_type: type })
  const merged = new Map(localRows(rows).map(row => [String(row.id), row]))
  const before = merged.size
  for (const row of incoming) merged.set(row.id, { ...merged.get(row.id), ...row })
  return { list: [...merged.values()].sort((a, b) => compareId(b, a)), added: merged.size - before }
}

function gameOf(type) {
  return Object.keys(games).find(game => Object.hasOwn(games[game].pools, poolType(type)))
}

function recordFields(row, game) {
  const { id, gacha_type, time } = row || {}
  if (gameOf(gacha_type) !== game) throw new Error(`${games[game].name}记录的 gacha_type 缺失或与游戏不符`)
  if (!/^\d{1,19}$/.test(id) || (typeof id !== 'string' && !Number.isSafeInteger(id))) {
    throw new Error('记录 id 无效，请用 1 至 19 位数字字符串保存')
  }
  if (typeof time !== 'string' || !timePattern.test(time)) throw new Error('记录 time 格式错误')
  const item = { id: String(id), gacha_type: String(gacha_type), time }
  if (game === 'gs') item.uigf_gacha_type = poolType(gacha_type)
  else if (row.gacha_id != null) item.gacha_id = String(row.gacha_id)
  for (const key of ['item_id', 'count', 'name', 'item_type', 'rank_type']) {
    if (row[key] != null && row[key] !== '') item[key] = String(row[key])
  }
  if (['undefined', 'null', '0'].includes(item.item_id)) delete item.item_id
  return item
}

/** 以实际非空的分区为准；旧版只有顶层 list，需交叉检查版本标记和卡池。 */
export function parseImport(json, requested) {
  if (!json || typeof json !== 'object') throw new Error('不是抽卡记录文件')
  const { info = {} } = json
  const groups = {}
  for (const [game, { key }] of Object.entries(games)) {
    const accounts = json[key] ?? []
    if (!Array.isArray(accounts) || accounts.some(a => !Array.isArray(a?.list))) throw new Error(`${key} 账号列表格式错误`)
    const nonempty = accounts.filter(a => a.list.length)
    if (nonempty.length) groups[game] = nonempty
  }
  if (Array.isArray(json.list) && json.list.length) {
    if (Object.keys(groups).length) throw new Error('文件同时包含旧版和新版记录，请分开导入')
    const game = gameOf(json.list[0]?.gacha_type)
    if (!game || (info?.srgf_version && game !== 'sr') || (info?.uigf_version && game !== 'gs')) {
      throw new Error('记录版本与卡池不符或无法识别游戏')
    }
    groups[game] = [{ ...info, timezone: info?.region_time_zone, list: json.list }]
  }
  const keys = Object.keys(groups)
  if (!keys.length) throw new Error('没有可导入的原神或星铁记录')
  if (!requested && keys.length > 1) throw new Error('文件含两款游戏，请用【#原神导入记录】或【#星铁导入记录】选择')
  const game = requested || keys[0]
  if (!groups[game]) throw new Error(`文件中没有${games[game].name}记录，请检查导入指令`)

  const seen = new Set()
  const accounts = groups[game].map(account => {
    const uid = String(account.uid ?? '')
    if (!/^\d+$/.test(uid) || !['number', 'string'].includes(typeof account.uid)) throw new Error('账号 UID 无效')
    if (seen.has(uid)) throw new Error(`文件中 UID ${uid} 重复，请先合并记录`)
    seen.add(uid)
    const timezone = Number.isInteger(account.timezone) ? account.timezone : serverZone(uid)
    const pools = {}
    for (const row of account.list) {
      const item = recordFields(row, game)
      if (row.uid && String(row.uid) !== uid) throw new Error('记录 UID 与账号不符')
      if (!item.item_id && !(item.name && item.item_type)) throw new Error('记录缺少 item_id 或物品信息')
      Object.assign(item, { uid, lang: account.lang || row.lang || 'zh-cn', region_time_zone: timezone })
      const type = poolType(item.gacha_type)
      ;(pools[type] ??= []).push(item)
    }
    return { uid, pools }
  })
  return { game, accounts }
}

/** 仅输出标准字段，避免把本地分析字段、账号信息等写入单条记录。 */
export function makeExport(game, uid, rows, info, legacy = false) {
  if (!rows.length) throw new Error('暂无可导出的抽卡记录')
  uid = String(uid)
  const zone = rows.find(r => Number.isInteger(r.region_time_zone))?.region_time_zone ?? serverZone(uid)
  const lang = languages.includes(rows[0].lang) ? rows[0].lang : 'zh-cn'
  const list = localRows(rows).map(row => {
    const item = recordFields(row, game)
    if (!legacy && !item.item_id) throw new Error(`无法确定物品 ${item.name || item.id} 的 item_id，请更新物品数据`)
    if (!legacy && game === 'sr' && !item.gacha_id) throw new Error(`记录 ${item.id} 缺少星铁卡池 gacha_id，请补全后再导出`)
    const offset = Number.isInteger(row.region_time_zone) ? row.region_time_zone : serverZone(uid)
    if (offset !== zone) {
      const ms = Date.parse(item.time.replace(' ', 'T') + 'Z') + (zone - offset) * 3600000
      item.time = new Date(ms).toISOString().slice(0, 19).replace('T', ' ')
    }
    return item
  }).sort(compareId)
  if (legacy) {
    const version = game === 'gs' ? { uigf_version: 'v2.3' } : { srgf_version: 'v1.0' }
    return { info: { ...info, uid, lang, region_time_zone: zone, ...version }, list }
  }
  return { info: { ...info, version: 'v4.2' }, [games[game].key]: [{ uid, timezone: zone, lang, list }] }
}
