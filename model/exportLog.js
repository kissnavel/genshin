import base from './base.js'
import cfg from '../../../lib/config/config.js'
import common from '../../../lib/common/common.js'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import moment from 'moment'
import GachaLog from './gachaLog.js'
import { Character, Weapon } from '#miao.models'
import { games, makeExport, mergePool, parseImport } from './uigf.js'

const tempDir = './temp/uigf'
const missingDetails = item => !item.name || !item.item_type || !item.rank_type
const missingId = item => !item.item_id || ['0', 'undefined', 'null'].includes(String(item.item_id))

/** 用本地角色和武器数据补全精简记录；新版本物品缺失时再查询官方配置。 */
async function fillDetails(game, list) {
  const pending = list.filter(missingDetails)
  if (!pending.length) return
  const weapon = game === 'sr' ? '光锥' : '武器'
  const cache = new Map()
  for (const item of pending) {
    if (!item.item_id || cache.has(item.item_id)) continue
    const isWeapon = item.item_id.length === 5
    const meta = (isWeapon ? Weapon : Character).get(item.item_id, game)
    if (meta && String(meta.id) === item.item_id && meta.name && meta.star) {
      cache.set(item.item_id, { name: meta.name, rank_type: String(meta.star), item_type: isWeapon ? weapon : '角色' })
    }
  }
  if (pending.some(item => item.item_id && !cache.has(item.item_id))) {
    const sr = game === 'sr'
    const url = sr ? 'rpgsimulator/config?game=hkrpg' : 'platsimulator/config?gids=2&game=hk4e'
    try {
      const response = await fetch(`https://api-takumi.mihoyo.com/event/${url}`, { signal: AbortSignal.timeout(15000) })
      const { data } = await response.json()
      for (const [key, type] of [[sr ? 'avatar' : 'all_avatar', '角色'], [sr ? 'equipment' : 'all_weapon', weapon]]) {
        for (const meta of data[key]) {
          const rank = sr ? meta.rarity : meta.level
          if (rank) cache.set(String(meta.id || meta.item_id), { name: meta.name || meta.item_name, rank_type: String(rank), item_type: type })
        }
      }
    } catch {
      throw new Error('物品信息不完整，获取游戏配置失败，请稍后重试')
    }
  }
  for (const item of pending) {
    const meta = cache.get(item.item_id)
    if (meta) {
      item.name ||= meta.name
      item.rank_type ||= meta.rank_type
      item.item_type ||= meta.item_type
    }
    if (missingDetails(item) && item.item_id) throw new Error(`无法补全物品 ${item.item_id}，请更新物品数据`)
  }
}

async function fillItemIds(game, list) {
  for (const item of list) {
    if (!missingId(item) || !item.name) continue
    const meta = (item.item_type === '角色' ? Character : Weapon).get(item.name, game)
    if (meta?.id && meta.name === item.name) item.item_id = String(meta.id)
  }
  if (game !== 'gs' || !list.some(missingId)) return
  const dictFile = `${tempDir}/genshin.json`
  try {
    await common.downFile('https://api.uigf.org/dict/genshin/chs.json', dictFile)
  } catch { /* 优先使用已有缓存 */ }
  if (!fs.existsSync(dictFile)) return
  const dict = JSON.parse(fs.readFileSync(dictFile, 'utf8'))
  for (const item of list) {
    if (missingId(item) && Object.hasOwn(dict, item.name)) item.item_id = String(dict[item.name])
  }
}

export default class ExportLog extends base {
  async exportJson() {
    const game = this.e.isSr || this.e.game === 'sr' ? 'sr' : 'gs'
    this.e.isSr = game === 'sr'
    const log = new GachaLog(this.e)
    const uid = await log.getUid()
    if (!uid) return false
    log.uid = uid
    const list = []
    for (const type of Object.keys(games[game].pools)) {
      log.type = type
      for (const row of log.readJson().list) {
        list.push({ ...row, gacha_type: row.gacha_type || type })
      }
    }
    const names = { 'miao-yunzai': 'Miao-Yunzai', yunzai: 'Yunzai-Bot', 'trss-yunzai': 'TRSS-Yunzai' }
    const info = {
      export_timestamp: Math.floor(Date.now() / 1000),
      export_app: names[cfg.package.name] || String(cfg.package.name),
      export_app_version: String(cfg.package.version)
    }
    const legacy = this.e.uigfver === 'v2'
    if (legacy) info.export_time = moment().format('YYYY-MM-DD HH:mm:ss')
    let data
    try {
      await fillItemIds(game, list)
      data = makeExport(game, uid, list, info, legacy)
    } catch (error) {
      await this.e.reply(`导出失败：${error.message}`)
      return false
    }
    const target = this.e.group?.sendFile ? this.e.group : this.e.friend
    if (!target?.sendFile) return this.e.reply('导出失败：暂不支持发送文件')
    const dir = fs.mkdtempSync(`${tempDir}/export-`)
    const saveFile = path.join(dir, `${uid}.json`)
    try {
      fs.writeFileSync(saveFile, JSON.stringify(data, null, '\t'))
      await target.sendFile(saveFile)
      await this.e.reply(`${games[game].name}导出成功：${uid}.json，共${list.length}条`)
    } finally {
      if (fs.existsSync(saveFile)) fs.unlinkSync(saveFile)
      fs.rmdirSync(dir)
    }
  }

  getMessageFileUrl(msg = '') {
    if (typeof msg !== 'string') return ''
    return msg.match(/https?:\/\/[^\s]+/i)?.[0]?.replace(/[)>】」』''，。！？；;]+$/g, '') || ''
  }

  getImportFileName(fileName = '', fileUrl = '') {
    if (fileName) return fileName
    if (!fileUrl) return `${this.e.user_id}.json`

    try {
      const url = new URL(fileUrl)
      for (const key of ['filename', 'fileName', 'name']) {
        const value = url.searchParams.get(key)
        if (value) return decodeURIComponent(value)
      }

      const baseName = decodeURIComponent(path.basename(url.pathname || ''))
      if (baseName) return baseName
    } catch {}

    return `${this.e.user_id}.json`
  }

  normalizeImportFileName(fileName = '') {
    const baseName = path.basename(fileName).trim()
    if (!baseName || ['.', '..'].includes(baseName)) return `${this.e.user_id}.json`

    const safeName = baseName.replace(/[\\/:*?'<>|]/g, '_')
    if (!safeName) return `${this.e.user_id}.json`
    if (path.extname(safeName)) return safeName

    return `${safeName}.json`
  }

  async getImportSource() {
    const msgUrl = this.getMessageFileUrl(this.e.msg)
    let fileUrl = ''
    let fileName = ''

    if (this.e.file) {
      fileName = this.e.file.name || ''
      fileUrl = this.e.file.url || ''

      if (!/https?:\/\//.test(fileUrl)) {
        if (this.e.group?.getFileUrl && this.e.file.fid) {
          fileUrl = await this.e.group.getFileUrl(this.e.file.fid)
        } else if (this.e.friend?.getFileUrl && this.e.file.fid) {
          fileUrl = await this.e.friend.getFileUrl(this.e.file.fid)
        }
      }
    }

    if (!/https?:\/\//.test(fileUrl) && msgUrl) {
      fileUrl = msgUrl
      fileName = this.getImportFileName(fileName, fileUrl)
    }

    if (!/https?:\/\//.test(fileUrl)) return false

    const importName = this.normalizeImportFileName(this.getImportFileName(fileName, fileUrl))

    return {
      fileUrl,
      importName,
      textPath: `${tempDir}/${randomUUID()}.json`,
    }
  }

  async logJson(requested) {
    const source = await this.getImportSource()
    if (!source) return this.e.reply('文件链接获取失败')
    const { textPath, fileUrl, importName } = source
    let parsed
    try {
      if (!await common.downFile(fileUrl, textPath)) return this.e.reply('下载 JSON 文件错误')
      const json = JSON.parse(fs.readFileSync(textPath, 'utf8').replace(/^\uFEFF/, ''))
      parsed = parseImport(json, requested)
      const rows = parsed.accounts.flatMap(a => Object.values(a.pools).flat())
      await fillDetails(parsed.game, rows)
    } catch (error) {
      const reason = error instanceof SyntaxError ? 'JSON 格式错误' : error.message
      return this.e.reply(`导入失败：${reason}`)
    } finally {
      if (fs.existsSync(textPath)) fs.unlinkSync(textPath)
    }

    const { game, accounts } = parsed
    // 不把下载链接传给 GachaLog，避免路径中的 /common/ 或 /hkrpg/ 覆盖文件判定。
    const log = new GachaLog({ user_id: this.e.user_id, game, isSr: game === 'sr' })
    const msg = [`${importName}，${games[game].name}记录导入成功`]
    for (const { uid, pools } of accounts) {
      log.uid = uid
      msg.push(`UID：${uid}`)
      for (const [type, rows] of Object.entries(pools)) {
        log.type = type
        const { list, added } = mergePool(log.readJson().list, rows)
        log.writeJson(list)
        msg.push(`${games[game].pools[type]}记录：${rows.length}条，新增${added}条`)
      }
    }
    await this.e.reply(msg.join('\n'))
  }
}
