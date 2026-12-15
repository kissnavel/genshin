import { readFileSync } from 'node:fs'

// 战绩未提供奇缘星魂时才读取面板，显式 0 不回退。
function resolveExCons (avatar, id) {
  const count = avatar.exCons ?? avatar.ex_rank ?? avatar.extra_rank ?? avatar.ex_cons
  if (count != null) return Math.max(0, Number(count) || 0)
  const ranks = avatar.exRankList ?? avatar.exRankIdList ?? avatar.ex_rank_list ?? avatar.ex_ranks
  if (ranks != null) return typeof ranks === 'object' ? Object.keys(ranks).length : 0

  const skills = avatar.behaviorList || avatar.skillTreeList || avatar.skills || avatar.skillTree
  if (!Array.isArray(skills)) return
  const point = skills.find(skill => {
    const pid = Number(skill?.id ?? skill?.pointId ?? skill?.point_id)
    return pid === id * 100 + 1 || [120401, 130801, 121301].includes(pid)
  })
  if (!point) return
  if (point.is_activated != null) return Number(Boolean(point.is_activated))
  return point.level == null || Number(point.level) > 0 ? 1 : 0
}

function loadPanelExCons (uid) {
  const map = new Map()
  if (!/^\d+$/.test(uid)) return map
  let player
  try {
    player = JSON.parse(readFileSync(`./data/PlayerData/sr/${uid}.json`, 'utf8'))
  } catch {
    return map
  }
  for (const [key, avatar] of Object.entries(player?.avatars || {})) {
    const id = Number(avatar?.id ?? key)
    const count = Number(avatar?.exCons)
    if (!id || !(count > 0)) continue
    map.set(id, count)
    // 强化形态 2xxx 的战绩可能使用原形态 1xxx 的 ID
    if (id >= 2000 && id < 3000 && !map.has(id - 1000)) map.set(id - 1000, count)
  }
  return map
}

// 汇总和往期的多组战绩共用一次面板读取，只处理出战角色，不改变普通星魂 rank。
export function enrichChallengeExCons (data) {
  let panel
  const visited = new WeakSet()
  const visit = node => {
    if (!node || typeof node !== 'object' || visited.has(node)) return
    visited.add(node)
    for (const [key, child] of Object.entries(node)) {
      if (key !== 'avatars' && key !== 'final_lineup') {
        visit(child)
        continue
      }
      if (!Array.isArray(child)) continue
      for (const avatar of child) {
        if (avatar?.rank == null) continue
        const id = Number(avatar.avatarId ?? avatar.avatar_id ?? avatar.id)
        const count = resolveExCons(avatar, id)
        if (count == null) panel ??= loadPanelExCons(data.saveId)
        avatar.exCons = count ?? panel.get(id) ?? 0
      }
    }
  }
  visit(data)
  return data
}
