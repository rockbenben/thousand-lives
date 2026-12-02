import { describe, it, expect } from 'vitest'
import { computeAchievements } from './achievements'
import type { RunStats } from '../storage'

const noStats: RunStats = {
  runs: 0, ratings: [], anyLocal: false, anyAi: false, deaths: 0,
  sRanks: 0, maxTurns: 0, maxGoal: 0, customCleared: false, aliveClear: false,
  sRankScenarios: [],
}
const done = (id: string, achs: ReturnType<typeof computeAchievements>) =>
  achs.find((a) => a.id === id)!.done

describe('computeAchievements', () => {
  it('全空时只有 first 未达成、其余皆未解锁', () => {
    const a = computeAchievements({ scenarios: [{ id: 'x', seen: 0, total: 20 }], stats: noStats })
    expect(a.every((x) => !x.done)).toBe(true)
  })

  it('first 在解锁任一结局后达成', () => {
    const a = computeAchievements({ scenarios: [{ id: 'x', seen: 1, total: 20 }], stats: noStats })
    expect(done('first', a)).toBe(true)
  })

  it('第一局通关自创剧本也能解锁「初入千世」', () => {
    const a = computeAchievements({
      scenarios: [{ id: 'a', seen: 0, total: 2 }],
      stats: { ...noStats, runs: 1, customCleared: true },
    })
    expect(done('first', a)).toBe(true)
    expect(done('all-scenarios', a)).toBe(false)
  })

  it('跨三个剧本的 S 级可含自创剧本，全剧本 S 级须逐个匹配图鉴', () => {
    const scenarios = ['a', 'b', 'c'].map((id) => ({ id, seen: 1, total: 2 }))
    const ranks = (sRankScenarios: string[]) =>
      computeAchievements({ scenarios, stats: { ...noStats, sRankScenarios } })
    const partial = ranks(['a', 'a', 'b', 'custom'])
    expect(done('master-3', partial)).toBe(true)
    expect(done('master-3', ranks(['a', 'a', 'b']))).toBe(false)
    expect(partial.find((a) => a.id === 'master-all')).toMatchObject({
      done: false, progress: { cur: 2, total: 3 },
    })
    expect(done('master-all', ranks(['c', 'custom', 'b', 'a']))).toBe(true)
  })

  it('阅尽千道：每个剧本都通关', () => {
    const all = computeAchievements({
      scenarios: [
        { id: 'a', seen: 1, total: 20 },
        { id: 'b', seen: 2, total: 20 },
      ],
      stats: noStats,
    })
    expect(done('all-scenarios', all)).toBe(true)
    const partial = computeAchievements({
      scenarios: [
        { id: 'a', seen: 1, total: 20 },
        { id: 'b', seen: 0, total: 20 },
      ],
      stats: noStats,
    })
    expect(done('all-scenarios', partial)).toBe(false)
  })

  it('百味/千面按累计结局数', () => {
    const a = computeAchievements({
      scenarios: [
        { id: 'a', seen: 12, total: 20 },
        { id: 'b', seen: 9, total: 20 },
      ],
      stats: noStats,
    })
    expect(done('seen-20', a)).toBe(true)
    expect(done('seen-50', a)).toBe(false)
    expect(a.find((x) => x.id === 'seen-50')!.progress).toEqual({ cur: 21, total: 50 })
  })

  it('功德圆满：集齐某剧本全部结局', () => {
    const a = computeAchievements({ scenarios: [{ id: 'a', seen: 20, total: 20 }], stats: noStats })
    expect(done('complete-one', a)).toBe(true)
  })

  it('achConfig 驱动每剧本专属成就（通关/传说/集齐），引擎不内置任何剧本 id', () => {
    const a = computeAchievements({
      scenarios: [{ id: 'a', seen: 20, total: 20 }],
      stats: noStats,
      seenTones: { a: ['巅峰'] },
      achConfig: {
        a: {
          legend: { tone: '巅峰', name: '传奇', desc: 'd', icon: '🏆' },
          clear: { name: '通关甲', desc: 'd', icon: '✓' },
          complete: { name: '集齐甲', icon: '★' },
        },
      },
    })
    expect(done('clear-a', a)).toBe(true)
    expect(done('legend-a', a)).toBe(true) // seenTones 含巅峰 tone
    expect(done('complete-a', a)).toBe(true)
    expect(a.find((x) => x.id === 'legend-a')!.name).toBe('传奇')
  })

  it('无 achConfig 时不生成任何剧本专属成就（对未知剧本零耦合）', () => {
    const a = computeAchievements({ scenarios: [{ id: 'a', seen: 20, total: 20 }], stats: noStats })
    expect(a.some((x) => /^(clear|legend)-/.test(x.id) || x.id === 'complete-a')).toBe(false)
    expect(done('complete-one', a)).toBe(true) // 通用阶梯成就不受影响
  })

  it('S 级与本地通关来自 stats', () => {
    const a = computeAchievements({
      scenarios: [{ id: 'a', seen: 1, total: 20 }],
      stats: { ...noStats, runs: 3, ratings: ['B', 'S'], anyLocal: true, deaths: 2 },
    })
    expect(done('s-rank', a)).toBe(true)
    expect(done('local-clear', a)).toBe(true)
    expect(done('ai-clear', a)).toBe(false)
    expect(done('death-1', a)).toBe(true)
  })
})
