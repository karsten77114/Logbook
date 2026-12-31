// ══════════════════════════════════════════════
// 待確認航班：已落地未登錄的航段，以及由航跡推算 OUT/OFF/ON/IN（純函式）
// ══════════════════════════════════════════════
// 推算值只用來預填表單，必須由使用者核對後按 SAVE 才會寫入。
// 參數以 2026-05～11 的真實紀錄校正，回測方法見 tools/backtest_track_times.mjs。
import { getAirportCoords } from '../data/airports.js'
import { flightEntry, rosterEntries, unloggedLegs, addDays, taipeiDay, isSimulator } from './ftl.js'

export const PENDING_DAYS = 14
const MIN = 60
const NEAR_KM = 15          // 真實航跡起訖點都在機場 2.5 km 內
const WRONG_KM = 150        // 地面起點差這麼遠 → 是別的航班
const IN_LAG_SEC = 240      // 航跡在停妥前就結束，比實際 IN 早約 3–4 分鐘
const EARLY_SEC = 3 * 3600  // 相對表定的合理離地範圍；每日同班號相隔 24 小時，不會混淆
const LATE_SEC  = 14 * 3600

function km(p, c) {
  return Math.hypot((p.la - c[0]) * 111.32, (p.lo - c[1]) * 111.32 * Math.cos(c[0] * Math.PI / 180))
}

const sortTrack = track => (track || [])
  .filter(p => Number.isFinite(p?.t) && Number.isFinite(p.la) && Number.isFinite(p.lo))
  .sort((a, b) => a.t - b.t)

/**
 * 這是別班的航跡：從別的機場地面出發。
 * 終點不符可能是轉降，只有空中段可能是訊號不全，都不判定。
 */
export function isWrongTrack(track, from) {
  const t = sortTrack(track)
  const a = getAirportCoords(from)
  return Boolean(t.length && a) && !(t[0].a > 0) && km(t[0], a) > WRONG_KM
}

const hm = sec => new Date(Math.floor(sec / MIN) * MIN * 1000).toISOString().slice(11, 16)

/**
 * 由航跡推算四個時間（UTC HH:MM）。判斷不了的欄位為空字串，不猜。
 * @param {Array}  track  [{t,la,lo,a,s}]
 * @param {number} depMs  表定離場時間；沒有就無法確認是哪一天的班，一律不推算
 * @returns {null|{outTime,offTime,onTime,inTime}} null = 航跡不屬於這班或不可用
 */
export function timesFromTrack(track, { from, to, depMs }) {
  const t = sortTrack(track)
  const a = getAirportCoords(from), b = getAirportCoords(to)
  if (!a || !b || !Number.isFinite(depMs) || isWrongTrack(t, from)) return null

  const first = t.findIndex(p => p.a > 0)
  if (first < 0) return null
  let last = t.length - 1
  while (!(t[last].a > 0)) last--

  const off = t[first].t, on = t[last].t
  const late = off - depMs / 1000
  if (late < -EARLY_SEC || late > LATE_SEC) return null

  // 地面點也要在機場附近；少了地面段就以第一個／最後一個空中點判斷
  const res = { outTime: '', offTime: '', onTime: '', inTime: '' }
  const ground = first > 0 && km(t[first - 1], a) <= NEAR_KM
  const landed = last < t.length - 1 && km(t[last + 1], b) <= NEAR_KM
  if (ground) res.offTime = hm(off)
  if (landed) res.onTime = hm(on)
  if (!ground && !landed) return null

  if (ground) {
    // 地面段中斷超過 15 分鐘，前面是上一班或過夜停放的訊號
    let s = 0
    for (let i = 1; i < first; i++) if (t[i].t - t[i - 1].t > 15 * MIN) s = i
    const taxi = off - t[s].t
    if (km(t[s], a) <= NEAR_KM && taxi >= 3 * MIN && taxi <= 120 * MIN) res.outTime = hm(t[s].t)
  }
  if (landed) {
    // 地面段中斷超過 15 分鐘，後面是下一班的訊號
    let e = last + 1
    while (e + 1 < t.length && t[e + 1].t - t[e].t <= 15 * MIN) e++
    const taxi = t[e].t - on
    // 最後一點還在滑行（≥10 kt）代表訊號提早中斷
    if (km(t[e], b) <= NEAR_KM && (t[e].s || 0) < 10 && taxi <= 90 * MIN) res.inTime = hm(t[e].t + IN_LAG_SEC)
  }
  return res
}

export const utcDay = ms => new Date(ms).toISOString().slice(0, 10)

/** 實際時刻（UTC HH:MM）落在哪個 UTC 日期：取表定前 3 小時到後 21 小時之間的那一天 */
export function utcDateNear(depMs, hhmm) {
  const v = String(hhmm || '').replace(':', '').padStart(4, '0')
  if (!Number.isFinite(depMs) || !hhmm || !/^([01]\d|2[0-3])[0-5]\d$/.test(v)) return ''
  const from = depMs - EARLY_SEC * 1000
  let ms = Date.parse(`${utcDay(from)}T${v.slice(0, 2)}:${v.slice(2)}:00Z`)
  if (ms < from) ms += 86400000
  return utcDay(ms)
}

/**
 * 起飛（OFF）那一刻的 UTC 日期。紀錄的 date 一律是 OUT 那天，
 * 午夜前後推、午夜後起飛時起飛日是隔天；只給查航跡用，不可寫回 date。
 */
export function offUtcDate(f) {
  const min = t => { const v = String(t || '').replace(':', ''); return /^\d{3,4}$/.test(v) ? Number(v.slice(0, -2)) * 60 + Number(v.slice(-2)) : null }
  const out = min(f.outTime), off = min(f.offTime)
  if (!f.date || out == null || off == null || out - off <= 12 * 60) return f.date
  return utcDay(Date.parse(`${f.date}T00:00:00Z`) + 86400000)
}

/**
 * 編輯航班後的 UTC 日期（以 OUT 為準，沒有 OUT 才看 OFF）：使用者改了日期就照用；時間沒動就不動日期；
 * 只改時間時，取離原本時刻最近的那一天（不假設出發地在 UTC+8）。原本沒有時間可比也不動日期。
 */
export function dateAfterEdit(old, next) {
  if (next.date !== old.date) return next.date
  const time = f => String(f.outTime || f.offTime || '').replace(':', '').padStart(4, '0')
  const was = time(old), now = time(next)
  if (was === now) return old.date
  const at = (day, t) => Date.parse(`${day}T${t.slice(0, 2)}:${t.slice(2)}:00Z`)
  const from = (old.outTime || old.offTime) ? at(old.date, was) : NaN
  const same = at(old.date, now)
  if (!Number.isFinite(from) || !Number.isFinite(same)) return old.date
  const day = [same - 86400000, same, same + 86400000]
    .sort((a, b) => Math.abs(a - from) - Math.abs(b - from))[0]
  return utcDay(day)
}

/** 已過表定到達時間、尚未登錄的航段，新到舊 */
export function pendingLegs({ flights = [], pairings = null, nowMs = Date.now(), days = PENDING_DAYS, dismissed = [] }) {
  const logged = flights.filter(f => !isSimulator(f)).map(flightEntry).filter(e => e.day)
  const since  = addDays(taipeiDay(nowMs), -days)
  const skip   = new Set(dismissed)
  return unloggedLegs(logged, rosterEntries(pairings), nowMs)
    .filter(l => l.depMs != null && l.min > 0 && l.depMs + l.min * 60000 <= nowMs && l.day >= since)
    .map(l => ({ ...l, key: legKey(l) }))
    .filter(l => !skip.has(l.key))
    .sort((x, y) => y.depMs - x.depMs)
}

export const legKey = l => [l.day, l.fn, l.from, l.to].join('_')

/** 開啟新增頁並帶入班表資料 */
export function addFlightPath(l) {
  const q = new URLSearchParams({
    fn: l.flightNumber, date: l.rosterDate, from: l.from, to: l.to,
    std: l.stdLocal, block: String(l.min), act: l.activityId || '', dep: String(l.depMs),
  })
  return `add?${q}`
}
