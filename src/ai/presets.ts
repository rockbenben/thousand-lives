import type { Provider, ThinkingLevel } from './types'
import { catalogBaseUrl, catalogThinkingPayloadEquals, findCatalogEndpointMatch, findCatalogProviderByEndpoint, findCatalogThinkingPolicy, findProvider, PROVIDER_CATALOG } from './providerCatalog.generated'

/** 下拉里的分组。目录只分 llm / aggregator 两类，国内/国外的区分是本 app 加的 —— 中文用户按这个找服务商更快。 */
export type PresetGroup = 'china' | 'international' | 'aggregator' | 'custom'

export const PRESET_GROUPS: ReadonlyArray<{ id: PresetGroup; label: string }> = [
  { id: 'china', label: '国内厂商' },
  { id: 'international', label: '国际厂商' },
  { id: 'aggregator', label: '聚合 / 自建' },
  { id: 'custom', label: '自定义' },
]

export interface ProviderPreset {
  id: string
  group: PresetGroup
  label: string
  /**
   * 默认在服务商选择器里隐藏（来自目录 hidden）—— 当前是火山方舟 Coding Plan
   * 与阿里百炼 Token Plan 两个订阅套餐：两家官方文档均写明，在非 AI 编程工具 /
   * 允许范围之外使用套餐 Base URL / Key 可能被判滥用而封停账号 / 订阅。只是
   * 【默认 UI 过滤】：已选中它的存档与按 id 解析必须照常工作
   * （visibleProviderOptions 会把当前项留住）。
   */
  hidden?: boolean
  /** 官方 API 文档 */
  docs?: string
  /** 获取 / 管理 API Key 的控制台页面 */
  apiKeyUrl?: string
  /** 底层协议：决定走哪个 adapter 与鉴权方式 */
  provider: Provider
  /** 默认服务地址；空字符串表示需用户自填（仅自定义项） */
  baseURL: string
  /** 可选的备用地址（多区域 / 多计费模式），进 Base URL 的下拉建议 */
  endpoints?: { label: string; url: string; docs?: string; apiKeyUrl?: string }[]
  /** 推荐模型。**顺序是目录声明的展示契约**（如 zen 两家按输入价升序、claude 按官方在售对应），消费方不得重排；模型输入框支持搜索与自定义 */
  models: string[]
  /**
   * 预填/默认型号 = 目录的 defaultModel —— 与顺序分开的独立通道。
   * 曾经的做法是把默认重排到 models[0]，那等于把上游的顺序语义盖掉；
   * 而默认落在哪家、什么档，本来就【不该】由"它排第一"来表达。
   */
  defaultModel?: string
}

// ────────────────────────────────────────────────────────────────────────────
// 厂商事实（模型 id / 区域端点 / 文档与控制台链接）来自 providerCatalog.generated.ts
// —— 那份文件由同步脚本整份重写，别手改它，也别把这些事实抄回本文件。
// 以前这些是手抄的，结果长期滞后：腾讯改名 TokenHub 之后这里还写着 hunyuan，
// 火山/千问/智谱的型号也都停在上一代。
//
// 本文件只留【本 app 自己的东西】：
//   · 收录哪几家（PICKED）——目录是超集，不是全都要
//   · 中文界面用的显示名与端点标签（目录的 label 一律英文，且禁止中文）
//   · 兜底的自定义项（CUSTOM_PRESET）
// 【顺序不在本文件定】：PRESETS 按目录顺序生成，上游怎么排这边就怎么排。
//
// ⚠ preset id 【就是】目录 key，不另起本地别名 —— 一处命名，省掉一张只会漂的
// 对照表。id 同时是【存档键】（storage 按它分存各家 API key），所以这次改名会让
// 旧存档失联：kimi→moonshot、ernie→qianfan、anthropic→claude、hunyuan→tokenhub、
// custom→llm。腾讯那条本来也非改不可（换了域名与模型 id，旧 key 打不通新端点）。
// ────────────────────────────────────────────────────────────────────────────

/** 目录的端点标签一律英文（上游是多语界面）；本 app 只有中文界面，翻回来。 */
const EP_LABEL: Record<string, string> = {
  'Mainland (CN)': '中国大陆',
  International: '国际',
  'International (Z.ai)': '国际（Z.ai）',
  US: '美国',
  'Pay-as-you-go': '按量付费',
  'Token Plan (CN)': 'Token Plan（中国）',
  'Token Plan (Singapore)': 'Token Plan（新加坡）',
  'Token Plan (Europe)': 'Token Plan（欧洲）',
}

/**
 * 各协议的 base 约定不同 —— adapters.ts 里 openai 拼 `/chat/completions`、
 * anthropic 拼 `/v1/messages`、gemini 拼 `/v1beta/models/...`。目录给的 baseUrl
 * 统一到「版本路径为止」，所以 anthropic 要再退一级，否则拼出 /v1/v1/messages。
 */
function baseFor(protocol: string, baseUrl: string): string {
  return protocol === 'anthropic' ? baseUrl.replace(/\/v1$/, '') : baseUrl
}

/**
 * 收录目录里的一家。preset id 【就是】目录 key —— 不另起本地别名，这样
 * 「以目录为准」由结构强制，不靠人记一张对照表。
 */
function fromCatalog(key: string, pick: Pick): ProviderPreset {
  const p = findProvider(key)
  if (!p) throw new Error(`providerCatalog 里没有 ${key} —— 上游可能已删除该 provider`)
  const eps = p.endpoints.map((e) => ({ label: EP_LABEL[e.label] ?? e.label, url: baseFor(p.protocol, e.baseUrl) }))
  if (!eps.length) throw new Error(`providerCatalog 的 ${key} 没有端点，无法作为预设`)
  return {
    id: key,
    group: pick.group,
    label: pick.label ?? p.label,
    ...(p.hidden ? { hidden: true as const } : {}),
    docs: p.docs,
    apiKeyUrl: p.apiKeyUrl,
    // 协议是三种之一由下面的启动校验保证（目录是超集，还有 azure-openai 之类）
    provider: p.protocol as Provider,
    baseURL: eps[0].url,
    // 只有一个端点时不出下拉（沿用原有约定：endpoints 表示"有别的选择"）
    ...(eps.length > 1 ? { endpoints: eps } : {}),
    // 顺序原样跟随目录（那是上游的展示契约）；预填值走独立的 defaultModel
    // 通道。两者分开后，"用户不动手就按 Opus 计费"由 defaultModel 挡，不必再
    // 靠换序表达。
    models: p.models.map((m) => m.id),
    ...(p.defaultModel ? { defaultModel: p.defaultModel } : {}),
  }
}



/**
 * 通用兜底项。目录里它就叫 llm / Custom (OpenAI-compatible)。
 *
 * baseURL 留空表示「用户自己填」，`endpoints` 是**起步地址建议**而不是同一服务
 * 的区域变体 —— 所以这一项刻意不满足「默认 baseURL 必在端点列表中」那条约定
 * （presets.test.ts 对它豁免）。Ollama / LM Studio / llama.cpp / LiteLLM /
 * Together AI / Fireworks AI 都在这里，不再各占一个预设：它们只是地址不同的
 * OpenAI 兼容端点，单列出来就得各自维护一份模型清单，而那正是要消灭的手工活。
 */
const CUSTOM_PRESET: ProviderPreset = {
  id: 'llm',
  group: 'custom',
  label: '自定义（OpenAI 兼容协议）',
  provider: 'openai',
  baseURL: '',
  // 每条端点各自带文档：背后是一个独立产品（LM Studio / Ollama / LiteLLM…），
  // 用户得先照着它的说明把服务跑起来。provider 级的一条链接在这里没有意义。
  endpoints: (findProvider('llm')?.endpoints ?? []).map((e) => ({ label: e.label, url: e.baseUrl, docs: e.docs })),
  models: [],
}

/**
 * 收录清单：目录 key → 中文显示名（省略则用目录的名字）。
 *
 * ⚠ 这里【只管收录，不管顺序】—— PRESETS 按目录顺序生成。上游调整排序或在中间
 * 插入一家时，这边自动跟上，不用再手工挪位置（手工排序正是上一版每次同步都要
 * 重来一遍的活）。
 *
 * 未收录的两家不是漏了：
 *   · yandex —— model 必须是 gpt://<folderId>/<model> 这种 URI，本 app 没有
 *     folderId 字段，列上短模型名会每请求 400
 *   · azureopenai —— 认证头是 api-key 而非 Bearer，URL 还要拼
 *     /openai/deployments/<部署名>?api-version=…，与本 app 的 OpenAI 适配器不兼容
 * llm 不在表里：它是兜底项，由 CUSTOM_PRESET 单独给，永远排最后。
 */
interface Pick {
  group: PresetGroup
  /** 中文显示名；省略则用目录的名字 */
  label?: string
}

const PICKED: Record<string, Pick> = {
  deepseek: { group: 'china' },
  openai: { group: 'international' },
  claude: { group: 'international', label: 'Anthropic Claude' },
  gemini: { group: 'international', label: 'Google Gemini' },
  qwenPlatform: { group: 'china', label: '千问 AI 平台' },
  bailian: { group: 'aggregator', label: '阿里云百炼' },
  moonshot: { group: 'china', label: 'Kimi（月之暗面）' },
  doubao: { group: 'china', label: '豆包（火山引擎）' },
  mimo: { group: 'china', label: '小米 MiMo' },
  zhipu: { group: 'china', label: '智谱 GLM' },
  minimax: { group: 'china' },
  stepfun: { group: 'china', label: '阶跃星辰 StepFun' },
  qianfan: { group: 'china', label: '百度文心（千帆）' },
  mistral: { group: 'international' },
  grok: { group: 'international', label: 'xAI Grok' },
  cohere: { group: 'international' },
  openrouter: { group: 'aggregator', label: 'OpenRouter（聚合）' },
  // 上游 2026-09 把 key 从 opencode 改成 opencodeZen（同一账号下有余额按量 / Go 订阅
  // 两条产品线，光写 opencode 读不出是哪条）。不跟改的话下面那条守卫会直接
  // 抛错，整个启动就挂了。产品名 2026-11 由 Zen 改成 Console（显示名走目录 label，
  // 已跟着改），key 不动 —— 它是按服务商分存 API key 的存档键。
  opencodeZen: { group: 'aggregator' },
  tokenhub: { group: 'aggregator', label: 'TokenHub（腾讯）' },
  groq: { group: 'aggregator' },
  cerebras: { group: 'aggregator' },
  siliconflow: { group: 'aggregator', label: '硅基流动 SiliconFlow' },
  nvidia: { group: 'aggregator', label: 'Nvidia NIM' },
  // 订阅套餐端点 —— 目录标了 hidden（默认选择器不显示，官方文档称非 AI 编程工具 /
  // 允许范围之外使用套餐端点可能被判定滥用而封停账号 / 订阅），由高级开关放出。
  // alibaba 2026-09 由 Coding Plan 换成 Token Plan（host/SKU 全换，见目录）。
  volcengine: { group: 'china', label: '字节方舟 Coding Plan' },
  alibaba: { group: 'china', label: '阿里百炼 Token Plan' },
}

/**
 * 本 app 有 adapter 的协议。目录是超集（azure-openai 之类也在里面），收录到一个
 * 没有 adapter 的协议时，chatOnce 那个三分支 switch 会直接落空返回 undefined，
 * 而报错要到 parseTurnResult 才冒出来 —— 离真正的原因十万八千里。启动时就拦。
 */
const SUPPORTED_PROTOCOLS: readonly string[] = ['openai', 'anthropic', 'gemini']

// 收录了却在目录里找不到 = 上游删了这家。显式报错，不要让 filter 静默吞掉
// （静默的后果是某天下拉里少了一项，而没有任何地方提示过）。
for (const key of Object.keys(PICKED)) {
  const p = findProvider(key)
  if (!p) throw new Error(`PICKED 收录了 ${key}，但 providerCatalog 里没有 —— 上游已删除该 provider，请更新 PICKED`)
  if (!SUPPORTED_PROTOCOLS.includes(p.protocol)) {
    throw new Error(`PICKED 收录的 ${key} 是 ${p.protocol} 协议，本 app 没有对应的 adapter —— 上游改了 protocol，请更新 PICKED`)
  }
}

/** 默认使用的中转地址。可在设置里改成自建的（见 README）。 */
export const DEFAULT_PROXY = 'https://cors.api2026.workers.dev'

/**
 * 该服务商是否【必须】走中转 —— 目录的 directBlocked 说明上游不给浏览器发
 * CORS 头（预检 404 之类），与用户网络无关，直连在浏览器里根本发不出去。
 * 用它给这几家把中转默认打开，而不是让用户配好 key 才发现用不了。
 *
 * 这是「当前事实、不是永恒属性」：上游修好后跑一次同步就变 false，这边自动
 * 不再默认开，不用有人记得回来改。
 */
export function needsProxy(presetId: string | undefined): boolean {
  return presetId ? findProvider(presetId)?.directBlocked === true : false
}

/**
 * 该服务商的【地址才是凭据】，key 可选甚至根本不存在（自建网关、局域网里的本地
 * 推理）。别拿「没填 key」拦住开局 —— LM Studio / Ollama / llama.cpp 这类本地服务
 * 没有 key 这个概念，拦住只会逼用户随便编一个字符串糊弄过去。
 * 同样由目录下发（keyOptional），不在这里按 id 列名单。
 */
export function keyOptional(presetId: string | undefined): boolean {
  return presetId ? findProvider(presetId)?.keyOptional === true : false
}

/**
 * 查某个预设或自定义地址是否要求必传会话头（如 OpenCode Go 的 x-opencode-session）。
 */
export function sessionHeaderFor(presetId?: string, baseURL?: string): string | undefined {
  if (presetId) {
    const h = findProvider(presetId)?.sessionHeader
    if (h) return h
  }
  return baseURL ? findCatalogProviderByEndpoint(baseURL, 'openai')?.sessionHeader : undefined
}

/** 空 = 用内置那台；把内置地址【写明白】也还是内置（那是输入框的提示语，照着填最常见）。 */
export function isBuiltinProxy(proxy: string | undefined): boolean {
  const t = proxy?.trim().replace(/\/+$/, '')
  return !t || t === DEFAULT_PROXY.replace(/\/+$/, '')
}

/**
 * 「开关开着，这一跳到底会不会走」—— 内置那台公共中转按 host 白名单转发：把自建
 * 网关或局域网地址递过去，它只回一句 Target host not allowed，而那条地址（自建网关
 * 常把密钥写成 ?token=…）已经完整离开浏览器、进了别人那台机器的请求行。所以这里
 * 替用户挡掉，而不是等他拿到 403 再去猜原因。
 *
 * 三条判据，按【中转归谁】和【要发出去的是哪个地址】分，与开关本身正交：
 *   · 没开中转（proxy 空）→ 谈不上走不走。
 *   · 用户自己填的中转地址 → 一律照发：那台机器归他所有、白名单由他声明，
 *     「开关 + 地址」拆成两件事就是为了支持这个场景。
 *   · 内置那台 → 只转发【这家在目录里声明过的官方地址】。地址留空 = 用预设自己的
 *     官方地址，同样算官方。局域网 / 自建地址天然不在这份集合里，所以不必在这里
 *     枚举内网网段 —— 枚举地址写法永远漏得完，而集合是现成的。
 *
 * ⚠ 「地址才是凭据」那几家（目录 keyOptional：本地运行时 / 自建网关）永远不发给内置
 * 中转。它们的芯片表里 127.0.0.1 与公开聚合混在一起，按集合判会把环回地址当成
 * 「可中转」。界面本来就不给这几家显示这个开关，这里再挡一次是因为【开关不显示 ≠
 * 存档里的中转值不存在】：切回这些预设时 cfg.proxy 可能还带着上次记住的值。
 */
export function proxyWouldServe(presetId: string | undefined, baseURL: string | undefined, proxy: string | undefined): boolean {
  const p = proxy?.trim()
  if (!p) return false
  if (!isBuiltinProxy(p)) return true
  if (keyOptional(presetId)) return false
  const preset = presetId ? findPreset(presetId) : undefined
  if (!preset) return false
  if (!baseURL?.trim()) return true
  return officialEndpointFor(preset, baseURL) !== undefined
}

/**
 * 关闭形态是不是【明确的关】而不是「发最低档」。
 *
 * 按叶子值判，不按字段名 —— 各家的关法形状差得很远，而且不止字符串一种：
 *   真关：{reasoning_effort:"none"} · {thinking:{type:"disabled"}} ·
 *         {enable_thinking:false} · {reasoning:{enabled:false}}
 *   仍在想：{reasoning_effort:"low"} · {generationConfig:{thinkingConfig:{thinkingLevel:"low"}}}
 * 只认 "disabled"/"none" 这类字符串的话，qwen / 文心 / OpenRouter 的布尔关法会被
 * 误判成「关不掉」，界面就会对着一个真能关的服务商喊「仍会计费」。
 */
function isRealOff(wire: Record<string, unknown>): boolean {
  const leaves = (v: unknown): unknown[] =>
    v !== null && typeof v === 'object' ? Object.values(v).flatMap(leaves) : [v]
  const vs = leaves(wire)
  return vs.length > 0 && vs.every((v) => v === false || v === 0 || (typeof v === 'string' && ['none', 'disabled', 'off'].includes(v)))
}

/**
 * 选「关」时这个型号是不是【真的不思考】。
 *
 * ⚠ false 的意思是选了关也仍在推理、仍在计费。界面因此不能把最低档写成
 * 「关闭（更快更省）」：用户以为省下了推理的钱，账单上并没有。
 *
 * 逐 SKU 判，因为同一家里两种都有：moonshot 的 kimi-k3 关闭档发
 * `reasoning_effort:"low"`（还在想），k2.6 发 `thinking:{type:"disabled"}`
 * （真关了）—— 拿 provider 级的一个布尔值说话，两个方向都会说错。
 * 不给 model 时（只知道服务商）退回 provider 级判据。
 */
/** 手填且不在该服务商目录清单里的 SKU。 */
export function isCustomModel(presetId: string | undefined, model: string): boolean {
  const trimmed = model.trim()
  if (!trimmed || !presetId) return false
  const p = findProvider(presetId)
  if (!p) return false
  return !p.models.some((m) => m.id === trimmed)
}

function scopeBase(baseURL: string | undefined, protocol: string) {
  if (!baseURL?.trim()) return baseURL
  const base = catalogBaseUrl(baseURL)
  if (!base) return baseURL
  if (protocol === 'anthropic') return base.endsWith('/v1') ? base : base + '/v1'
  if (protocol === 'gemini') return base.replace(/\/v1beta\/models$/, '')
  return baseURL
}

function policy(id: string | undefined, model?: string, baseURL?: string) {
  const p = id ? findProvider(id) : undefined
  return p && model ? findCatalogThinkingPolicy(p, model.trim(), scopeBase(baseURL, p.protocol)) : undefined
}

export function canDisableThinking(id: string | undefined, model?: string, baseURL?: string): boolean {
  if (!model) return (id ? findProvider(id)?.canDisableThinking : undefined) !== false
  const wire = policy(id, model, baseURL)?.thinkingWire
  return !wire || (!!wire.off && isRealOff(wire.off))
}

const LEVELS = ['low', 'medium', 'high'] as const

export function selectableThinkingLevels(id: string | undefined, model?: string, baseURL?: string): ThinkingLevel[] {
  const wire = policy(id, model, baseURL)?.thinkingWire
  return wire ? LEVELS.filter(l => Boolean(wire[l]) && !catalogThinkingPayloadEquals(wire[l], wire.off)) : []
}

export function clampThinkingLevel(id: string | undefined, model: string | undefined, level: ThinkingLevel, baseURL?: string): ThinkingLevel {
  if (level === 'off' || level === 'auto' || !model) return level
  const wire = policy(id, model, baseURL)?.thinkingWire
  if (wire?.on || wire?.[level]) return level
  return isCustomModel(id, model) ? 'auto' : 'off'
}

export function isBinaryThinkingModel(id: string | undefined, model?: string, baseURL?: string): boolean {
  return Boolean(policy(id, model, baseURL)?.thinkingWire?.on)
}

export function thinkingSelectValue(id: string | undefined, model: string | undefined, level: ThinkingLevel, baseURL?: string): 'auto' | 'off' | 'on' | ThinkingLevel {
  if (level === 'auto') return model && isCustomModel(id, model) ? 'auto' : 'off'
  if (level === 'off') return 'off'
  const wire = policy(id, model, baseURL)?.thinkingWire
  if (wire?.on) return 'on'
  if (wire?.[level] && catalogThinkingPayloadEquals(wire[level], wire.off)) return 'off'
  return clampThinkingLevel(id, model, level, baseURL)
}

export const PRESETS: ProviderPreset[] = [
  ...PROVIDER_CATALOG.filter((p) => p.key in PICKED).map((p) => fromCatalog(p.key, PICKED[p.key])),
  CUSTOM_PRESET,
]

/**
 * 下拉用的选项：先按 PRESET_GROUPS 分组，组内保持目录顺序。
 * 两个调用点（Setup / GenerateModal）以前各写一份逐字相同的构建代码，
 * 加分组时就要改两处 —— 收成一份。
 */
export const providerOptions: ReadonlyArray<{ value: string; label: string; hint: string; group: string }> = PRESET_GROUPS.flatMap((g) =>
  PRESETS.filter((p) => p.group === g.id).map((p) => ({
    value: p.id,
    label: p.label,
    hint: p.baseURL ? new URL(p.baseURL).host : '自填地址',
    group: g.label,
  })),
)

/** 该预设是否默认隐藏（订阅套餐端点：火山 Coding Plan / 阿里 Token Plan）。 */
export function isHiddenPreset(id: string | undefined): boolean {
  return Boolean(findPreset(id)?.hidden)
}

/**
 * 下拉【实际可见】的选项：hidden 预设默认过滤掉，用户打开高级开关才放出。
 * 当前已选中的那一项永远保留 —— 老存档 / 导入的配置选了隐藏预设时，不能让
 * SearchSelect 显示一个解析不出的裸 id。组顺序与连续性与 providerOptions 相同。
 */
export function visibleProviderOptions(
  showHidden: boolean,
  currentId?: string,
): ReadonlyArray<{ value: string; label: string; hint: string; group: string }> {
  if (showHidden) return providerOptions
  return providerOptions.filter((o) => o.value === currentId || !isHiddenPreset(o.value))
}

export function findPreset(id: string | undefined): ProviderPreset | undefined {
  return PRESETS.find((p) => p.id === id)
}

export function modelOptionsFor(preset: ProviderPreset) {
  const names = new Map(findProvider(preset.id)?.models.map((model) => [model.id, model.name]))
  return preset.models.map((id) => {
    const label = names.get(id) ?? id
    return { value: id, label, hint: label === id ? undefined : id }
  })
}

/** Relay and official links require an exact declared primary or compatibility endpoint.
 * Thought-only regional workspace scopes do not imply that the public CORS Worker allows that host. */
function officialEndpointFor(preset: ProviderPreset, baseURL: string) {
  const target = scopeBase(baseURL, preset.provider)
  const match = target ? findCatalogEndpointMatch(target, preset.provider) : undefined
  return match?.provider.key === preset.id ? match.endpoint : undefined
}

/** Links follow the actual endpoint, including explicitly stored old official addresses. */
export function presetResourcesFor(preset: ProviderPreset, baseURL: string) {
  const url = baseURL.trim().replace(/\/+$/, '')
  if (!url) return undefined
  const endpoint = preset.id === 'llm' ? preset.endpoints?.find(entry => entry.url === url) : officialEndpointFor(preset, url)
  if (!endpoint) return undefined
  return { docs: endpoint.docs ?? preset.docs, apiKeyUrl: endpoint.apiKeyUrl ?? preset.apiKeyUrl }
}

/** Unknown and mis-scoped endpoints receive no vendor thinking fields. */
export function thinkingWireFor(
  id: string | undefined, model: string, level: ThinkingLevel, baseURL?: string,
): Record<string, unknown> | undefined {
  const wire = policy(id, model, baseURL)?.thinkingWire
  if (!wire) return undefined
  const listed = !isCustomModel(id, model)
  if (level === 'off') return wire.off
  if (level === 'auto') return listed ? wire.off : undefined
  return wire.on ?? wire[level] ?? (listed ? wire.off : undefined)
}

export function supportsThinking(id: string | undefined, model: string, baseURL?: string): boolean {
  return Boolean(policy(id, model, baseURL)?.thinkingWire)
}

export function providerForStoredEndpoint(provider: Provider, baseURL?: string): string | undefined {
  const target = scopeBase(baseURL, provider)
  const p = target && findCatalogProviderByEndpoint(target, provider)
  return p && findPreset(p.key) ? p.key : undefined
}

/** Honor a valid stored preset first; an old or absent ID can recover via the exact official URL. */
export function resolveProviderId(provider: Provider, baseURL?: string, presetId?: string): string | undefined {
  const known = presetId ? findProvider(presetId) : undefined
  return known?.protocol === provider ? known.key : providerForStoredEndpoint(provider, baseURL)
}

// 从已保存的配置反推预设（优先 presetId，其次按 provider+baseURL 精确匹配，最后同协议兜底）
export function matchPreset(
  provider: Provider,
  baseURL: string,
  presetId?: string,
): ProviderPreset {
  return (
    findPreset(resolveProviderId(provider, baseURL, presetId)) ??
    (provider === 'openai'
      ? findPreset('llm')!
      : PRESETS.find((p) => p.provider === provider)!)
  )
}
