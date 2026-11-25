import { cssVars } from '../utils/cssVars'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { applyChoice, resolveCustomAction, effectiveCeiling } from '../engine/state'
import { bandOf } from '../engine/bands'
import { isKeyMoment } from '../engine/keymoment'
import { friendlyError, isAbortError } from '../ai/client'
import { localSource, aiSource } from '../ai/turnSource'
import { loadConfig, saveToSlot, exportSaveString, type SaveGame } from '../storage'
import { downloadText, safeFilename } from './download'
import { msg } from './messages'
import { nodeImage, themeImageUrls } from './nodeArt'
import { covers } from './covers'
import { ShareCardModal } from './ShareCardModal'
import { FontScaleControl } from './FontScaleControl'
import { Memoir } from './Memoir'
import { Lightbox } from './Lightbox'
import { Typewriter } from './Typewriter'
import { goalStage } from './goalStage'

// 自定义行动字数上限：防止超长输入撑爆 AI 上下文 / 浪费 token
const CUSTOM_ACTION_MAX = 200

// iPhone Safari 不实现元素全屏（只有 <video> 有 webkitEnterFullscreen），那里干脆不挂这个
// 开关，免得点了没反应；iPhone 走「添加到主屏幕」即可（manifest 已是 display: standalone）
const CAN_FULLSCREEN = typeof document !== 'undefined' && !!document.documentElement.requestFullscreen

const motionPreference = typeof window === 'undefined' ? undefined : window.matchMedia('(prefers-reduced-motion: reduce)')
const subscribeToMotion = (onChange: () => void) => {
  motionPreference?.addEventListener('change', onChange)
  return () => motionPreference?.removeEventListener('change', onChange)
}

export function Play({
  session,
  onUpdate,
  onQuit,
}: {
  session: SaveGame
  onUpdate: (s: SaveGame) => void
  onQuit: () => void
}) {
  const { scenario, state, pendingTurn, pendingAction } = session
  const reduceMotion = useSyncExternalStore(subscribeToMotion, () => motionPreference?.matches ?? false)
  // 回合来源：本地事件池或 AI 在线生成。Play 只依赖来源的能力声明（流式 / 自由行动 / 随机），
  // 不再到处判断 mode === 'local'。换一种来源只需实现新的 TurnSource。
  const source = useMemo(
    () =>
      state.mode === 'local'
        ? localSource()
        : aiSource(() => {
            const c = loadConfig()
            if (!c) throw new Error(msg.noApiConfig)
            return c
          }),
    [state.mode],
  )
  const [loading, setLoading] = useState(false)
  const [streamText, setStreamText] = useState('')
  const [error, setError] = useState('')
  const [customOpen, setCustomOpen] = useState(false)
  const [customText, setCustomText] = useState('')
  const [auto, setAuto] = useState(false)
  const [showMemoir, setShowMemoir] = useState(false)
  const [showShare, setShowShare] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuButton = useRef<HTMLButtonElement>(null)
  // 沉浸：地址栏 + 底部导航栏在手机上吃掉近 1/5 的屏，而对局页是定高布局（不滚动），
  // 那两条栏永远不会自动收起。做成显式开关而非自动进入——阅读类页面强行全屏会夺走
  // 返回/地址栏，读者点选项点得又频繁，误触代价太大。
  const [fullscreen, setFullscreen] = useState(false)
  useEffect(() => {
    const sync = () => setFullscreen(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])
  // 看全图：轻触隐去卷文、看清整张场景画；再触恢复
  const [peek, setPeek] = useState(false)
  const [lightbox, setLightbox] = useState<string | null>(null)
  // 正文是否已落定：决定「画卷书页」节奏中选项何时淡入（打字机写完 / 流式收尾后才现）
  const [proseDone, setProseDone] = useState(false)
  const autoTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 存档提示的计时器可能在卸载后才到期。
  const aliveRef = useRef(true)
  // 请求令牌在卸载时立即失效，避免迟到的 AI 响应复活已清除的存档。
  const abortRef = useRef<AbortController | null>(null)
  // 本回合正文是否已通过流式过程展示过：是则不再走打字机动画（仅存档恢复时用打字机）
  const streamedRef = useRef(false)
  // 按 attributes 对象身份追踪上一回合的增减，浮标在整个回合内保持可见
  const attrTrack = useRef({ attrs: state.attributes, deltas: {} as Record<string, number> })
  const logRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      const request = abortRef.current
      abortRef.current = null
      request?.abort()
    }
  }, [])

  if (attrTrack.current.attrs !== state.attributes) {
    const deltas: Record<string, number> = {}
    for (const a of scenario.attributes) {
      const d = state.attributes[a.key] - (attrTrack.current.attrs[a.key] ?? state.attributes[a.key])
      if (d !== 0) deltas[a.key] = d
    }
    attrTrack.current = { attrs: state.attributes, deltas }
  }
  const deltas = attrTrack.current.deltas
  // 数值只在落子之后揭晓：选项不明牌 effect（掷骰 / 命运无常 / 极端命运本就会改写它，
  // 明牌等于虚标），改由承接段落报出这一步真正引起的增减
  const deltaList = scenario.attributes
    .filter((a) => deltas[a.key])
    .map((a) => ({ key: a.key, name: a.name, v: deltas[a.key] }))
  const flags = state.flags ?? []

  // 生成下一回合；resolving=自定义行动结算（此时 pendingTurn 仍是行动发生的场景）。
  // 流式来源（AI）显示「落笔中」并接收逐字回调、可中断；非流式来源（本地）即时产出、不显示加载态，
  // 交由打字机动画呈现。两者统一走同一套在途/中断/落盘逻辑。
  const runTurn = async () => {
    if (abortRef.current) return
    const ac = new AbortController()
    abortRef.current = ac
    const resolvingAction = pendingAction
    const scene = pendingTurn
    if (source.streaming) {
      setLoading(true)
      setError('')
      setStreamText('')
    }
    try {
      const turn = await source.generate({
        scenario,
        state,
        resolvingAction,
        sceneNarrative: scene?.narrative,
        onStream: source.streaming
          ? (v) => {
              if (abortRef.current === ac) setStreamText(v)
            }
          : undefined,
        signal: ac.signal,
      })
      // 仅当本请求仍是当前请求时才落盘（被中断/被新请求取代的旧请求不写入）
      if (abortRef.current !== ac) return
      // 流式来源已实时展示过正文 → 落盘后跳过打字机；非流式则让打字机动画呈现
      streamedRef.current = source.streaming
      if (resolvingAction && scene) {
        const next = resolveCustomAction(scenario, state, scene, resolvingAction, turn)
        onUpdate({ scenario, state: next, pendingTurn: turn, pendingAction: undefined })
      } else {
        onUpdate({ ...session, pendingTurn: turn })
      }
    } catch (e) {
      // 主动中断（退出/卸载）不是错误，不提示
      if (abortRef.current === ac && !isAbortError(e)) {
        setError(friendlyError(e))
      }
    } finally {
      // 只有"当前请求"管理共享标志，避免被取代的旧请求误清正在进行的新请求状态
      if (abortRef.current === ac) {
        abortRef.current = null
        if (source.streaming) {
          setLoading(false)
          setStreamText('')
        }
      }
    }
  }

  useEffect(() => {
    // 自定义行动结算（仅支持自由行动的来源会产生 pendingAction），或缺回合时，生成下一回合
    if (pendingAction || (!pendingTurn && !state.ended)) void runTurn()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingTurn, pendingAction, state.history.length])

  // 首幕呈现后预热本剧本整套主题图（延迟避开首屏带宽争抢）：
  // 本地引擎下一节点为运行时随机、无法按选项预测，但换幕大概率落在主题图，预热即命中缓存
  useEffect(() => {
    const t = setTimeout(() => {
      for (const u of themeImageUrls(scenario.id)) {
        const im = new Image()
        im.src = u
      }
    }, 2500)
    return () => clearTimeout(t)
  }, [scenario.id])

  // 滚动日志到底部；打字机/流式逐字增高时持续跟随
  const scrollLogBottom = useCallback((smooth = false) => {
    const el = logRef.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth && !motionPreference?.matches ? 'smooth' : 'auto' })
  }, [])

  // 仅在正文增长（新回合 / 流式逐字 / 加载态切换）时跟随到底部；
  // 不加依赖会在开菜单、看全图、存档提示等无关重渲染时把已上滚回看的读者硬拽回底部
  useEffect(() => {
    scrollLogBottom(true)
  }, [streamText, pendingTurn, state.history.length, loading, error, proseDone, scrollLogBottom])

  // 新回合开始即收起选项；正文（流式/打字机）落定后再让它们淡入，营造「写完→你接话」的呼吸
  useEffect(() => {
    setProseDone(false)
  }, [pendingTurn])

  // AI 托管：本回合呈现后，隔一会自动替角色做选择（用 AI 推荐，否则随机），形成自动演进
  useEffect(() => {
    if (autoTimer.current) {
      clearTimeout(autoTimer.current)
      autoTimer.current = null
    }
    // 等正文读完；菜单、自由行动输入和浮层打开时暂停，避免玩家操作中被推进。
    if (!auto || !pendingTurn || loading || pendingAction || state.ended || showMemoir ||
        showShare || lightbox || menuOpen || customOpen || peek || (!streamedRef.current && !proseDone && !reduceMotion)) return
    const n = pendingTurn.choices.length
    const rec = pendingTurn.recommend
    const idx = typeof rec === 'number' && rec >= 0 && rec < n ? rec : Math.floor(Math.random() * n)
    autoTimer.current = setTimeout(() => {
      autoTimer.current = null
      pick(idx)
    }, 2600)
    return () => {
      if (autoTimer.current) {
        clearTimeout(autoTimer.current)
        autoTimer.current = null
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, pendingTurn, loading, pendingAction, state.ended, showMemoir, showShare, lightbox, menuOpen, customOpen, peek, proseDone, reduceMotion])

  const pick = (idx: number) => {
    if (!pendingTurn || loading || pendingAction) return
    streamedRef.current = false
    // 来源决定随机源:本地注入「命运无常」偶然性(同一选择可能走向不同);AI 由模型自带变数
    const next = applyChoice(scenario, state, pendingTurn, idx, source.choiceRng)
    onUpdate({ scenario, state: next, pendingTurn: null })
  }

  const submitCustom = () => {
    const act = customText.trim()
    if (!act || !pendingTurn || loading || pendingAction) return
    streamedRef.current = false
    setAuto(false)
    setCustomOpen(false)
    setCustomText('')
    // 保留 pendingTurn 作为行动发生的场景，标记待结算（effect 会触发结算请求）
    onUpdate({ ...session, pendingAction: act })
  }

  const turnNo = state.history.length + 1
  const keyMoment = isKeyMoment(turnNo, scenario.maxTurns)
  // 命途长卷 VN：整屏场景画始终解析出一张图（专属→主题→封面），随当前节点流转作世界背景
  const sceneArt = nodeImage(scenario.id, pendingTurn?.summary)
  // 上一回合：把你刚才的抉择与他人即时反馈作为新场景的承接引子（VN 里不再有竖向历史可回看）
  const lastTurn = state.history[state.history.length - 1]
  // 氛围底图：该剧本封面，压暗+模糊作远景视差层（自定义剧本无封面则不铺）
  const ambientBg = covers[scenario.id]
  const [saved, setSaved] = useState(false)

  const saveSlot = () => {
    const name = window.prompt('存档名称：', `${scenario.title} 第${turnNo}${scenario.turnUnit}`)
    if (name === null) return
    if (!saveToSlot(name, session, Date.now())) {
      window.alert(msg.saveSlotFailed)
      return
    }
    setSaved(true)
    setTimeout(() => aliveRef.current && setSaved(false), 2000)
  }

  const requestQuit = () => {
    if (window.confirm('退出本局会舍弃这段未存档的进度（已存档的不受影响），确定？')) onQuit()
  }

  const exportSave = () => {
    downloadText(`千世书-${safeFilename(scenario.title)}-第${turnNo}${scenario.turnUnit}.json`, exportSaveString(session))
  }

  const closeMenu = () => {
    menuButton.current?.focus()
    setMenuOpen(false)
  }

  // 窄屏下 ☰ 升成占七成屏的抽屉，键盘也可以用 Esc 退出。
  useEffect(() => {
    if (!menuOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (showMemoir || showShare || lightbox) return
      setMenuOpen(false)
      menuButton.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [menuOpen, showMemoir, showShare, lightbox])

  return (
    <div className={`play vn ${peek ? 'peek' : ''}`}>
      {ambientBg && (
        <div
          className="play-ambient"
          /* inline-style-ok: 装饰绑定 */
          style={{ backgroundImage: `url(${ambientBg})` }}
          aria-hidden="true"
        />
      )}
      <div className="vn-stage" onClick={() => peek && setPeek(false)}>
      {sceneArt && (
        <div
          className="vn-scene"
          key={sceneArt}
          /* inline-style-ok: 装饰绑定 */
          style={{ backgroundImage: `url(${sceneArt})` }}
          aria-hidden="true"
        />
      )}
      <div className="vn-scrim" aria-hidden="true" />
      </div>

      {/* HUD 必须是 vn-stage 的兄弟而非子节点：stage 带 z-index 自成层叠上下文，
          HUD 放在里面时，展开的菜单再高的 z-index 也压不过卷文层（vn-panel），
          会被正文盖住半截。移出来后 HUD(20) > 卷文(6)，菜单才真正浮在最上面 */}
      <header className="vn-hud">
        <div className="vn-hud-row">
          <span className="vn-title">{scenario.title}</span>
          {auto && <span className="play-auto-flag" title="托管中：AI 正替你的角色做抉择">托管中</span>}
          {/* 两枚浮钮读作一组：共一块玻璃底、中隔一道细线，
              避免「图」「☰」散落成两粒孤立的系统图标 */}
          <span className="vn-hud-ctl">
          <button
            className="vn-eye"
            onClick={() => setPeek((v) => !v)}
            title={peek ? '显示卷文' : '看全图（轻触画面恢复）'}
            aria-label={peek ? '显示卷文' : '看全图'}
          >
            {peek ? '文' : '图'}
          </button>
          <div className="play-menu">
          <button
            className={`play-menu-btn ${menuOpen ? 'open' : ''}`}
            ref={menuButton}
            onClick={() => setMenuOpen((v) => !v)}
            aria-expanded={menuOpen}
            aria-label="菜单"
            title="菜单"
          >
            ☰
          </button>
          {menuOpen && (
            <>
              <div className="play-menu-backdrop" onClick={closeMenu} />
              <div className="play-menu-panel" role="group" aria-label="对局操作">
                <button
                  className={`play-menu-item ${auto ? 'on' : ''}`}
                  onClick={() => { setAuto((v) => !v); closeMenu() }}
                  title="开启后由 AI 替你自动抉择、推进剧情"
                >
                  <span>{auto ? '停止托管' : '交由 AI 托管'}</span>
                  <span className="play-menu-glyph">{auto ? '⏸' : '▶'}</span>
                </button>
                <button className="play-menu-item" onClick={() => { closeMenu(); setShowMemoir(true) }}>
                  <span>命途留影</span><span className="play-menu-glyph">☰</span>
                </button>
                <button className="play-menu-item" onClick={() => { closeMenu(); setShowShare(true) }}>
                  <span>分享此刻</span><span className="play-menu-glyph">⤴</span>
                </button>
                <div className="play-menu-sep" />
                <button className="play-menu-item" onClick={saveSlot}>
                  <span>{saved ? '已存入命书阁' : '存档'}</span><span className="play-menu-glyph">{saved ? '✓' : '⌑'}</span>
                </button>
                <button className="play-menu-item" onClick={() => { exportSave(); closeMenu() }}>
                  <span>导出存档</span><span className="play-menu-glyph">↧</span>
                </button>
                <div className="play-menu-sep" />
                <div className="play-menu-fontrow">
                  <span className="play-menu-fontlabel">字号</span>
                  <FontScaleControl compact />
                </div>
                {CAN_FULLSCREEN && (
                  <button
                    className={`play-menu-item ${fullscreen ? 'on' : ''}`}
                    onClick={() => {
                      // 必须在这一下点击的同步栈里发起，异步之后调会被浏览器拒
                      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
                      else void document.documentElement.requestFullscreen().catch(() => {})
                      closeMenu()
                    }}
                    title="隐去地址栏与导航栏，整屏读卷"
                  >
                    <span>{fullscreen ? '退出全屏' : '全屏读卷'}</span>
                    <span className="play-menu-glyph">{fullscreen ? '⤡' : '⤢'}</span>
                  </button>
                )}
                <div className="play-menu-sep" />
                <button
                  className="play-menu-item danger"
                  onClick={requestQuit}
                  title="退出当前这局，回到卷首（未存档的进度将舍弃）"
                >
                  <span>退出本局</span><span className="play-menu-glyph">↩</span>
                </button>
              </div>
            </>
          )}
          </div>
          </span>
        </div>
        <div className="vn-vitals">
          {scenario.attributes.map((a) => {
            const value = state.attributes[a.key]
            const delta = deltas[a.key] ?? 0
            const band = bandOf(a, value)
            // 已达当前上限、且上限低于该属性的绝对 max（说明有更高上限被印记锁着）→ 封顶，需晋阶方可再涨
            const cap = effectiveCeiling(a, flags)
            const atCap = value >= cap && cap < a.max
            const capHint = `已达${scenario.tierLabel ?? ''}上限，需晋阶后才能继续提升`
            return (
              <span
                key={a.key}
                className="vn-vital"
                title={atCap ? `${a.name} ${value}/${cap}（${capHint}）` : `${a.name} ${value}/${a.max} · ${band.label}`}
              >
                <span className="vn-vital-name">{a.name}</span>
                <span className={`vn-vital-band sev-${band.severity}`}>{band.label}</span>
                {/* 增减不再在此浮标：属性行会换行，绝对定位的浮标会压到上一行的命数上；
                    数值变化改由卷文承接段的 recap-fx 一处呈现（就在玩家正在读的地方） */}
                <span className={`vn-vital-val ${delta !== 0 ? (delta > 0 ? 'bump-up' : 'bump-down') : ''}`}>
                  {value}
                  {atCap && <span className="vn-vital-cap" title={capHint}>满</span>}
                </span>
              </span>
            )
          })}
        </div>
      </header>

      <section className="vn-panel">
        {scenario.maxTurns ? (
          /* --fill 注入在 .vn-path 上：填充段与轨道上的「命途珠」共用同一个量，
             珠不必再单独拿一遍进度，也就不会与填充段脱节 */
          <div
            className="vn-path"
            aria-hidden="true"
            style={cssVars({ '--fill': `${Math.min(100, (turnNo / scenario.maxTurns) * 100)}%` })}
          >
            <span className="vn-path-track">
              <span className="vn-path-fill" />
            </span>
            <span className="vn-path-label">命途 {turnNo} / {scenario.maxTurns} {scenario.turnUnit}</span>
          </div>
        ) : null}
        <div className="vn-panel-head">
          <span className="vn-label-col">
            {keyMoment && <span className="vn-keymark">✦ 命运抉择</span>}
            <span className="vn-scene-label">
              第 {turnNo} {scenario.turnUnit}
              {pendingTurn?.summary ? ` · ${pendingTurn.summary}` : ''}
            </span>
          </span>
          {sceneArt && (
            <button
              className="vn-zoom"
              onClick={() => setLightbox(sceneArt)}
              title={msg.clickToEnlarge}
              aria-label={msg.viewNodeArt}
            >
              ⛶
            </button>
          )}
        </div>

        {state.ambition && (
          <div className="ambition-bar vn-ambition">
            <span className="ambition-label">目标</span>
            <span className="ambition-text">{state.ambition}</span>
            {typeof state.goalProgress === 'number' &&
              (() => {
                // 去掉乱跳的百分比，改粗粒度定性阶段（配合 nextProgress 棘轮平滑，稳步不闪退）
                const { label, step } = goalStage(state.goalProgress)
                return (
                  <span className="goal-progress" title={`目标进度 · ${label}`}>
                    <span className="goal-progress-track">
                      <span className="goal-progress-fill" style={cssVars({ '--fill': `${(step / 4) * 100}%` })} />
                    </span>
                    <span className="goal-progress-stage">{label}</span>
                  </span>
                )
              })()}
          </div>
        )}

        <div className="vn-body" ref={logRef}>
          {lastTurn && (lastTurn.reaction || lastTurn.twist || deltaList.length > 0) && (
            <div className="vn-recap">
              {lastTurn.choiceText && <p className="picked">{lastTurn.choiceText}</p>}
              {deltaList.length > 0 && (
                <p className="recap-fx">
                  {deltaList.map((f) => (
                    <span
                      key={f.key}
                      className={`fx ${f.v > 0 ? 'up' : 'down'}`}
                      aria-label={`${f.name}${f.v > 0 ? '提升' : '降低'}${Math.abs(f.v)}`}
                    >
                      {f.name} {f.v > 0 ? `+${f.v}` : f.v}
                    </span>
                  ))}
                </p>
              )}
              {lastTurn.reaction && <p className="reaction">{lastTurn.reaction}</p>}
              {lastTurn.twist && <p className="twist">{lastTurn.twist}</p>}
            </div>
          )}
          <div className="vn-prose">
            {state.history.length === 0 && !pendingTurn && !streamText && !loading && (
              <p className="intro">{scenario.intro}</p>
            )}
            {loading && streamText ? (
              // 正在流式生成（含自定义行动结算：此时 pendingTurn 仍是旧场景，须优先显示流式新内容）
              <p className="narrative">
                {streamText}
                <span className="caret">▍</span>
              </p>
            ) : pendingTurn ? (
              streamedRef.current || reduceMotion ? (
                <p className="narrative">{pendingTurn.narrative}</p>
              ) : (
                <Typewriter
                  key={state.history.length}
                  text={pendingTurn.narrative}
                  onType={scrollLogBottom}
                  onDone={() => setProseDone(true)}
                />
              )
            ) : streamText ? (
              <p className="narrative">
                {streamText}
                <span className="caret">▍</span>
              </p>
            ) : null}
            {loading && !streamText && <p className="loading">命运正在落笔…</p>}
            {error && (
              <div className="error-box">
                <p>{error}</p>
                <div className="row">
                  <button onClick={runTurn}>重试本回合</button>
                  <button className="ghost" onClick={requestQuit}>回卷首改配置</button>
                </div>
              </div>
            )}
          </div>

        </div>
      {pendingTurn && !loading && !pendingAction && (streamedRef.current || proseDone || reduceMotion) && (
        <div className={`choices ${keyMoment ? 'key-moment' : ''}`}>
          {auto && <p className="auto-hint">托管中 · AI 正替你的角色做出抉择，点任意选项或菜单里的「停止托管 ⏸」可随时接管</p>}
          {pendingTurn.choices.map((c, i) => {
            const isRec = auto && pendingTurn.recommend === i
            return (
              <button key={i} className={`choice ${isRec ? 'recommended' : ''}`} onClick={() => { setAuto(false); pick(i) }}>
                <span className="choice-text">{isRec ? '➤ ' : ''}{c.text}</span>
              </button>
            )
          })}

          {source.supportsCustomAction &&
            (customOpen ? (
              <div className="custom-action">
                <textarea
                  className="custom-input"
                  value={customText}
                  onChange={(e) => setCustomText(e.target.value.slice(0, CUSTOM_ACTION_MAX))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submitCustom()
                  }}
                  placeholder="写下你想做的事，由 AI 裁定结果（Ctrl+Enter 提交）"
                  rows={2}
                  maxLength={CUSTOM_ACTION_MAX}
                  autoFocus
                />
                <div className="custom-row">
                  <button className="ghost" onClick={() => { setCustomOpen(false); setCustomText('') }}>
                    取消
                  </button>
                  <span className="custom-count">{customText.length}/{CUSTOM_ACTION_MAX}</span>
                  <button className="primary" disabled={!customText.trim()} onClick={submitCustom}>
                    照此行事
                  </button>
                </div>
              </div>
            ) : (
              <button className="choice custom-trigger" onClick={() => setCustomOpen(true)}>
                <span className="choice-text">✎ 自己写一个行动…</span>
              </button>
            ))}
        </div>
      )}
        {((state.inventory ?? []).length > 0 || (state.memory ?? []).length > 0) && (
          <div className="vn-meta">
            {(state.inventory ?? []).length > 0 && (
              <div className="inventory">
                <span className="inventory-label">行囊</span>
                {(state.inventory ?? []).map((it) => (
                  <span key={it} className="item-chip">{it}</span>
                ))}
              </div>
            )}
            {(state.memory ?? []).length > 0 && (
              <details className="memory">
                <summary>
                  <span className="memory-label">记忆</span>
                  <span className="memory-count">{(state.memory ?? []).length}</span>
                </summary>
                <ul className="memory-list">
                  {(state.memory ?? []).map((m, i) => (
                    <li key={i}>{m}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </section>

      {showMemoir && (
        <Memoir
          scenario={scenario}
          state={state}
          onClose={() => setShowMemoir(false)}
          onViewArt={setLightbox}
        />
      )}
      {lightbox && <Lightbox src={lightbox} onClose={() => setLightbox(null)} />}
      {showShare && (
        <ShareCardModal
          sc={scenario}
          st={state}
          coverUrl={nodeImage(scenario.id, pendingTurn?.summary)}
          onClose={() => setShowShare(false)}
        />
      )}
    </div>
  )
}
