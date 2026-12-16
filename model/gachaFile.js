import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const isMilky = e => (e.adapter_id || e.bot?.adapter?.id || e.adapter_name) === 'Milky'
const isGroup = e => Boolean(e.isGroup || e.group_id || e.group)
const isUrl = value => typeof value === 'string' && /^https?:\/\/\S+$/i.test(value)
const lastFile = list => Array.isArray(list) && list.findLast(item => item?.type === 'file')

function downloadUrl(value) {
  return [value, value?.url, value?.download_url, value?.file_url, value?.file,
    value?.data, value?.data?.url, value?.data?.download_url, value?.data?.file_url].find(isUrl)
}

/** 框架可能只保留 name 和 fid；从同一条消息的原始文件段补齐。 */
export function getAttachment(e) {
  const segment = lastFile(e.message) || lastFile(e.raw?.message)
  const original = lastFile(e.segments) || lastFile(e.raw?.data?.segments)
  const attachment = [e.raw?.attachments, e.raw?.raw?.attachments, e.raw_event?.attachments, e.attachments]
    .filter(Array.isArray).flat().findLast(item =>
      /\.json$/i.test(item?.filename || item?.file_name || item?.name) || /^application\/json\b/i.test(item?.content_type))
  const notice = e.event_type === 'friend_file_upload' ? e : null
  const parts = [e.file, e.file?.data, segment, segment?.data, original?.data, notice, attachment].filter(Boolean)
  if (!parts.length) return null
  const field = (...keys) => keys.flatMap(key => parts.map(part => part[key])).find(v => v != null && v !== '')
  return {
    name: field('name', 'file_name', 'filename'),
    url: parts.map(downloadUrl).find(Boolean),
    id: field('fid', 'file_id', 'id', 'file') ?? (isMilky(e) ? field('url') : undefined),
    busid: field('busid', 'bus_id'),
    hash: field('file_hash')
  }
}

export async function resolveAttachment(e, file) {
  if (!file || file.url) return file?.url
  const { id, busid, hash } = file
  if (typeof id !== 'string' && typeof id !== 'number') return
  const group = isGroup(e)
  const target = group ? e.group : e.friend
  const sources = []
  if (target?.getFileUrl) sources.push(() => target.getFileUrl(id))
  if (group && target?.fs?.download) sources.push(() => target.fs.download(id, busid))
  if (isMilky(e) && e.bot?.sendApi && (group || hash)) {
    sources.push(() => group
      ? e.bot.sendApi('get_group_file_download_url', { group_id: Number(e.group_id), file_id: id })
      : e.bot.sendApi('get_private_file_download_url', { user_id: Number(e.user_id), file_id: id, file_hash: hash }))
  }
  for (const get of sources) {
    try {
      const url = downloadUrl(await get())
      if (url) return url
    } catch { /* 部分协议端未实现此接口，继续尝试其他来源 */ }
  }
}

/** 未返回回执并不等于失败，也不应据此重发文件。 */
function sendStatus(ret) {
  if (Array.isArray(ret)) {
    const states = ret.map(sendStatus)
    if (states.includes('failed')) return 'failed'
    return states.includes('sent') ? 'sent' : 'unknown'
  }
  if (ret === false || ret instanceof Error) return 'failed'
  if (ret === true || (typeof ret === 'string' && ret.trim())) return 'sent'
  if (!ret) return 'unknown'
  const errors = Array.isArray(ret.error) ? ret.error.length : ret.error
  if (errors || ret.success === false || ['failed', 'error'].includes(ret.status)) return 'failed'
  if (ret.status === 'async' && Number(ret.retcode) === 1) return 'unknown'
  if (ret.retcode != null && Number(ret.retcode) !== 0) return 'failed'
  const id = Array.isArray(ret.message_id) ? ret.message_id.some(Boolean) : ret.message_id
  if (id || ret.file_id || ret.fid || ret.id || ret.success === true || ret.status === 'ok' ||
    ret.retcode === 0 || ret.retcode === '0') return 'sent'
  return 'unknown'
}

export async function sendExport(e, saveFile) {
  const name = path.basename(saveFile)
  const group = isGroup(e)
  const target = group ? e.group : e.friend
  let result
  const adapter = e.bot?.adapter
  if (adapter?.id === 'QQBot') {
    const native = typeof adapter.sendFileMessage === 'function'
    const guild = (e.raw?.message_type || e.message_type) === 'guild' || e.sub_type === 'direct' || e.raw?.guild_id
    if (native && guild) return 'unsupported'
    // 部分版本的 sendFiles 会吞掉上传错误和消息 ID。只用当前事件的原始收件人，不猜测 openid。
    const recipient = group ? e.raw?.group_id : e.raw?.sender?.user_id
    if (native && recipient && e.message_id) {
      return sendStatus(await adapter.sendFileMessage(e, recipient, group ? 'group' : 'user', { file: saveFile, name }))
    }
    if (!globalThis.segment?.file || !e.reply) return 'unsupported'
    // Yunzai-QQBot-Plugin 通过 fileToUrl 按文件名缓存，随机命名避免同 UID 覆盖。
    const msg = globalThis.segment.file(saveFile, native ? name : `${randomUUID()}.json`)
    const ret = await e.reply(msg)
    // Markdown 失败后适配器可能改发普通消息；混合回执不能断言文件已送达。
    if (ret?.error?.length && ret.message_id?.length) return 'unknown'
    const status = sendStatus(ret)
    return !native && status === 'sent' ? 'link' : status
  }
  if (isMilky(e) && e.bot?.sendApi) {
    // Milky 的普通 file 消息段只能引用已有文件 ID，上传需使用文件 API。
    const file = { file_name: name, file_uri: `base64://${fs.readFileSync(saveFile, 'base64')}` }
    result = group
      ? await e.bot.sendApi('upload_group_file', { group_id: Number(e.group_id), ...file })
      : await e.bot.sendApi('upload_private_file', { user_id: Number(e.user_id), ...file })
  } else if (typeof target?.sendFile === 'function') {
    // NapCat 可直接接收文件内容，不要求与云崽共享本地目录。
    const napcat = /napcat/i.test(e.bot?.version?.app_name)
    result = await target.sendFile(napcat ? fs.readFileSync(saveFile) : saveFile, name)
  } else if (group && typeof target?.fs?.upload === 'function') {
    result = await target.fs.upload(saveFile, '/', name)
  } else if (typeof globalThis.segment?.file === 'function') {
    const msg = globalThis.segment.file(saveFile, name)
    result = target?.sendMsg ? await target.sendMsg(msg) : await e.reply(msg)
  } else {
    return 'unsupported'
  }
  return sendStatus(result)
}
