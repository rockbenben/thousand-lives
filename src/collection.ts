import { computeAchievements } from './engine/achievements'
import { reachableEndingTones } from './engine/state'
import { builtinScenarios } from './scenarios'
import { achievementConfig } from './scenarios/achievementConfig'
import type { Scenario } from './scenarios/schema'
import { loadStats, readEndingLog, seenEndings } from './storage'

// 可收集的基调只依赖剧本定义。同 id 重新导入会得到新对象，须重新判定。
const catalog = new WeakMap<Scenario, readonly string[]>()

function catalogFor(scenario: Scenario) {
  const cached = catalog.get(scenario)
  if (cached) return cached
  const tones = reachableEndingTones(scenario)
  catalog.set(scenario, tones)
  return tones
}

export function loadCollection(custom: Scenario[] = []) {
  const log = readEndingLog()
  const entryFor = (scenario: Scenario) => {
    const base = catalogFor(scenario)
    const recorded = new Set(seenEndings(scenario.id, log))
    // AI 自设身份可能走到预设开局都被遮蔽的结局，旧档也可能带有引擎兜底的收尾。
    // 把确实见过的有效基调补回图鉴，过期名称不会挤占尚未解锁的格子。
    const extra = [...recorded].filter((tone) =>
      !base.includes(tone) && (tone === '死亡' || tone === '落幕' || scenario.endings.some((e) => e.tone === tone)),
    )
    const tones = extra.length ? [...base, ...extra] : base
    const seen = tones.filter((tone) => recorded.has(tone))
    return { scenario, tones, seen }
  }

  const builtin = builtinScenarios.map(entryFor)
  const achievements = computeAchievements({
    scenarios: builtin.map(({ scenario, tones, seen }) => ({
      id: scenario.id, total: tones.length, seen: seen.length,
    })),
    seenTones: Object.fromEntries(builtin.map(({ scenario, seen }) => [scenario.id, seen])),
    stats: loadStats(),
    achConfig: achievementConfig,
  })
  return {
    entries: builtin.concat(custom.map(entryFor)),
    endingsSeen: builtin.reduce((sum, entry) => sum + entry.seen.length, 0),
    endingsTotal: builtin.reduce((sum, entry) => sum + entry.tones.length, 0),
    achievements,
  }
}
