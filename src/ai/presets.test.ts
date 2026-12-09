import { describe, it, expect } from 'vitest'
import { PRESETS, PRESET_GROUPS, providerOptions, visibleProviderOptions, isHiddenPreset, matchPreset, findPreset, modelOptionsFor, presetResourcesFor, thinkingWireFor, supportsThinking, needsProxy, keyOptional, canDisableThinking, clampThinkingLevel, isBinaryThinkingModel, selectableThinkingLevels, thinkingSelectValue, proxyWouldServe, isBuiltinProxy, DEFAULT_PROXY } from './presets'
import { THINKING_MAX_TOKENS } from './adapters'
import { PROVIDER_CATALOG } from './providerCatalog.generated'

describe('PRESETS', () => {
  it('模型候选显示厂商名称与 ID，并保留目录顺序', () => {
    const preset = findPreset('deepseek')!
    const options = modelOptionsFor(preset)
    expect(options.map((option) => option.value)).toEqual(preset.models)
    expect(options).toContainEqual({ value: 'deepseek-flash', label: 'DeepSeek Flash', hint: 'deepseek-flash' })
    expect(modelOptionsFor(findPreset('llm')!)).toEqual([])
  })

  it('文档与密钥入口跟随实际地址，独立端点用自己的文档', () => {
    const deepseek = findPreset('deepseek')!
    expect(presetResourcesFor(deepseek, deepseek.baseURL + '/')).toEqual({
      docs: deepseek.docs, apiKeyUrl: deepseek.apiKeyUrl,
    })
    expect(presetResourcesFor(deepseek, 'https://gateway.example/v1')).toBeUndefined()
    const custom = findPreset('llm')!
    const ollama = custom.endpoints!.find((entry) => entry.label === 'Ollama')!
    expect(presetResourcesFor(custom, ollama.url)).toEqual({ docs: ollama.docs, apiKeyUrl: undefined })
  })

  it('id 唯一', () => {
    const ids = PRESETS.map((p) => p.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('每个预设都落在已声明的分组里，且没有空分组', () => {
    const declared = new Set(PRESET_GROUPS.map((g) => g.id))
    for (const p of PRESETS) expect(declared.has(p.group), `${p.id} 的分组 ${p.group} 未声明`).toBe(true)
    for (const g of PRESET_GROUPS) {
      expect(
        PRESETS.some((p) => p.group === g.id),
        `分组 ${g.id} 没有任何预设`,
      ).toBe(true)
    }
  })

  it('providerOptions 里同组的选项连续 —— SearchSelect 的组标题靠这个前提', () => {
    // 组标题是「遍历中组名一变就插一行」生成的；同组不连续会渲染出重复标题。
    const seen = new Set<string>()
    let prev: string | undefined
    for (const o of providerOptions) {
      if (o.group !== prev) {
        expect(seen.has(o.group), `分组 ${o.group} 出现了不连续的第二段`).toBe(false)
        seen.add(o.group)
        prev = o.group
      }
    }
    expect(providerOptions.length).toBe(PRESETS.length)
  })

  it('baseURL 与备用端点不带尾斜杠、不含 /chat/completions（adapter 会自行拼接）', () => {
    for (const p of PRESETS) {
      const urls = [p.baseURL, ...(p.endpoints ?? []).map((e) => e.url)]
      for (const u of urls) {
        expect(u, p.id).not.toMatch(/\/$/)
        expect(u, p.id).not.toContain('/chat/completions')
      }
    }
  })

  it('docs / apiKeyUrl 若存在必须是合法 http(s) 链接；云服务商必须双链接齐全', () => {
    const local = new Set(['llm']) // 自定义项没有服务商级的文档/控制台链接
    for (const p of PRESETS) {
      for (const u of [p.docs, p.apiKeyUrl]) {
        if (u !== undefined) expect(() => new URL(u), p.id).not.toThrow()
      }
      if (!local.has(p.id)) {
        expect(p.docs, p.id).toBeTruthy()
        expect(p.apiKeyUrl, p.id).toBeTruthy()
      }
    }
  })

  it('仅自定义项允许空 baseURL', () => {
    for (const p of PRESETS) {
      if (p.id !== 'llm') expect(p.baseURL, p.id).not.toBe('')
    }
  })

  it('有备用端点的预设，默认 baseURL 必在端点列表中', () => {
    for (const p of PRESETS) {
      // llm 豁免：它的 endpoints 是「起步地址建议」，不是同一服务的区域变体，
      // 默认 baseURL 留空由用户自己填（见 presets.ts 的 CUSTOM_PRESET）。
      if (p.endpoints && p.id !== 'llm') {
        expect(p.endpoints.map((e) => e.url), p.id).toContain(p.baseURL)
      }
    }
  })

  it('matchPreset 优先按 presetId 恢复', () => {
    expect(matchPreset('openai', 'https://api.deepseek.com', 'mimo').id).toBe('mimo')
  })

  it('matchPreset 无 presetId 时按 provider+baseURL 精确匹配（要求各预设 baseURL 互不相同）', () => {
    for (const p of PRESETS) {
      expect(matchPreset(p.provider, p.baseURL).id, p.id).toBe(p.id)
    }
  })

  it('matchPreset 未知 openai 兼容地址回退到自定义项', () => {
    expect(matchPreset('openai', 'https://example.com/v1').id).toBe('llm')
  })

  // 上游把某家并进自定义项之后，老存档里的 presetId 会指向一个不存在的预设。
  // 这条回退链是它唯一的保险：落到自定义项、地址原样保留，用户开局即可继续用。
  // 没有它，界面会停在一个解析不出的预设上 —— 表现为服务商那一栏凭空消失。
  it('已被并走的 presetId 回退到自定义项，地址原样保留', () => {
    const p = matchPreset('openai', 'http://127.0.0.1:4000/v1', 'litellm')
    expect(p.id, '停在解析不出的预设上会让服务商那一栏消失').toBe('llm')
  })

  it('matchPreset 未知 anthropic/gemini 代理地址回退到同协议官方项', () => {
    expect(matchPreset('anthropic', 'https://my-proxy.example.com').provider).toBe('anthropic')
    expect(matchPreset('gemini', 'https://my-proxy.example.com').provider).toBe('gemini')
  })

  it('findPreset 容忍 undefined 与未知 id', () => {
    expect(findPreset(undefined)).toBeUndefined()
    expect(findPreset('nope')).toBeUndefined()
    expect(findPreset('deepseek')?.label).toBe('DeepSeek')
  })
})

describe('默认隐藏的订阅套餐（Coding Plan / Token Plan）', () => {
  it('只有 volcengine / alibaba 两个隐藏项，其余预设都不隐藏', () => {
    expect(PRESETS.filter((p) => p.hidden).map((p) => p.id).sort()).toEqual(['alibaba', 'volcengine'])
    expect(isHiddenPreset('volcengine')).toBe(true)
    expect(isHiddenPreset('alibaba')).toBe(true)
    expect(isHiddenPreset('deepseek')).toBe(false)
    expect(isHiddenPreset(undefined)).toBe(false)
  })

  it('默认列表不含隐藏项；开关打开后全部出现', () => {
    const ids = (opts: typeof providerOptions) => opts.map((o) => o.value)
    expect(ids(visibleProviderOptions(false))).not.toContain('volcengine')
    expect(ids(visibleProviderOptions(false))).not.toContain('alibaba')
    expect(ids(visibleProviderOptions(true))).toEqual(ids(providerOptions))
  })

  it('当前已选中隐藏项时把它留住，另一个隐藏项仍藏着 —— 老存档不能被藏没', () => {
    const visible = visibleProviderOptions(false, 'volcengine')
    expect(visible.map((o) => o.value)).toContain('volcengine')
    expect(visible.map((o) => o.value)).not.toContain('alibaba')
  })

  it('隐藏只是 UI 过滤：matchPreset 仍按 presetId 解析出隐藏预设', () => {
    const p = matchPreset('openai', 'https://ark.cn-beijing.volces.com/api/coding/v3', 'volcengine')
    expect(p.id).toBe('volcengine')
    expect(needsProxy('volcengine')).toBe(true)
  })
})

describe('思考参数', () => {
  it('逐 SKU 取形态 —— 同一家可以不同（Kimi K3 vs K2.x）', () => {
    expect(thinkingWireFor('moonshot', 'kimi-k3', 'off')).toEqual({ reasoning_effort: 'low' })
    expect(thinkingWireFor('moonshot', 'kimi-k2.6', 'off')).toEqual({ thinking: { type: 'disabled' } })
  })

  it('关闭态发显式 disable —— 服务端默认开着思考时，省略等于按推理静默计费', () => {
    expect(thinkingWireFor('qwen', 'qwen3.8-max', 'off')).toEqual({ enable_thinking: false })
    expect(thinkingWireFor('cohere', 'command-a-reasoning-08-2025', 'off')).toEqual({ reasoning_effort: 'none' })
  })

  it('厂商没有关闭值时，off 就是最低档（仍在推理、仍在计费）', () => {
    expect(thinkingWireFor('grok', 'grok-4.6', 'off')).toEqual({ reasoning_effort: 'low' })
    expect(thinkingWireFor('grok', 'grok-4.6', 'medium')).toEqual({ reasoning_effort: 'medium' })
  })

  it('目录没给形态的 SKU 一个参数都不发，控件也不显示', () => {
    // tokenhub 的 deepseek-v4.1-flash / mimo-v2.6-pro：官方三处思考文档
    // （1823/131208 两张表 + 1823/132248）都没有它们 ⇒ 目录不给形态 ⇒ 一个参数都不发。
    // （tokenhub 其余在册型号【有】形态了 —— 逐型号三种，见下面那条。）
    for (const model of ['deepseek-v4.1-flash', 'mimo-v2.6-pro']) {
      expect(thinkingWireFor('tokenhub', model, 'high'), model).toBeUndefined()
      expect(supportsThinking('tokenhub', model), model).toBe(false)
    }
    // 列了但整家没给思考形态的 SKU（Ministral 3 14B：官方 reasoning 页只列了
    // adjustable-reasoning 那两支，它不在其中）
    expect(thinkingWireFor('mistral', 'ministral-14b-2512', 'high')).toBeUndefined()
    expect(supportsThinking('mistral', 'ministral-14b-2512')).toBe(false)
  })

  it('TokenHub 逐型号形态（2026-10-21 按官方逐型号表重做）', () => {
    // 关得掉的多数型号：只发一个开关（官方没写档位表的型号不给档位 —— 摆三档就是摆设）
    expect(thinkingWireFor('tokenhub', 'hy3', 'off')).toEqual({ thinking: { type: 'disabled' } })
    expect(thinkingWireFor('tokenhub', 'hy3', 'high')).toEqual({ thinking: { type: 'enabled' } })
    // 关不掉（官方 enabled（不支持关闭））：关闭态只能发最低档，不发 thinking 参数
    expect(thinkingWireFor('tokenhub', 'glm-5.3', 'off')).toEqual({ reasoning_effort: 'low' })
    expect(thinkingWireFor('tokenhub', 'kimi-k3', 'high')).toEqual({ reasoning_effort: 'high' })
    // minimax-m3 只接受 adaptive / disabled（发 enabled 直接 400）
    expect(thinkingWireFor('tokenhub', 'minimax-m3', 'high')).toEqual({ thinking: { type: 'adaptive' } })
    // 阿里百炼的 glm-5.3 是「仅思考模式」：不发 enable_thinking:false
    expect(thinkingWireFor('alibaba', 'glm-5.3', 'off')).toEqual({ reasoning_effort: 'low' })
  })

  it('Claude / Gemini 走原生协议，目录按原生形态给 —— 与兼容层的形状不同', () => {
    // Claude 分代：adaptive 世代用 output_config，且判代规则由目录下发
    expect(thinkingWireFor('claude', 'claude-opus-5', 'high')).toEqual({
      thinking: { type: 'adaptive' },
      output_config: { effort: 'high' },
    })
    // ⚠ 旧世代（budget_tokens）【不再】有代表：目录已把 haiku-4-5 换成 haiku-5-5，
    // 而 extended 那条从来不是一条规则 —— 它是「两条判代规则都不命中」时的形状。
    // 这里钉的是本 app 的政策：未列出的 Claude 型号一律不发思考参数（发错世代是
    // 每请求 400，不发只是没有思考）。要恢复手填旧型号的思考能力，得让目录显式带
    // 一条【点名旧世代家族】的规则，而不是在这里按名字猜。
    expect(thinkingWireFor('claude', 'claude-haiku-4-5', 'high')).toBeUndefined()
    expect(supportsThinking('claude', 'claude-haiku-4-5')).toBe(false)
    // adaptive 世代服务端可能默认开 → 关闭态必须显式关
    expect(thinkingWireFor('claude', 'claude-opus-5', 'off')).toEqual({ thinking: { type: 'disabled' } })
    // ……但同代里还有【关不掉】的一支（官方逐模型表标 Always on，连关闭值都回 400），
    // 它们的关闭档就该是空的 —— 一律按「同代同形态」发会每请求 400。
    expect(thinkingWireFor('claude', 'claude-fable-5', 'off')).toBeUndefined()
    expect(thinkingWireFor('claude', 'claude-fable-5', 'high')).toEqual({
      thinking: { type: 'adaptive' },
      output_config: { effort: 'high' },
    })
    // Gemini 的形态自带 generationConfig 这一层，逐 SKU 档位不同（3.5 lite 有 minimal）
    expect(thinkingWireFor('gemini', 'gemini-3.5-flash-lite', 'off')).toEqual({
      generationConfig: { thinkingConfig: { thinkingLevel: 'minimal' } },
    })
    expect(thinkingWireFor('gemini', 'gemini-3.7-flash', 'off')).toEqual({
      generationConfig: { thinkingConfig: { thinkingLevel: 'low' } },
    })
    expect(supportsThinking('claude', 'claude-opus-5')).toBe(true)
    expect(supportsThinking('gemini', 'gemini-3.7-flash')).toBe(true)
  })

  it('用户手填的未列出 SKU 退到 provider 级形态', () => {
    expect(thinkingWireFor('deepseek', 'my-self-hosted', 'off')).toEqual({ thinking: { type: 'disabled' } })
    expect(supportsThinking('deepseek', 'my-self-hosted')).toBe(true)
  })
})

describe('预填模型（顺序与默认是两个通道）', () => {
  it('preset.models 保持目录原序 —— 顺序是上游的展示契约，不许重排', () => {
    for (const p of PROVIDER_CATALOG) {
      const preset = findPreset(p.key)
      if (!preset) continue
      expect(preset.models, `${p.key} 的清单顺序`).toEqual(p.models.map((m) => m.id))
    }
  })
  it('预填落点 = defaultModel（独立字段），不是靠谁排第一', () => {
    for (const p of PROVIDER_CATALOG) {
      const preset = findPreset(p.key)
      if (!preset || !p.defaultModel) continue
      expect(preset.defaultModel, `${p.key} 的默认通道`).toBe(p.defaultModel)
      // 兜底链的另一半：界面取 defaultModel ?? models[0]
      expect(preset.defaultModel ?? preset.models[0]).toBe(p.defaultModel)
    }
  })
  it('claude 的错位点是故意的：首行 opus、默认 sonnet 5.5', () => {
    const c = findPreset('claude')!
    expect(c.models[0]).toBe('claude-opus-5-5')
    expect(c.defaultModel).toBe('claude-sonnet-5-5')
  })
})

describe('未列出 SKU 的思考形态', () => {
  // 各 app 自己写一份 Claude 判代必然漂（上游注释记着已经漂过一次：某次精简把
  // 4.7/4.8 删了，手填 opus-4-8 就 400）。目录给了 thinkingWireIf，就别再自己猜。
  it('命中目录判代 pattern 的手填型号照样拿到形态', () => {
    expect(supportsThinking('claude', 'claude-opus-4-8')).toBe(true)
    expect(thinkingWireFor('claude', 'claude-opus-4-8', 'high')).toEqual({
      thinking: { type: 'adaptive' },
      output_config: { effort: 'high' },
    })
  })

  it('官方标 Always on 的手填变体不发关闭值 —— 发 disabled 是每请求 400', () => {
    // 在册的 claude-fable-5 走 models[] 早就对了；坏的是【带日期的手填变体】：
    // 它同时命中两条规则（always-on 的正则是 adaptive 那条的子集），取错一条就把
    // 被官方拒收的关闭值发出去。目录按窄的在前排序，这里取首个匹配。
    expect(thinkingWireFor('claude', 'claude-fable-5-20260609', 'off')).toBeUndefined()
    expect(thinkingWireFor('claude', 'claude-fable-5-20260609', 'high')).toEqual({
      thinking: { type: 'adaptive' },
      output_config: { effort: 'high' },
    })
    // 同代但关得掉的那半照常发显式关闭
    expect(thinkingWireFor('claude', 'claude-opus-5-20260101', 'off')).toEqual({ thinking: { type: 'disabled' } })
  })

  // 取首个匹配 ⇒ 没有「向宽规则继承」这回事：少一个档位就是那一档什么都不发。
  // 上游在生成时断言了这条，但这边拿到的只是产物 —— 坏的同步该在 CI 炸，而不是
  // 等到用户选了「中」却发现模型压根没想。
  it('thinkingWireIf 各条规则的非 off 档位集合必须恒等', () => {
    const withRules = PROVIDER_CATALOG.filter((p) => p.thinkingWireIf?.length)
    expect(withRules.length, '目录里一条条件规则都没有，这条测试在空转').toBeGreaterThan(0)
    for (const p of withRules) {
      const levels = p.thinkingWireIf!.map((r) =>
        Object.keys(r.wire ?? {}).filter((k) => k !== 'off').sort().join(','),
      )
      expect(new Set(levels).size, `${p.key} 的规则档位不一致：${levels.join(' | ')}`).toBe(1)
    }
  })

  it('判不出代的才不猜：provider 级回退是旧世代形状，猜错是每请求 400', () => {
    expect(thinkingWireFor('claude', 'claude-my-self-hosted', 'high')).toBeUndefined()
    expect(supportsThinking('claude', 'claude-my-self-hosted')).toBe(false)
    // 在册的照常
    expect(supportsThinking('claude', 'claude-opus-5')).toBe(true)
  })

  it('其余协议照常退到 provider 级形态（显式 off 发关闭/最低档，auto 省略）', () => {
    expect(thinkingWireFor('deepseek', 'my-self-hosted', 'auto')).toBeUndefined()
    expect(thinkingWireFor('deepseek', 'my-self-hosted', 'off')).toEqual({ thinking: { type: 'disabled' } })
    expect(thinkingWireFor('gemini', 'gemini-whatever', 'auto')).toBeUndefined()
    expect(thinkingWireFor('gemini', 'gemini-whatever', 'off')).toEqual({
      generationConfig: { thinkingConfig: { thinkingLevel: 'low' } },
    })
  })

  it('MiniMax-M4 与 M3.1 Flash 均不可关闭；手填模型默认 auto 省略且分级规则荣誉生效', () => {
    for (const m of ['MiniMax-M3.1-Flash', 'MiniMax-M4']) {
      expect(canDisableThinking('minimax', m)).toBe(false)
      expect(thinkingWireFor('minimax', m, 'auto')).toEqual({ thinking: { type: 'adaptive' }, reasoning_effort: 'low' })
      expect(thinkingWireFor('minimax', m, 'high')).toEqual({ thinking: { type: 'adaptive' }, reasoning_effort: 'high' })
      expect(thinkingSelectValue('minimax', m, 'auto')).toBe('off')
    }
    expect(canDisableThinking('minimax', 'MiniMax-M5-preview')).toBe(false)
    expect(thinkingWireFor('minimax', 'MiniMax-M5-preview', 'auto')).toBeUndefined()
    expect(thinkingSelectValue('minimax', 'MiniMax-M5-preview', 'auto')).toBe('auto')
    expect(isBinaryThinkingModel('moonshot', 'kimi-k3-20991231')).toBe(false)
    expect(isBinaryThinkingModel('moonshot', 'kimi-k2.6-20991231')).toBe(true)
  })
})

describe('Claude 的 budget_tokens 与输出上限配套', () => {
  it('每一档预算都低于开思考时的 max_tokens，且留足可见回复的余量', () => {
    // budget_tokens 是绝对整数、必须小于 max_tokens —— 目录里的数值是按上游
    // max_tokens=16384 反推的，本 app 用同一个值所以能直接照搬。哪天任一边改了
    // 而另一边没跟，这条会先炸，而不是等到线上 400。
    const claude = PROVIDER_CATALOG.find((p) => p.key === 'claude')!
    const budgets = [...claude.models, { thinkingWire: claude.thinkingWire }]
      .flatMap((m) => Object.values(m.thinkingWire ?? {}))
      .map((slot) => (slot as { thinking?: { budget_tokens?: number } }).thinking?.budget_tokens)
      .filter((b): b is number => typeof b === 'number')
    expect(budgets.length).toBeGreaterThan(0)
    for (const b of budgets) {
      expect(b, `budget ${b}`).toBeLessThan(THINKING_MAX_TOKENS)
      expect(THINKING_MAX_TOKENS - b, `budget ${b} 的余量`).toBeGreaterThanOrEqual(4000)
    }
  })
})

describe('直连已坏的 provider', () => {
  it('照常收录，但默认开着中转 —— 不开就发不出请求', () => {
    const blocked = PROVIDER_CATALOG.filter((p) => p.directBlocked).map((p) => p.key)
    expect(blocked.length).toBeGreaterThan(0) // 目录里确实有这类，否则本测试空转
    for (const key of blocked) {
      if (!findPreset(key)) continue // 本 app 没收录的跳过
      expect(needsProxy(key), `${key} 直连已坏，应标记为必须走中转`).toBe(true)
    }
  })

  it('能直连的不强制中转', () => {
    for (const p of PRESETS) {
      const c = PROVIDER_CATALOG.find((x) => x.key === p.id)
      if (c && !c.directBlocked) expect(needsProxy(p.id), p.id).toBe(false)
    }
  })
})

describe('地址即凭据的服务商', () => {
  // 自建网关与局域网里的本地推理没有 key 这个概念，拿「没填 key」拦住开局
  // 等于让本地模型完全用不了，用户只能随便编一个字符串糊弄过去。
  it('自建网关 / 本地推理不要求 key，厂商服务照旧要求', () => {
    const optional = PROVIDER_CATALOG.filter((p) => p.keyOptional).map((p) => p.key)
    expect(optional.length, '目录里确实有这类，否则本测试空转').toBeGreaterThan(0)
    for (const key of optional) {
      if (!findPreset(key)) continue
      expect(keyOptional(key), `${key} 的地址才是凭据，不该拿 key 拦`).toBe(true)
    }
    // 反方向：真要 key 的厂商不能被顺手放行
    expect(keyOptional('openai')).toBe(false)
    expect(keyOptional('claude')).toBe(false)
    expect(keyOptional(undefined)).toBe(false)
  })
})

/** 手写的「这就是真关闭」形态表 —— 新形态出现时这条会先红，提醒去核 isRealOff。 */
const KNOWN_DISABLE_SHAPES = [
  '{"reasoning_effort":"none"}',
  '{"thinking":{"type":"disabled"}}',
  '{"enable_thinking":false}',
  '{"reasoning":{"enabled":false}}',
]

describe('没有「关闭」这一档的服务商', () => {
  // 选「关」时它们发的是自己的最低档 —— 模型仍在推理、仍在计费。界面若照旧写
  // 「关闭（更快更省）」就是在撒谎：用户以为省下了推理的钱，账单上并没有。
  // 这条把「目录说关不掉」与「关闭档确实不是真关闭」钉在一起，两边不一致就红。
  it('目录标了关不掉的，其关闭档确实仍在思考', () => {
    const noOff = PROVIDER_CATALOG.filter((p) => !p.canDisableThinking)
    expect(noOff.length, '目录里一个都没有，这条测试在空转').toBeGreaterThan(0)
    for (const p of noOff) {
      if (!findPreset(p.key)) continue
      expect(canDisableThinking(p.key), `${p.key} 应被判为不能关闭`).toBe(false)
      // 至少有一个 SKU 的关闭档发的是「仍在思考」的值（而不是缺省或真关闭）。
      // ⚠ 这里必须【独立于】production 的 isRealOff 判断 —— 上一版把同一段字符串
      // 嗅探抄了过来，于是 {enable_thinking:false} 这种布尔关法两边一起漏，测试全绿。
      const stillThinks = p.models.some((m) => {
        const off = m.thinkingWire?.off
        return Boolean(off) && !KNOWN_DISABLE_SHAPES.includes(JSON.stringify(off))
      })
      expect(stillThinks, `${p.key} 被标成关不掉，但没有任何 SKU 的关闭档在思考 —— 标记或形态有一个是错的`).toBe(true)
    }
  })

  it('逐 SKU 判：同一家里「真关得掉」与「关不掉」并存', () => {
    // 目录把 moonshot 整体标成关不掉，但那只对 k3 成立：k2.6 的关闭档是真关闭
    expect(canDisableThinking('moonshot', 'kimi-k3')).toBe(false)
    expect(canDisableThinking('moonshot', 'kimi-k2.6')).toBe(true)
    // 反过来：claude 整体能关，但 Fable 5 是 Always on（关闭档没有形态）
    expect(canDisableThinking('claude', 'claude-opus-5')).toBe(true)
    expect(canDisableThinking('claude', 'claude-fable-5')).toBe(false)
    // 压根不思考的 SKU 无所谓关不关
    expect(canDisableThinking('mistral', 'ministral-14b-2512')).toBe(true)
    // ⚠ Gemini 3.x 兼容面：目录给了思考形态（2026-10-20 起，官方 OpenAI 兼容页
    //   有 reasoning_effort → thinking_level 映射表），而 Gemini 3 系关不掉思考
    //   （官方「Reasoning cannot be turned off for Gemini 2.5 Pro or 3 models」）
    //   ⇒ 关闭档发的是最低档，仍在推理 ⇒ 判为【关不掉】。
    expect(canDisableThinking('gemini-openai', 'gemini-3.8-flash')).toBe(false)
  })

  it('档位按型号收窄，显示值 = 钳到该型号真有的那一档', () => {
    // 厂商的 supported 集合逐型号不同（Kimi K3 只收 low/high、GLM-5.3 只收 low/high），
    // 摆一个它不收的档不是 400，而是被钳到更低的一档 ⇒ 用户拨的档与实际跑的档不是一档。
    let narrowed = 0
    for (const p of PROVIDER_CATALOG) {
      for (const m of p.models) {
        const levels = selectableThinkingLevels(p.key, m.id)
        expect(levels.length, `${p.key}/${m.id}`).toBeGreaterThan(0)
        const table = m.effortLevels ?? m.thinkingLevels
        if (table?.length) {
          narrowed++
          expect(levels, `${p.key}/${m.id}`).toEqual(['low', 'medium', 'high'].filter((l) => table.includes(l)))
        }
        for (const want of ['low', 'medium', 'high'] as const) {
          expect(levels, `${p.key}/${m.id} @${want} 钳完仍要在表内`).toContain(clampThinkingLevel(p.key, m.id, want))
        }
      }
    }
    expect(narrowed, '目录里一个声明了档位表的型号都没有 —— 这条在空转').toBeGreaterThan(0)
    // 具体一支：Kimi K3 官方只收 low/high ⇒ 存的 medium 落到 low，线上也发 low
    expect(selectableThinkingLevels('moonshot', 'kimi-k3')).toEqual(['low', 'high'])
    expect(clampThinkingLevel('moonshot', 'kimi-k3', 'medium')).toBe('low')
    // 二元型号（线上三档同 body）下拉必须只剩一个「开」—— 摆低/中/高是骗人：
    // 拨哪个跑的都是同一份，拨「低」以为省了 token 其实没省。
    for (const p of PROVIDER_CATALOG) {
      for (const m of p.models) {
        const wire = m.thinkingWire as Record<string, unknown> | undefined
        if (!wire) continue
        const slots = ['low', 'medium', 'high'].map((l) => JSON.stringify(wire[l] ?? null))
        const bin = slots[0] === slots[1] && slots[1] === slots[2]
        expect(isBinaryThinkingModel(p.key, m.id), `${p.key}/${m.id} 二元判定`).toBe(bin)
        if (bin) expect(thinkingSelectValue(p.key, m.id, 'medium'), `${p.key}/${m.id} 二元应显示 on`).toBe('on')
      }
    }
  })

  it('布尔关法也算真关 —— 只认字符串会对着真能关的服务商喊「仍会计费」', () => {
    // 用未列出的型号，走 provider 级形态：形状固定，不随目录改型号清单而漂
    expect(canDisableThinking('qwen', 'my-self-hosted')).toBe(true) // {enable_thinking:false}
    expect(canDisableThinking('qianfan', 'my-self-hosted')).toBe(true) // 同上
    expect(canDisableThinking('openrouter', 'my-self-hosted')).toBe(true) // {reasoning:{enabled:false}}
    expect(canDisableThinking('grok', 'my-self-hosted')).toBe(false) // reasoning_effort:'low'，还在想
  })

  it('能关闭的照旧判为 true，未知的按能关处理', () => {
    expect(canDisableThinking('deepseek')).toBe(true)
    expect(canDisableThinking('claude')).toBe(true)
    expect(canDisableThinking(undefined)).toBe(true)
    expect(canDisableThinking('不存在的服务商')).toBe(true)
  })
})

describe('内置中转只转发官方地址（proxyWouldServe）', () => {
  // 样本地址一律从 PRESETS 取，不在测试里抄厂商 host —— 抄的那份下次同步就漂。
  const BUILTIN = DEFAULT_PROXY
  const OWN = 'https://my-relay.example.workers.dev'
  const GATEWAY = 'https://my-gateway.example.com/v1?token=SECRET'
  const PRIVATE = ['http://127.0.0.1:11434/v1', 'http://localhost:1234/v1', 'http://192.168.1.20:8000/v1', 'http://172.17.0.2:11434/v1', 'http://[::1]:11434/v1']

  const normal = PRESETS.find((p) => !keyOptional(p.id) && p.endpoints && p.endpoints.length > 1)
  const custom = PRESETS.find((p) => keyOptional(p.id))
  const official = PRESETS.find((p) => !keyOptional(p.id) && p.baseURL)

  it('官方地址 + 内置中转 → 走中转；尾斜杠与空白不影响判定', () => {
    expect(official, '目录里一家官方预设都没有 —— 这条在空转').toBeTruthy()
    const p = official!
    expect(proxyWouldServe(p.id, p.baseURL, BUILTIN)).toBe(true)
    expect(proxyWouldServe(p.id, `${p.baseURL}/`, BUILTIN)).toBe(true)
    expect(proxyWouldServe(p.id, `  ${p.baseURL}  `, BUILTIN)).toBe(true)
    // 地址留空 = 用预设自己的官方地址，同样可中转
    expect(proxyWouldServe(p.id, '', BUILTIN)).toBe(true)
  })

  it('同一家的其它官方变体也能走中转', () => {
    expect(normal, '目录里没有"多端点"的预设 —— 这条在空转').toBeTruthy()
    for (const e of normal!.endpoints!) {
      expect(proxyWouldServe(normal!.id, e.url, BUILTIN), `${normal!.id} 的变体 ${e.url}`).toBe(true)
    }
  })

  it('自建网关 / 局域网地址不发给内置中转 —— 它只会 403，而那条地址（常带 ?token=）已经出门', () => {
    expect(official, '同上').toBeTruthy()
    expect(proxyWouldServe(official!.id, GATEWAY, BUILTIN)).toBe(false)
    for (const addr of PRIVATE) {
      expect(proxyWouldServe(official!.id, addr, BUILTIN), `${official!.id} + ${addr} 不该走内置中转`).toBe(false)
    }
    // 「地址才是凭据」那一家（本地运行时 / 自建网关）连内置中转都不给用：
    // 它的芯片表里 127.0.0.1 与公开聚合混在一起，按集合判会把环回当成可中转。
    expect(custom, '目录里没有 keyOptional 的预设 —— 这条在空转').toBeTruthy()
    for (const e of custom!.endpoints ?? []) {
      expect(proxyWouldServe(custom!.id, e.url, BUILTIN), `${custom!.id} 的 ${e.url} 不该走内置中转`).toBe(false)
    }
  })

  it('用户自己填的中转地址一律照发（那台机器归他，白名单由他声明）', () => {
    expect(official, '同上').toBeTruthy()
    expect(proxyWouldServe(official!.id, GATEWAY, OWN)).toBe(true)
    // ⚠ 与 web-tools 的一处取舍差异：那边连自建中转也不接环回地址（远端结构上
    // 够不着）。这里判的是【归谁】——局域网可能是他自己那台中转够得着的地址，
    // 替他断掉就是把他的自建中转削成了官方地址专用通道。
    expect(proxyWouldServe(official!.id, PRIVATE[0], OWN)).toBe(true)
    expect(proxyWouldServe(custom!.id, custom!.baseURL || PRIVATE[0], OWN)).toBe(true)
  })

  it('没开中转就是直连，认不出的预设 fail closed', () => {
    expect(proxyWouldServe(official!.id, official!.baseURL, '')).toBe(false)
    expect(proxyWouldServe(official!.id, official!.baseURL, undefined)).toBe(false)
    expect(proxyWouldServe('不存在的预设', 'https://api.openai.com/v1', BUILTIN)).toBe(false)
    expect(proxyWouldServe(undefined, undefined, BUILTIN)).toBe(false)
  })

  it('每一家在册预设的官方地址都必须能走内置中转 —— 否则直连已坏的那几家会被这条判据卡死', () => {
    // directBlocked 那几家（opencodeZen / tokenhub / 订阅套餐端点…）唯一的出路就是
    // 中转。这条不变量把它们的路径钉住：判据写错时不是"少个功能"而是"整家发不出去"。
    let blocked = 0
    for (const p of PRESETS) {
      if (keyOptional(p.id)) continue
      expect(proxyWouldServe(p.id, p.baseURL, BUILTIN), `${p.id} 的默认地址被判定不能走内置中转`).toBe(true)
      for (const e of p.endpoints ?? []) {
        expect(proxyWouldServe(p.id, e.url, BUILTIN), `${p.id} 的变体 ${e.url} 被判定不能走内置中转`).toBe(true)
      }
      if (needsProxy(p.id)) blocked++
    }
    expect(blocked, '目录里没有"直连已坏"的预设 —— 上面那半条在空转').toBeGreaterThan(0)
  })

  it('内置中转的识别：留空或把内置地址写明白都算内置', () => {
    expect(proxyWouldServe(official!.id, official!.baseURL, '')).toBe(false) // 空 = 没开
    expect(isBuiltinProxy('')).toBe(true)
    expect(isBuiltinProxy(undefined)).toBe(true)
    expect(isBuiltinProxy(DEFAULT_PROXY)).toBe(true)
    expect(isBuiltinProxy(`${DEFAULT_PROXY}/`)).toBe(true)
    expect(isBuiltinProxy(OWN)).toBe(false)
    // 写明白内置地址时，判定与留空一致（都是"只用官方地址"）
    expect(proxyWouldServe(official!.id, GATEWAY, DEFAULT_PROXY)).toBe(false)
    expect(proxyWouldServe(official!.id, GATEWAY, `${DEFAULT_PROXY}/`)).toBe(false)
  })
})
