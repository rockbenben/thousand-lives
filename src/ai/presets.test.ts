import { describe, it, expect } from 'vitest'
import { PRESETS, PRESET_GROUPS, providerOptions, visibleProviderOptions, isHiddenPreset, matchPreset, findPreset, modelOptionsFor, presetResourcesFor, supportsThinking, needsProxy, keyOptional, thinkingSelectValue, proxyWouldServe, isBuiltinProxy, DEFAULT_PROXY } from './presets'

describe('PRESETS', () => {
  it('模型候选显示厂商名称与 ID，并保留目录顺序', () => {
    const preset = findPreset('deepseek')!
    const options = modelOptionsFor(preset)
    expect(options.map((option) => option.value)).toEqual(preset.models)
    expect(options.every(option => option.label.trim() && option.hint === option.value)).toBe(true)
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

  it('兼容地址保留官方文档，不把文档入口借给私有网关或错误套餐', () => {
    const grok = findPreset('grok')!
    expect(presetResourcesFor(grok, 'https://api.x.ai/v1/chat/completions')).toEqual({
      docs: grok.docs, apiKeyUrl: grok.apiKeyUrl,
    })
    expect(presetResourcesFor(grok, 'https://my-gateway.example/v1')).toBeUndefined()
    expect(presetResourcesFor(findPreset('opencodeZen')!, 'https://opencode.ai/zen/go/v1')).toBeUndefined()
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

describe('内置中转只转发官方地址（proxyWouldServe）', () => {
  // 样本地址一律从 PRESETS 取，不在测试里抄厂商 host —— 抄的那份下次同步就漂。
  it('maps a saved On choice only within the verified endpoint scope', () => {
    const preset = findPreset('alibaba')!
    const model = 'qwen3.8-flash' // a saved app setting, not the catalog default
    expect(thinkingSelectValue(preset.id, model, 'medium', preset.baseURL)).toBe('on')
    expect(supportsThinking(preset.id, model, 'https://gateway.example/v1')).toBe(false)
  })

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

import { PROVIDER_CATALOG } from './providerCatalog.generated'

it('uses the selected endpoint credentials rather than the default region', () => {
  const provider = PROVIDER_CATALOG.find(p => p.endpoints.some(e => e.apiKeyUrl))!
  const endpoint = provider.endpoints.find(e => e.apiKeyUrl)!
  expect(presetResourcesFor(findPreset(provider.key)!, endpoint.baseUrl)).toEqual({ docs: endpoint.docs ?? provider.docs, apiKeyUrl: endpoint.apiKeyUrl })
})
