// ══════════════════════════════════════════════
// 飛時限度：首頁與班表頁共用的文字與 HTML
// ══════════════════════════════════════════════
import { FTL_LIMITS, levelOf } from '../utils/ftl.js'
import { fmtHm }               from '../utils/experience.js'

export const FTL_DISCLAIMER = '僅供提醒，以公司系統為準'

export const md = iso => `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}`
const limName = l => `${l.label}上限${l.scope ? `（${l.scope}）` : ''}`
export const limitText = (min, lim) => `${fmtHm(min)} / ${lim.capMin / 60}`

/** 一句話結論：最早接近上限的日子；沒有就給最吃緊的一天 */
export function ftlHeadline(p) {
  const a = p.earliest
  if (a) {
    const when = a.day === p.today ? '今天' : md(a.day)
    const over = a.overDay ? `，${a.overDay === p.today ? '今天' : md(a.overDay)} 超過` : ''
    return {
      level: a.overDay ? 'over' : 'near',
      text: a.level === 'over'
        ? `${when} 超過 ${limName(a.limit)}：${limitText(a.min, a.limit)}`
        : `${when} 接近 ${limName(a.limit)}：${limitText(a.min, a.limit)}${over}`,
    }
  }
  if (!p.hasRoster) return { level: 'none', text: '沒有未來班表，只顯示目前累計' }
  let top = null
  for (const d of p.days) for (const lim of FTL_LIMITS) {
    const r = d.sums[lim.id] / lim.capMin
    if (!top || r > top.r) top = { r, d, lim }
  }
  return {
    level: 'ok',
    text: `到 ${md(p.lastDay)} 都未接近上限；最高 ${md(top.d.day)} ${top.lim.label} ${limitText(top.d.sums[top.lim.id], top.lim)}`,
  }
}

export function ftlHeadlineHtml(p) {
  const h = ftlHeadline(p)
  return `<div class="ftl-head ftl-${h.level}">${h.text}</div>`
}

/** 其餘接近上限的限度（第一筆已在標題） */
export function ftlMoreHtml(p) {
  return p.alerts.slice(1).map(a =>
    `<div class="ftl-more ftl-${a.overDay ? 'over' : 'near'}">${md(a.day)} ${a.level === 'over' ? '超過' : '接近'} ${limName(a.limit)}：${limitText(a.min, a.limit)}${a.overDay && a.level !== 'over' ? `，${md(a.overDay)} 超過` : ''}</div>`).join('')
}

export function ftlNotesHtml(p, rosterAt) {
  const notes = []
  if (p.counts.unlogged) notes.push(`${p.counts.unlogged} 段已飛未登錄，先用班表時間（DHD 請忽略）`)
  if (p.counts.noBlock)  notes.push(`${p.counts.noBlock} 段班表沒有時間，未計入`)
  const src = []
  if (p.lastLogged) src.push(p.logGap ? `<span class="ftl-near">只登錄到 ${md(p.lastLogged)}，可能漏計</span>` : `登錄到 ${md(p.lastLogged)}`)
  if (rosterAt) {
    const t = new Date(rosterAt + 8 * 3600000).toISOString()
    const old = Date.now() - rosterAt > 86400000
    src.push(`<span class="${old ? 'ftl-near' : ''}">班表更新 ${md(t)} ${t.slice(11, 16)}</span>`)
  }
  if (src.length) notes.push(src.join(' · '))
  notes.push(FTL_DISCLAIMER)
  return `<div class="ftl-notes">${notes.join('<br>')}</div>`
}

/** 單日四項累計（班表頁點選日期後顯示） */
export function ftlDayHtml(day) {
  return `
    <div class="ftl-day">
      ${FTL_LIMITS.map(l => `
        <div><span>${l.label}</span><b class="ftl-${levelOf(day.sums[l.id], l)}">${limitText(day.sums[l.id], l)}</b></div>`).join('')}
    </div>`
}
