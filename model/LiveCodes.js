import fetch from 'node-fetch'

/** 官方前瞻直播（miyolive）账号，用于定位节目 actId */
const GAME_INFO = {
  gs: { uid: '75276539', gid: '2' },
  sr: { uid: '80823548', gid: '6' },
  zzz: { uid: '152039148', gid: '8' }
}

// actId 短时缓存，避免每轮都翻官方帖子；有效期远小于一次前瞻码的有效期
const ACT_CACHE_TTL = 60 * 60
const TIMEOUT = 10_000

async function getJson (url, headers = {}) {
  let res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return await res.json()
}

/** 从官方前瞻节目帖子里找 actId，找不到再用首页导航兜底 */
async function findActId (info) {
  for (let offset = 0; offset <= 40; offset += 20) {
    let ret
    try {
      ret = await getJson(`https://bbs-api.mihoyo.com/painter/api/user_instant/list?offset=${offset}&size=20&uid=${info.uid}`)
    } catch (error) {
      break
    }
    if (ret?.retcode !== 0 || !Array.isArray(ret?.data?.list)) break
    for (const item of ret.data.list) {
      let content = String(item?.post?.post?.structured_content || '')
      let match = content.match(/live\/index\.html\?act_id=([A-Za-z0-9]+)/)
      if (match) return match[1]
    }
    if (ret.data.is_last) break
  }

  try {
    let nav = await getJson(`https://bbs-api.miyoushe.com/apihub/api/home/new?gids=${info.gid}&parts=1%2C3%2C4`)
    let item = (nav?.data?.navigator || []).find(data =>
      /前瞻|特别节目/.test(data?.name || '') && String(data?.app_path || '').includes('act_id='))
    let match = String(item?.app_path || '').match(/act_id=([A-Za-z0-9]+)/)
    if (match) return match[1]
  } catch (error) {
    // 导航接口失败时忽略，交给上层记录一次失败日志
  }

  return ''
}

/** 读取指定 actId 的直播兑换码 */
async function readLiveCodes (actId) {
  let headers = { 'x-rpc-act_id': actId }
  let index = await getJson('https://api-takumi.mihoyo.com/event/miyolive/index', headers)
  let live = index?.data?.live
  if (!live) throw new Error(index?.message || '前瞻节目数据为空')

  let title = String(live.title || '').trim()
  // remain > 0 表示直播还没结束，兑换码尚未放出
  if (Number(live.remain) > 0) return { codes: [], title }
  if (!live.code_ver) throw new Error('前瞻节目缺少 code_ver')

  let now = Math.floor(Date.now() / 1000)
  let result = await getJson(
    `https://api-takumi-static.mihoyo.com/event/miyolive/refreshCode?version=${encodeURIComponent(live.code_ver)}&time=${now}`,
    headers
  )
  if (result?.retcode !== 0) throw new Error(result?.message || '直播兑换码接口返回异常')

  let list = result?.data?.code_list
  if (!Array.isArray(list)) return { codes: [], title }
  let codes = [...new Set(list.map(item => String(item?.code || '').trim()).filter(Boolean))]
  return { codes, title }
}

/**
 * 获取官方前瞻直播兑换码。
 * 返回 { codes, title }；失败时抛错，由调用方决定是否忽略。
 */
export async function getLiveCodes (game) {
  let info = GAME_INFO[game]
  if (!info) return { codes: [], title: '' }

  let cacheKey = `genshin:autoExchange:live_act:${game}`
  let actId = ''
  try {
    actId = await redis.get(cacheKey) || ''
  } catch (error) {
    // 缓存不可用时继续走实时发现
  }

  if (actId) {
    try {
      return await readLiveCodes(actId)
    } catch (error) {
      // 缓存的 actId 可能已过期，清掉后重新发现
      try {
        await redis.del(cacheKey)
      } catch (e) { /* ignore */ }
    }
  }

  actId = await findActId(info)
  if (!actId) throw new Error('未找到前瞻节目 actId')

  try {
    await redis.set(cacheKey, actId, { EX: ACT_CACHE_TTL })
  } catch (error) {
    // 缓存写入失败不影响本次结果
  }

  return await readLiveCodes(actId)
}
