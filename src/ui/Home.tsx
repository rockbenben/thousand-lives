import { cssVars } from '../utils/cssVars'
import { useRef, useState } from 'react'
import { msg } from './messages'
import { importErrorMessage } from './importError'
import { importScenarioSchema, type Scenario } from '../scenarios/schema'
import { builtinScenarios } from '../scenarios'
import { hasLocalMode } from '../engine/local'
import {
  loadCustomScenarios,
  addCustomScenario,
  loadSave,
  seenEndings,
  loadStats,
} from '../storage'
import { computeAchievements } from '../engine/achievements'
import { achievementConfig } from '../scenarios/achievementConfig'
import { reachableEndingTones } from '../engine/state'
import { covers, coverThumbs } from './covers'
import { GenerateModal } from './GenerateModal'

// 八卦：作为剧本卡角落的星盘点缀，按序轮替
const TRIGRAMS = ['☰', '☱', '☲', '☳', '☴', '☵', '☶', '☷']

export function Home({
  onSelect,
  onContinue,
  onOpenArchive,
}: {
  onSelect: (sc: Scenario) => void
  onContinue: () => void
  onOpenArchive: () => void
}) {
  const [custom, setCustom] = useState<Scenario[]>(loadCustomScenarios)
  const [importError, setImportError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const [save] = useState(loadSave)
  const [showGen, setShowGen] = useState(false)

  // 收集进度（首页露出留存钩子）：累计解锁结局数 / 总数、已得成就数 / 总数
  const endingsTotal = builtinScenarios.reduce((s, sc) => s + reachableEndingTones(sc).length, 0)
  const endingsSeen = builtinScenarios.reduce(
    (s, sc) => s + new Set(seenEndings(sc.id)).size,
    0,
  )
  const achievements = computeAchievements({
    scenarios: builtinScenarios.map((sc) => ({
      id: sc.id,
      seen: new Set(seenEndings(sc.id)).size,
      total: reachableEndingTones(sc).length,
    })),
    stats: loadStats(),
    seenTones: Object.fromEntries(builtinScenarios.map((sc) => [sc.id, seenEndings(sc.id)])),
    achConfig: achievementConfig,
  })
  const achDone = achievements.filter((a) => a.done).length
  // 刻盘只是定性提示：1/388 仅 0.26%（不到 1°），肉眼等于空环；非零时给 1% 的最小可见弧
  const endingsPct = endingsTotal ? (endingsSeen / endingsTotal) * 100 : 0
  const endingsArc = endingsSeen > 0 ? Math.max(endingsPct, 1) : 0
  const achPct = achievements.length ? (achDone / achievements.length) * 100 : 0
  const achArc = achDone > 0 ? Math.max(achPct, 1) : 0

  const onImport = async (file: File) => {
    try {
      const sc = importScenarioSchema.parse(JSON.parse(await file.text()))
      if (builtinScenarios.some((b) => b.id === sc.id)) {
        throw new Error(`剧本 id "${sc.id}" 与内置剧本冲突：请编辑该 JSON 文件，把 id 改成别的名字后重新导入`)
      }
      addCustomScenario(sc)
      setCustom(loadCustomScenarios())
      setImportError('')
    } catch (e) {
      setImportError(`${msg.importFailed}${importErrorMessage(e)}`)
    }
  }

  return (
    <div className="home">
      <div className="hero">
        <div className="home-banner" aria-hidden="true">
          <span className="ring"></span>
          <span className="ticks"></span>
          <span className="ticks fine"></span>
          <span className="inner"></span>
          <span className="orbit"><span className="g">命</span><span className="g o2">缘</span></span>
          <span className="orbit orbit2"><span className="g">劫</span><span className="g o2">道</span></span>
        </div>
        <div className="hero-title">
          <h1 className="logo">千世书<span className="seal" aria-hidden="true">千世</span></h1>
          <span className="hero-div" aria-hidden="true"></span>
          <p className="roman" aria-hidden="true">THOUSAND&nbsp;LIVES</p>
          <p className="tagline">一卷千世，活过千种人生</p>
          <p className="home-hook">落子无悔，步步皆命运</p>
          <p className="home-hint">无需 API Key · 点开即玩</p>
        </div>
      </div>

      <button
        className="collection-strip"
        onClick={onOpenArchive}
        aria-label={`命书阁：已历结局 ${endingsSeen}/${endingsTotal}，成就 ${achDone}/${achievements.length}`}
        title="已历结局按不同收尾累计，死亡也计入；点击打开命书阁"
      >
        <span className="cs-dials">
          <span className="cs-dial-cell">
            <span
              className="cs-dial"
              style={cssVars({ '--pct': `${endingsArc}` })}
              aria-hidden="true"
            >
              <span className="cs-dial-num">{endingsSeen}</span>
            </span>
            <span className="cs-dial-label">
              已历结局<i>/{endingsTotal}</i>
            </span>
          </span>
          <span className="cs-dial-cell">
            <span
              className="cs-dial gold"
              style={cssVars({ '--pct': `${achArc}` })}
              aria-hidden="true"
            >
              <span className="cs-dial-num">{achDone}</span>
            </span>
            <span className="cs-dial-label">
              成就<i>/{achievements.length}</i>
            </span>
          </span>
        </span>
        <span className="cs-go">
          命书阁<i aria-hidden="true">→</i>
        </span>
      </button>

      {save && !save.state.ended && (
        <button className="continue-card" onClick={onContinue}>
          ▶ 继续上次：{save.scenario.title} · 第 {save.state.history.length + 1}{' '}
          {save.scenario.turnUnit}
        </button>
      )}

      <div className="scenario-grid">
        {[...builtinScenarios, ...custom].map((sc, i) => {
          const cover = covers[sc.id]
          // 卡片用方形缩略图：卡片只画 252px，封面要铺满 1440px 的 VN 幕布，
          // 整张封面进卡片等于首屏多下 1.7MB 的看不见的像素
          const cardArt = coverThumbs[sc.id] || cover
          const total = reachableEndingTones(sc).length
          const seen = new Set(seenEndings(sc.id)).size
          const pct = total ? Math.round((seen / total) * 100) : 0
          return (
            <button
              key={sc.id}
              className={`scenario-card ${cover ? 'has-cover' : ''}`}
              onClick={() => onSelect(sc)}
            >
              {/* 用 <img loading="lazy"> 而不是 CSS 背景图：背景图没有懒加载这回事，
                  十张封面会在首屏一次性全下（实测 1.38 MB），而首屏只看得见三张 */}
              {cover && (
                <img
                  className="card-cover"
                  src={cardArt}
                  loading="lazy"
                  decoding="async"
                  alt=""
                  aria-hidden="true"
                />
              )}
              <span className="card-rune" aria-hidden="true">{TRIGRAMS[i % TRIGRAMS.length]}</span>
              {hasLocalMode(sc) && <span className="free-badge">免 Key 可玩</span>}
              {sc.genre && <span className="scenario-genre">{sc.genre}</span>}
              <span className="scenario-title">{sc.title}</span>
              <span className="scenario-intro">{sc.intro}</span>
              {seen > 0 && <span className="card-seen">已历 {seen}/{total} 结局</span>}
              {seen > 0 && (
                <span className="card-meter" aria-hidden="true">
                  <span className="card-meter-fill" style={cssVars({ '--fill': `${pct}%` })} />
                </span>
              )}
            </button>
          )
        })}
        <button className="scenario-card action-card gen-card" onClick={() => setShowGen(true)}>
          <span className="scenario-glyph" aria-hidden="true">拟</span>
          <span className="scenario-title">AI 生成剧本</span>
          <span className="scenario-intro">给一个主题，AI 现编一个带数十至上百支线的全新剧本，加入剧本库（需 API Key）</span>
        </button>
        <button className="scenario-card action-card import-card" onClick={() => fileRef.current?.click()}>
          <span className="scenario-glyph" aria-hidden="true">入</span>
          <span className="scenario-title">导入剧本</span>
          <span className="scenario-intro">选择符合剧本格式的 JSON 文件；字段说明见项目 README 的「剧本格式规范」</span>
        </button>
      </div>

      {importError && <p className="error" role="alert">{importError}</p>}

      {showGen && (
        <GenerateModal
          existingIds={[...builtinScenarios, ...custom].map((s) => s.id)}
          onClose={() => setShowGen(false)}
          onCreated={(sc) => {
            addCustomScenario(sc)
            setCustom(loadCustomScenarios())
            setShowGen(false)
          }}
        />
      )}

      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) void onImport(f)
          e.target.value = ''
        }}
      />

      <footer className="colophon">
        <span className="colophon-rule" aria-hidden="true" />
        <a
          className="colophon-mark"
          href="https://github.com/rockbenben/thousand-lives"
          target="_blank"
          rel="noopener noreferrer"
        >
          <span className="colophon-seal" aria-hidden="true">
            <span>开</span>
            <span>源</span>
          </span>
          <span className="colophon-meta">
            <span className="colophon-invite">在 GitHub 上共撰此书</span>
            <span className="colophon-repo">rockbenben / thousand-lives</span>
          </span>
        </a>
      </footer>
    </div>
  )
}
