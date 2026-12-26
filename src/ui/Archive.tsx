import { cssVars } from '../utils/cssVars'
import { useId, useRef, useState } from 'react'
import { msg } from './messages'
import { loadCollection } from '../collection'
import {
  listSlots,
  deleteSlot,
  parseSaveFile,
  exportSaveString,
  type SaveGame,
  type SaveSlot,
} from '../storage'
import {
  ACH_GROUP_LABELS,
  ACH_GROUP_ORDER,
  type Achievement,
} from '../engine/achievements'
import { hasEndingArt } from './endingArt'
import { downloadText, safeFilename } from './download'
import { endingImage, endingTile } from './endingArt'
import { achievementImage } from './achievementArt'
import { Lightbox } from './Lightbox'
import { Modal } from './Modal'

interface EndingDetail {
  scId: string
  title: string
  tone: string
  turnUnit: string
  epilogue?: string
}


const TABS = ['saves', 'achievements', 'gallery'] as const
type Tab = (typeof TABS)[number]

export function Archive({
  onBack,
  onLoadGame,
}: {
  onBack: () => void
  onLoadGame: (g: SaveGame) => void
}) {
  const [tab, setTab] = useState<Tab>('saves')
  const tabIdPrefix = useId()
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const selectTab = (next: Tab, focus = false) => {
    setTab(next)
    const btn = tabRefs.current[TABS.indexOf(next)]
    if (focus) btn?.focus()
    btn?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  const onTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx = idx
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % TABS.length
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + TABS.length) % TABS.length
    else if (e.key === 'Home') nextIdx = 0
    else if (e.key === 'End') nextIdx = TABS.length - 1
    else return
    e.preventDefault()
    selectTab(TABS[nextIdx], true)
  }
  const [slots, setSlots] = useState<SaveSlot[]>(listSlots)
  const [saveError, setSaveError] = useState('')
  const [detail, setDetail] = useState<EndingDetail | null>(null)
  const [lightbox, setLightbox] = useState<string | null>(null)
  const [badge, setBadge] = useState<{ img: string; name: string; desc: string } | null>(null)
  const saveFileRef = useRef<HTMLInputElement>(null)

  const onImportSave = async (file: File) => {
    try {
      const game = parseSaveFile(await file.text())
      setSaveError('')
      onLoadGame(game)
    } catch (e) {
      setSaveError(`${msg.saveImportFailed}${e instanceof Error ? e.message : String(e)}`)
    }
  }
  const exportSlot = (slot: SaveSlot) =>
    downloadText(
      `千世书-${safeFilename(slot.game.scenario.title)}-${safeFilename(slot.name)}.json`,
      exportSaveString(slot.game),
    )
  const removeSlot = (id: string) => {
    try {
      deleteSlot(id)
      setSlots(listSlots())
      setSaveError('')
    } catch {
      setSaveError('删除失败：浏览器未能更新存档，请重试。')
    }
  }

  const { entries, endingsSeen, endingsTotal, achievements } = loadCollection()
  const unlocked = achievements.filter((a) => a.done).length

  // 单枚勋章：已得→鎏金徽章（可放大）；未得有图→朱砂封印下的剪影；进度类附鎏金进度条
  const renderAch = (a: Achievement) => {
    const img = achievementImage(a.id)
    const pct = a.progress && a.progress.total > 0 ? Math.round((a.progress.cur / a.progress.total) * 100) : 0
    const inner = (
      <>
        {img ? (
          <span
            className={`ach-img${a.done ? '' : ' sealed'}`}
            /* inline-style-ok: 装饰绑定 */
            style={{ backgroundImage: `url(${img})` }}
            aria-hidden="true"
          />
        ) : (
          <span className="ach-icon">{a.done ? a.icon : '🔒'}</span>
        )}
        <span className="ach-text">
          <span className="ach-name">{a.name}</span>
          <span className="ach-desc">{a.desc}</span>
          {!a.done && a.progress && a.progress.cur > 0 && a.progress.total > 1 && (
            <span className="ach-prog">
              <span className="ach-bar" aria-hidden="true">
                <span className="ach-bar-fill" style={cssVars({ '--fill': `${pct}%` })} />
              </span>
              <span className="ach-bar-num">{a.progress.cur}/{a.progress.total}</span>
            </span>
          )}
        </span>
      </>
    )
    return a.done && img ? (
      <button
        key={a.id}
        className="ach done ach-clickable"
        onClick={() => setBadge({ img, name: a.name, desc: a.desc })}
        title={msg.badgeEnlarge}
        aria-label={`查看徽章「${a.name}」`}
      >
        {inner}
      </button>
    ) : (
      <div key={a.id} className={`ach ${a.done ? 'done' : 'locked'}`} title={a.desc}>
        {inner}
      </div>
    )
  }

  return (
    <div className="archive">
      <button className="ghost archive-back" onClick={onBack}>
        ← 返回卷首
      </button>
      <h2 className="archive-title">命书阁</h2>
      <p className="archive-sub">存档 · 成就 · 结局图鉴</p>

      <div className="archive-tabs" role="tablist" aria-label="命书阁分类">
        <button
          type="button"
          role="tab"
          id={`${tabIdPrefix}-saves`}
          ref={(el) => { tabRefs.current[0] = el }}
          aria-selected={tab === 'saves'}
          tabIndex={tab === 'saves' ? 0 : -1}
          onClick={() => selectTab('saves')}
          onKeyDown={(e) => onTabKeyDown(e, 0)}
        >
          存档<span className="tab-num">{slots.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          id={`${tabIdPrefix}-achievements`}
          ref={(el) => { tabRefs.current[1] = el }}
          aria-selected={tab === 'achievements'}
          tabIndex={tab === 'achievements' ? 0 : -1}
          onClick={() => selectTab('achievements')}
          onKeyDown={(e) => onTabKeyDown(e, 1)}
        >
          成就<span className="tab-num">{unlocked}/{achievements.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          id={`${tabIdPrefix}-gallery`}
          ref={(el) => { tabRefs.current[2] = el }}
          aria-selected={tab === 'gallery'}
          tabIndex={tab === 'gallery' ? 0 : -1}
          onClick={() => selectTab('gallery')}
          onKeyDown={(e) => onTabKeyDown(e, 2)}
        >
          结局图鉴<span className="tab-num">{endingsSeen}/{endingsTotal}</span>
        </button>
      </div>

      {tab === 'saves' && (
        <section className="saves" role="tabpanel" aria-labelledby={`${tabIdPrefix}-saves`}>
          <div className="saves-head">
            <span className="saves-title">命途存档</span>
            <button className="ghost" onClick={() => saveFileRef.current?.click()}>
              导入存档文件
            </button>
          </div>
          {saveError && <p className="error" role="alert">{saveError}</p>}
          {slots.length === 0 ? (
            <div className="saves-invite">
              <span className="saves-invite-seal" aria-hidden="true">启</span>
              <p className="saves-invite-text">
                命途尚未落笔。游戏中点「存档」可随时封存进度，稍后从这里继续；也可导入存档文件。
              </p>
              <button className="saves-invite-go" onClick={onBack}>
                去开一段人生 →
              </button>
            </div>
          ) : (
            <ul className="slot-list">
              {slots.map((slot) => (
                <li key={slot.id} className="slot">
                  <button className="slot-load" onClick={() => onLoadGame(slot.game)}>
                    <span className="slot-name">{slot.name}</span>
                    <span className="slot-meta">
                      {slot.game.scenario.title} · 第{' '}
                      {slot.game.state.history.length + (slot.game.state.ended ? 0 : 1)}{' '}
                      {slot.game.scenario.turnUnit}
                      {slot.game.state.ended ? '（已结束）' : ''} ·{' '}
                      {new Date(slot.savedAt).toLocaleString('zh-CN', {
                        month: 'numeric',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </button>
                  <button className="ghost slot-act" onClick={() => exportSlot(slot)}>
                    导出
                  </button>
                  <button
                    className="ghost slot-act"
                    onClick={() => {
                      if (window.confirm(`删除存档「${slot.name}」？`)) removeSlot(slot.id)
                    }}
                  >
                    删除
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {tab === 'achievements' && (
        <section className="achievements" role="tabpanel" aria-labelledby={`${tabIdPrefix}-achievements`}>
          {ACH_GROUP_ORDER.map((g) => {
            const items = achievements.filter((a) => a.group === g)
            if (!items.length) return null
            const got = items.filter((a) => a.done).length
            return (
              <div key={g} className={`ach-group ach-group-${g}`}>
                <div className="ach-group-head">
                  <span className="ach-group-label">{ACH_GROUP_LABELS[g]}</span>
                  <span className="ach-group-rule" aria-hidden="true" />
                  <span className="ach-group-count">
                    {got}<i>/{items.length}</i>
                  </span>
                </div>
                <div className={`ach-grid${g === 'legend' ? ' ach-grid-legend' : ''}`}>
                  {items.map(renderAch)}
                </div>
              </div>
            )
          })}
        </section>
      )}

      {tab === 'gallery' && (
        <section className="gallery" role="tabpanel" aria-labelledby={`${tabIdPrefix}-gallery`}>
          {entries.map(({ scenario: sc, tones, seen }) => {
            const got = seen.length
            const pct = tones.length ? Math.round((got / tones.length) * 100) : 0
            const complete = got >= tones.length && tones.length > 0
            return (
              <div key={sc.id} className={`gal-scene${complete ? ' complete' : ''}`}>
                <div className="gal-scene-head">
                  <span className="gal-scene-name">
                    {sc.title}
                  </span>
                  <span className="gal-bar" aria-hidden="true">
                    {pct > 0 && <span className="gal-bar-fill" style={cssVars({ '--fill': `${pct}%` })} />}
                  </span>
                  <span className="gal-scene-count">
                    {complete && <span className="gal-seal-done" aria-hidden="true">圆满</span>}
                    {got}<i>/{tones.length}</i>
                  </span>
                </div>
                <div className="gal-grid">
                  {tones.map((t, i) => {
                    if (!seen.includes(t)) {
                      return (
                        <div key={i} className="gal-tile locked" aria-label="尚未解锁的结局">
                          <span className="gal-tile-seal-mark" aria-hidden="true">封</span>
                        </div>
                      )
                    }
                    // 图鉴格子是 105×140 的小框：同样用中央竖幅缩略图，
                    // 不要为了一格 105px 去下载 2528px 的原图
                    const art = endingTile(sc.id, t)
                    const own = hasEndingArt(sc.id, t)
                    return (
                      <button
                        key={i}
                        className={`gal-tile seen${own ? '' : ' nocover'}`}
                        style={art ? { backgroundImage: `url(${art})` } : undefined}
                        onClick={() =>
                          setDetail({
                            scId: sc.id,
                            title: sc.title,
                            tone: t,
                            turnUnit: sc.turnUnit,
                            epilogue: sc.endings.find((e) => e.tone === t)?.epilogue,
                          })
                        }
                        title={t}
                      >
                        <span className="gal-tile-veil" aria-hidden="true" />
                        <span className="gal-tile-tone">{t}</span>
                        <span className="gal-tile-seal" aria-hidden="true">終</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </section>
      )}

      {detail && (
        <EndingDetailModal
          detail={detail}
          onClose={() => setDetail(null)}
          onViewArt={setLightbox}
        />
      )}
      {badge && <BadgeModal badge={badge} onClose={() => setBadge(null)} />}
      {lightbox && <Lightbox src={lightbox} onClose={() => setLightbox(null)} />}

      <input
        ref={saveFileRef}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) void onImportSave(f)
          e.target.value = ''
        }}
      />
    </div>
  )
}

function EndingDetailModal({
  detail,
  onClose,
  onViewArt,
}: {
  detail: EndingDetail
  onClose: () => void
  onViewArt: (src: string) => void
}) {
  const art = endingImage(detail.scId, detail.tone)
  return (
    <Modal className="ending-detail" label={`结局 · ${detail.tone}`} onClose={onClose}>
      <button className="ghost ed-close" onClick={onClose} aria-label="关闭结局详情">✕</button>
      {art ? (
        <button
          className="ed-art"
          /* inline-style-ok: 装饰绑定 */
          style={{ backgroundImage: `url(${art})` }}
          onClick={() => onViewArt(art)}
          title={msg.clickToEnlarge}
          aria-label={msg.viewLargeImage}
        >
          <span className="storycard-zoom" aria-hidden="true">⤢</span>
        </button>
      ) : null}
      <div className="ed-body">
        <span className="ed-scene">{detail.title}</span>
        <h3 className="ed-tone">{detail.tone}</h3>
        {detail.epilogue ? (
          <p className="ed-epilogue">{detail.epilogue}</p>
        ) : (
          <p className="ed-epilogue muted">此结局的尾声唯有亲历方知，再走一遭吧。</p>
        )}
      </div>
    </Modal>
  )
}

function BadgeModal({
  badge,
  onClose,
}: {
  badge: { img: string; name: string; desc: string }
  onClose: () => void
}) {
  return (
    <Modal className="badge-show" label={`徽章 · ${badge.name}`} onClose={onClose}>
      <span
        className="badge-show-img"
        /* inline-style-ok: 装饰绑定 */
        style={{ backgroundImage: `url(${badge.img})` }}
        aria-hidden="true"
      />
      <h3 className="badge-show-name">{badge.name}</h3>
      <p className="badge-show-desc">{badge.desc}</p>
      <button className="ghost" onClick={onClose}>关闭</button>
    </Modal>
  )
}
