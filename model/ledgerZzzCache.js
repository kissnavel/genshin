import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export const DATA_DIR = './data/ZZZ_NoteData'

export function isLedgerMonth(entry, uid, expected) {
  return typeof entry?.data_month === 'string' && /^\d{4}(0[1-9]|1[0-2])$/.test(entry.data_month) &&
    (!expected || entry.data_month === expected) && (entry.uid == null || String(entry.uid) === String(uid)) &&
    Array.isArray(entry.month_data?.list) && Array.isArray(entry.month_data?.income_components)
}

function paths(uid) {
  if (!/^\d{8,10}$/.test(String(uid))) throw new Error('Invalid ledger UID')
  const local = path.join(DATA_DIR, `${uid}.json`)
  const root = path.join('data', 'ZZZ-Plugin')
  const plugin = path.join('plugins', 'ZZZ-Plugin')
  const modern = path.join(root, 'monthly')
  const legacy = path.join(plugin, 'data', 'monthly')
  // A migrated tree is authoritative even when this UID has no file yet.
  const monthly = fs.existsSync(path.join(root, '.zzz-data-migrated')) || fs.existsSync(modern)
    ? modern : fs.existsSync(legacy) ? legacy : fs.existsSync(plugin) ? modern : null
  return { local, shared: monthly && path.join(monthly, `${uid}.json`) }
}

function read(file, array) {
  if (!file) return { value: array ? [] : {}, writable: false }
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value) !== array) throw new Error('invalid shape')
    return { value, writable: true }
  } catch (err) {
    if (err.code !== 'ENOENT') logger.warn('[菲林月报] 缓存无法解析，保留原文件')
    return { value: array ? [] : {}, writable: err.code === 'ENOENT' }
  }
}

function snapshot(uid, fresh = []) {
  const files = paths(uid)
  const local = read(files.local, false)
  const shared = read(files.shared, true)
  const months = new Map()
  for (const [year, values] of Object.entries(local.value)) {
    for (const [month, row] of Object.entries(values || {})) {
      const ym = `${year}${month.padStart(2, '0')}`
      if (isLedgerMonth(row, uid, ym)) months.set(ym, row)
      else local.writable = false
    }
  }
  for (const row of shared.value) {
    if (!isLedgerMonth(row, uid)) {
      shared.writable = false
      continue
    }
    const localRow = months.get(row.data_month)
    months.set(row.data_month, localRow?.isUpdate ? { ...row, isUpdate: true } : row)
  }
  for (const row of fresh) if (isLedgerMonth(row, uid)) months.set(row.data_month, row)
  const rows = [...months.values()].sort((a, b) => a.data_month.localeCompare(b.data_month))
  const note = {}
  for (const row of rows) {
    const year = row.data_month.slice(0, 4)
    const month = Number(row.data_month.slice(4))
    ;(note[year] ??= {})[month] = row
  }
  return { files, local, shared, rows, note }
}

export function readLedgerCache(uid) {
  return snapshot(uid).note
}

function save(file, original, value, indent) {
  if (!original.writable || JSON.stringify(original.value) === JSON.stringify(value)) return
  const tmp = `${file}.${randomUUID()}.tmp`
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(tmp, JSON.stringify(value, null, indent), { flag: 'wx' })
    fs.renameSync(tmp, file)
  } catch {
    logger.warn(`[菲林月报] ${indent === 2 ? 'ZZZ-Plugin' : 'genshin'} 缓存写入失败`)
  } finally {
    try { fs.rmSync(tmp, { force: true }) } catch {}
  }
}

export function saveLedgerCache(uid, fresh) {
  // Re-read both sides after the HTTP awaits so concurrent updates are not lost.
  const { files, local, shared, rows, note } = snapshot(uid, fresh)
  if (rows.length) {
    save(files.local, local, note, '\t')
    save(files.shared, shared, rows.map(({ isUpdate, ...row }) => row), 2)
  }
  return note
}
