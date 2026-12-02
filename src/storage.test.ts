import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  loadConfig, saveConfig, loadPresetConfig, loadSave, saveSave, clearSave,
  loadCustomScenarios, addCustomScenario,
  listSlots, saveToSlot, deleteSlot, exportSaveString, parseSaveFile, validateSaveGame,
  recordEnding, seenEndings, loadStats, SAVE_VERSION,
  type SaveGame,
} from './storage'
import { wasteland } from './scenarios/wasteland'
import { builtinScenarios } from './scenarios'
import { initState } from './engine/state'
import { loadCollection } from './collection'
import type { AIConfig } from './ai/types'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
})

beforeEach(() => store.clear())

const cfg: AIConfig = { provider: 'openai', apiKey: 'sk', model: 'gpt-4o-mini' }

describe('config', () => {
  it('往返一致', () => {
    saveConfig(cfg)
    expect(loadConfig()).toEqual(cfg)
  })
  it('缺字段或损坏返回 null', () => {
    expect(loadConfig()).toBeNull()
    store.set('tl.config', '{broken')
    expect(loadConfig()).toBeNull()
    store.set('tl.config', JSON.stringify({ provider: 'openai' }))
    expect(loadConfig()).toBeNull()
  })
  // 「地址即凭据」的那几家（本地推理 / 自建网关）没有 key 这个概念。曾经落盘条件
  // 硬性要求 apiKey，于是界面允许不填 key 开局、配置却一次都存不下来：saveConfig
  // 走 else 分支把它删掉，刷新后归零，而全程没有任何报错。
  it('本地服务无 key 也要能存下来 —— 它的地址才是凭据', () => {
    const ollama: AIConfig = { provider: 'openai', apiKey: '', model: 'qwen3', presetId: 'llm', baseURL: 'http://127.0.0.1:11434/v1' }
    saveConfig(ollama)
    expect(loadConfig(), '无 key 的本地配置被静默丢弃了').toEqual(ollama)
    expect(loadPresetConfig('llm')).toEqual(ollama)
  })

  it('但地址也没有就仍然不算配好 —— 那才是真的什么都没填', () => {
    saveConfig({ provider: 'openai', apiKey: '', model: 'qwen3', presetId: 'llm' })
    expect(loadConfig()).toBeNull()
  })

  it('要 key 的厂商不受影响：没 key 照旧不落盘', () => {
    saveConfig({ provider: 'openai', apiKey: '', model: 'gpt-4o', presetId: 'openai', baseURL: 'https://api.openai.com/v1' })
    expect(loadConfig()).toBeNull()
  })

  it('按服务商分别存储：切换活跃预设不串用/不丢别家 key', () => {
    const a: AIConfig = { provider: 'openai', apiKey: 'sk-a', model: 'm-a', presetId: 'deepseek' }
    const b: AIConfig = { provider: 'openai', apiKey: 'sk-b', model: 'm-b', presetId: 'mimo' }
    saveConfig(a)
    saveConfig(b) // b 成为活跃
    expect(loadConfig()).toEqual(b)
    // 各服务商各记各的 key，互不覆盖
    expect(loadPresetConfig('deepseek')).toEqual(a)
    expect(loadPresetConfig('mimo')).toEqual(b)
    expect(loadPresetConfig('anthropic')).toBeUndefined()
    // 切回 a 服务商即恢复其专属 key
    saveConfig(a)
    expect(loadConfig()).toEqual(a)
    expect(loadPresetConfig('mimo')).toEqual(b) // b 仍在
  })
  it('空 / 仅默认（无 key）的配置不落盘，切到未配置服务商不覆盖原活跃项', () => {
    const mimo: AIConfig = { provider: 'openai', apiKey: 'sk-m', model: 'mimo', presetId: 'mimo' }
    saveConfig(mimo)
    // 切到 DeepSeek「看一眼」：只有默认、没填 key —— 不应留下条目，活跃项仍是 mimo
    saveConfig({ provider: 'openai', baseURL: 'https://api.deepseek.com', apiKey: '', model: 'deepseek-v4-flash', presetId: 'deepseek' })
    expect(loadPresetConfig('deepseek')).toBeUndefined()
    expect(loadConfig()).toEqual(mimo)
  })
  it('迁移旧的扁平 AIConfig 格式', () => {
    store.set('tl.config', JSON.stringify({ provider: 'openai', apiKey: 'sk-old', model: 'gpt', presetId: 'openai' }))
    expect(loadConfig()).toEqual({ provider: 'openai', apiKey: 'sk-old', model: 'gpt', presetId: 'openai' })
    expect(loadPresetConfig('openai')?.apiKey).toBe('sk-old')
  })
})

describe('save game', () => {
  it('往返一致，clear 后为 null', () => {
    const save: SaveGame = { scenario: wasteland, state: initState(wasteland), pendingTurn: null }
    saveSave(save)
    expect(loadSave()?.scenario.id).toBe('wasteland')
    clearSave()
    expect(loadSave()).toBeNull()
  })
  it('损坏的存档返回 null', () => {
    store.set('tl.save', '{"scenario":{"id":"x"}}')
    expect(loadSave()).toBeNull()
  })
  it('内置剧本存档按当前定义刷新（旧快照获得 bands 等更新）', () => {
    // 模拟旧版存档：内置 id 但 scenario 快照里没有 bands
    const stale = { ...wasteland, attributes: wasteland.attributes.map(({ bands: _b, ...a }) => a) }
    const save: SaveGame = { scenario: stale, state: initState(wasteland), pendingTurn: null }
    saveSave(save)
    const loaded = loadSave()
    expect(loaded?.scenario.attributes[0].bands).toBeDefined()
  })
  it('内置剧本存档保留玩家选的 maxTurns（人生长度），刷新内容时不还原回基准', () => {
    // 玩家在 Setup 选「漫长」→ App 用 {...wasteland, maxTurns: 60} 开局并存档
    const longRun = { ...wasteland, maxTurns: 60 }
    const save: SaveGame = { scenario: longRun, state: initState(longRun), pendingTurn: null }
    saveSave(save)
    const loaded = loadSave()
    expect(loaded?.scenario.maxTurns).toBe(60) // 不被 refreshBuiltin 还原成 30
    expect(loaded?.scenario.attributes[0].bands).toBeDefined() // 仍从内置定义刷新了内容
  })
  it('自定义剧本存档保持快照（不被内置覆盖）', () => {
    const custom = { ...wasteland, id: 'my-custom', title: '私设' }
    const save: SaveGame = { scenario: custom, state: initState(custom), pendingTurn: null }
    saveSave(save)
    expect(loadSave()?.scenario.title).toBe('私设')
  })
  it('pendingTurn 损坏时丢弃该字段但保留存档', () => {
    const save: SaveGame = { scenario: wasteland, state: initState(wasteland), pendingTurn: null }
    saveSave(save)
    const raw = JSON.parse(store.get('tl.save')!)
    raw.pendingTurn = { narrative: 123, choices: 'bad' }
    store.set('tl.save', JSON.stringify(raw))
    const loaded = loadSave()
    expect(loaded?.scenario.id).toBe('wasteland')
    expect(loaded?.pendingTurn).toBeNull()
  })
  it('存储写入失败（如配额满）不抛出', () => {
    const save: SaveGame = { scenario: wasteland, state: initState(wasteland), pendingTurn: null }
    const throwing = vi
      .spyOn(localStorage, 'setItem')
      .mockImplementation(() => {
        throw new Error('QuotaExceededError')
      })
    expect(() => saveSave(save)).not.toThrow()
    throwing.mockRestore()
  })
})

describe('custom scenarios', () => {
  it('添加、去重（同 id 覆盖）、过滤非法项', () => {
    addCustomScenario(wasteland)
    addCustomScenario({ ...wasteland, title: '新版' })
    expect(loadCustomScenarios()).toHaveLength(1)
    expect(loadCustomScenarios()[0].title).toBe('新版')
    store.set('tl.customScenarios', JSON.stringify([{ bad: true }]))
    expect(loadCustomScenarios()).toEqual([])
  })
  it('添加新剧本不抹除未通过当前校验的旧条目', () => {
    const legacy = { id: 'legacy', bad: true }
    store.set('tl.customScenarios', JSON.stringify([legacy]))
    addCustomScenario(wasteland)
    const raw = JSON.parse(store.get('tl.customScenarios')!)
    expect(raw).toContainEqual(legacy)
    expect(loadCustomScenarios().map((s) => s.id)).toEqual(['wasteland'])
  })
})

describe('save slots', () => {
  const mk = (): SaveGame => ({ scenario: wasteland, state: initState(wasteland), pendingTurn: null })

  it('保存、列出（按时间倒序）、删除', () => {
    saveToSlot('存档A', mk(), 1000)
    saveToSlot('存档B', mk(), 2000)
    const slots = listSlots()
    expect(slots.map((s) => s.name)).toEqual(['存档B', '存档A']) // 倒序
    deleteSlot(slots[0].id)
    expect(listSlots().map((s) => s.name)).toEqual(['存档A'])
  })

  it('空名回退为未命名', () => {
    saveToSlot('   ', mk(), 1000)
    expect(listSlots()[0].name).toBe('未命名')
  })

  it('写入失败（如配额满）返回 null 而非抛出（调用方据此提示用户，不假报已存）', () => {
    const throwing = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    expect(saveToSlot('满了', mk(), 1000)).toBeNull()
    throwing.mockRestore()
  })

  it('listSlots 跳过损坏的存档位', () => {
    saveToSlot('好', mk(), 1000)
    const raw = JSON.parse(store.get('tl.slots')!)
    raw.push({ id: 'bad', name: '坏', savedAt: 3000, game: { scenario: { id: 'x' } } })
    store.set('tl.slots', JSON.stringify(raw))
    expect(listSlots().map((s) => s.name)).toEqual(['好'])
  })

  it('删除不抹除当前校验不过的旧存档位', () => {
    saveToSlot('好', mk(), 1000)
    const raw = JSON.parse(store.get('tl.slots')!)
    raw.push({ id: 'bad', game: { broken: true } })
    store.set('tl.slots', JSON.stringify(raw))
    const good = listSlots()[0]
    deleteSlot(good.id)
    // 坏条目原样保留
    expect(JSON.parse(store.get('tl.slots')!)).toContainEqual({ id: 'bad', game: { broken: true } })
  })
})

describe('export / import', () => {
  const mk = (): SaveGame => ({ v: SAVE_VERSION, scenario: wasteland, state: initState(wasteland), pendingTurn: null })

  it('导出再导入往返一致', () => {
    const text = exportSaveString(mk())
    const back = parseSaveFile(text)
    expect(back.scenario.id).toBe('wasteland')
  })

  it('兼容裸 SaveGame JSON', () => {
    const back = parseSaveFile(JSON.stringify(mk()))
    expect(back.scenario.id).toBe('wasteland')
  })

  it('导出游戏内 session（内存态无 v）后可再导入', () => {
    // App.startGame / updateSession 持有的内存 session 从不带 v（只有写 localStorage / 存档位时才补 v）。
    // Play 的「导出」按钮直接 exportSaveString(session)，导出物必须能被 parseSaveFile 接回。
    const live: SaveGame = { scenario: wasteland, state: initState(wasteland), pendingTurn: null }
    const back = parseSaveFile(exportSaveString(live))
    expect(back.scenario.id).toBe('wasteland')
  })

  it('非法 JSON 抛中文错误', () => {
    expect(() => parseSaveFile('{not json')).toThrow('不是合法的 JSON')
  })

  it('结构无效抛错', () => {
    expect(() => parseSaveFile(JSON.stringify({ kind: 'thousand-lives-save', game: { scenario: { id: 'x' } } }))).toThrow('无效')
  })

  it('state.attributes 缺失/为 null 的存档应被拒（否则导入后渲染 state.attributes[key] 崩溃）', () => {
    const game = mk()
    const nullAttrs = { ...game, state: { ...game.state, attributes: null } }
    const { attributes: _attributes, ...state } = game.state
    const missingAttrs = { ...game, state }
    const arrAttrs = { ...game, state: { ...game.state, attributes: [] } }
    expect(validateSaveGame(nullAttrs as unknown)).toBeNull()
    expect(validateSaveGame(missingAttrs as unknown)).toBeNull()
    expect(validateSaveGame(arrAttrs as unknown)).toBeNull()
    expect(() => parseSaveFile(JSON.stringify(nullAttrs))).toThrow('无效')
  })

  it('validateSaveGame 丢弃损坏 pendingTurn 但保留存档', () => {
    const g = { ...mk(), pendingTurn: { narrative: 1, choices: 'bad' }, pendingAction: '尝试逃跑' }
    const v = validateSaveGame(g)
    expect(v?.pendingTurn).toBeNull()
    expect(v?.scenario.id).toBe('wasteland')
    expect(v?.pendingAction).toBeUndefined()
  })

  it('拒绝会让游戏读取失败的历史、结局和物品数据', () => {
    const game = mk()
    for (const invalid of [
      { history: [null] },
      { ended: { tone: 123 } },
      { inventory: '水' },
      { memory: [false] },
      { attributes: {} },
      { scenarioId: 'book' },
    ]) {
      expect(validateSaveGame({ ...game, state: { ...game.state, ...invalid } })).toBeNull()
    }
  })

  it('保留 AI 存档里尚未结算的合法自定义行动', () => {
    const game = {
      ...mk(),
      pendingTurn: {
        narrative: '你来到路口。',
        choices: [{ text: '向左', effects: {} }, { text: '向右', effects: {} }],
        summary: '路口',
      },
      pendingAction: '停下观察',
    }
    expect(validateSaveGame(game)?.pendingAction).toBe(game.pendingAction)
  })

  it('本地存档往返保留待选回合的加权分支和回响', () => {
    const pendingTurn = {
      narrative: '你来到路口。',
      choices: [
        { text: '向左', effects: {}, reaction: '同伴跟了上来', outcomes: [{ weight: 1, effects: {}, endTone: '获救' }] },
        { text: '向右', effects: {} },
      ],
      summary: '路口',
    }
    const game = { ...mk(), state: initState(wasteland, undefined, undefined, 'local'), pendingTurn }
    expect(parseSaveFile(exportSaveString(game)).pendingTurn).toEqual(pendingTurn)
  })
})

describe('存档版本作废', () => {
  const xianSave = (v?: number) => ({
    v, scenario: builtinScenarios.find((s) => s.id === 'xian'),
    state: { scenarioId: 'xian', attributes: { cultivation: 10, daoHeart: 50, lifespan: 60 }, history: [] },
    pendingTurn: null,
  })
  it('无版本/旧版本的存档作废为 null', () => {
    expect(validateSaveGame(xianSave(undefined))).toBeNull()
    expect(validateSaveGame(xianSave(SAVE_VERSION - 1))).toBeNull()
  })
  it('当前版本存档正常加载', () => {
    expect(validateSaveGame(xianSave(SAVE_VERSION))?.state.inventory).toEqual([])
  })
})

describe('ending gallery', () => {
  it('首页、图鉴与成就共用可收集基调，旧名和重复记录不会提前解锁集齐', () => {
    const empty = loadCollection()
    const { scenario, tones } = empty.entries[0]
    const saved = [...tones.slice(1), tones[1], '旧版已移除的基调']
    store.set('tl.endings', JSON.stringify({ [scenario.id]: saved }))
    const reads = vi.spyOn(localStorage, 'getItem')
    try {
      const progress = loadCollection()
      expect(reads.mock.calls.filter(([key]) => key === 'tl.endings')).toHaveLength(1)
      expect(progress.endingsTotal).toBe(empty.endingsTotal)
      expect(progress.endingsSeen).toBe(tones.length - 1)
      expect(progress.entries[0].seen).toEqual(tones.slice(1))
      expect(progress.achievements.find((a) => a.id === `complete-${scenario.id}`)?.done).toBe(false)
      recordEnding(scenario.id, tones[0])
      const updated = loadCollection()
      expect(updated.achievements.find((a) => a.id === `complete-${scenario.id}`)?.done).toBe(true)
      expect(seenEndings(scenario.id)).toContain('旧版已移除的基调')
    } finally {
      reads.mockRestore()
    }
  })

  it('重新导入同 id 剧本时按新定义显示，实际经历的兜底结局仍有对应格子', () => {
    const custom = { ...wasteland, id: 'my-custom', endings: [{ condition: 'maxTurns', tone: '旧结局' }] }
    recordEnding(custom.id, '旧结局')
    recordEnding(custom.id, '落幕')
    expect(loadCollection([custom]).entries.at(-1)?.seen).toEqual(['旧结局', '落幕'])
    const revised = { ...custom, endings: [{ condition: 'maxTurns', tone: '新结局' }] }
    const next = loadCollection([revised])
    expect(next.entries.at(-1)?.tones).toContain('新结局')
    expect(next.entries.at(-1)?.seen).toEqual(['落幕'])
    expect(next.endingsSeen).toBe(0)
  })

  it('见过预设开局清单之外的具名结局后，图鉴补入对应格子', () => {
    const empty = loadCollection()
    const spy = empty.entries.find((e) => e.scenario.id === 'spy')!
    const tone = '隐蔽战线·无名英雄'
    expect(spy.tones).not.toContain(tone)
    recordEnding('spy', tone)
    const collected = loadCollection()
    expect(collected.entries.find((e) => e.scenario.id === 'spy')).toMatchObject({ seen: [tone] })
    expect(collected.endingsSeen).toBe(1)
    expect(collected.endingsTotal).toBe(empty.endingsTotal + 1)
  })

  it('重开已完成的存档只恢复图鉴，刚完成的对局才增加统计', () => {
    recordEnding('wasteland', '获救', { rating: 'S', local: true })
    recordEnding('wasteland', '获救')
    recordEnding('book', '善终')
    expect(loadStats()).toMatchObject({ runs: 1, sRanks: 1, anyLocal: true, anyAi: false })
    expect(seenEndings('book')).toEqual(['善终'])
  })
  it('记录并去重见过的结局，按剧本隔离', () => {
    recordEnding('wasteland', '获救')
    recordEnding('wasteland', '获救') // 去重
    recordEnding('wasteland', '死亡')
    recordEnding('book', '善终')
    expect(seenEndings('wasteland').sort()).toEqual(['获救', '死亡'].sort())
    expect(seenEndings('book')).toEqual(['善终'])
    expect(seenEndings('unknown')).toEqual([])
  })
  it('忽略空 tone', () => {
    recordEnding('wasteland', '  ')
    expect(seenEndings('wasteland')).toEqual([])
  })
  it('图鉴写入失败（配额满）不抛出（在 Ending 的 effect 内裸调用，抛出会中断结算/报错）', () => {
    const throwing = vi.spyOn(localStorage, 'setItem').mockImplementation((k: string) => {
      if (k === 'tl.endings') throw new Error('QuotaExceededError')
    })
    expect(() => recordEnding('wasteland', '获救')).not.toThrow()
    throwing.mockRestore()
  })
})
