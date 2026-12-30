// ══════════════════════════════════════════════
// 飛時限度預測（純函式，不碰 DOM / 網路）
// 已飛紀錄 + 班表 → 逐日 7／30／90 天與 12 個月累計
// ══════════════════════════════════════════════
//
// 上限出處：STARLUX FOM R19-TR01，4.7.5（p.4-14／4-15，REF CAR 07-02A）
//   "Flight time of any pilot shall not exceed 120 hours in 30 consecutive days,
//    300 hours in 90 consecutive days, and 1000 hours in 12 consecutive months."
//   表格 "Maximum Flight Time in 7 Consecutive Days"：Single Flight Crew 32、
//   Multiple / Double Flight Crew N/A。
//   Single Flight Crew 的定義是 2 位飛行員（FOM 2.1），不是單人駕駛。
// 飛時定義：飛機為起飛開始移動，到航班結束停妥（FOM 2.1）＝ blockTime，不是 flightTime。
//
// FOM 沒寫明、本模組自行採用的口徑（未確認，與公司系統可能差一段航班）：
//   - 「日」以台灣時間切分，整段航班計入離場日。
//   - 班表無法分辨 DHD，JX 班號一律計入，這部分只會高估。
//   - 班表沒有組員人數，7 天上限一律計算，提醒時註明只適用 2 人派遣。
//   - 班表涵蓋不到、又沒登錄的航班無從得知，會低估；以 logGap 標示。

import { getAirportCoords } from '../data/airports.js'

export const FTL_LIMITS = [
  { id: 'd7',  label: '7 天',     days: 7,    capMin: 32 * 60, scope: '2 人派遣' },
  { id: 'd30', label: '30 天',    days: 30,   capMin: 120 * 60 },
  { id: 'd90', label: '90 天',    days: 90,   capMin: 300 * 60 },
  { id: 'm12', label: '12 個月',  months: 12, capMin: 1000 * 60 },
]

/** 達上限幾成算「接近」（提醒用門檻，非 FOM 規定） */
export const NEAR_RATIO = 0.9

export const FTD_REGS = new Set(['T12-FTD-01', 'T12-FTD-02'])

/** 模擬機紀錄（不是飛時） */
export const isSimulator = f =>
  FTD_REGS.has(f.registration) || /FTD|FFS|SIM/i.test(f.aircraftType || '')

const DAY_MS    = 86400000
const TAIPEI_MS = 8 * 3600000

// ── 日期（一律用 'YYYY-MM-DD' 字串）────────────

const isoOf = ms => new Date(ms).toISOString().slice(0, 10)

function dayMs(iso) {
  const [y, m, d] = iso.split('-').map(Number)
  return Date.UTC(y, m - 1, d)
}

export function addDays(iso, n) {
  return isoOf(dayMs(iso) + n * DAY_MS)
}

export function taipeiDay(ms) {
  return isoOf(ms + TAIPEI_MS)
}

/** 往前 n 個月；目標月沒有該日時取月底 */
function subMonths(iso, n) {
  const [y, m, d] = iso.split('-').map(Number)
  const last = new Date(Date.UTC(y, m - n, 0)).getUTCDate()
  return isoOf(Date.UTC(y, m - 1 - n, Math.min(d, last)))
}

/** 以 endDay 為最後一天（含）的視窗起始日 */
export function windowStart(limit, endDay) {
  return limit.months
    ? addDays(subMonths(endDay, limit.months), 1)
    : addDays(endDay, 1 - limit.days)
}

function toIso(s) {
  const v = String(s || '').replace(/-/g, '')
  return /^\d{8}$/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6)}` : ''
}

function hmMin(s) {
  const v = String(s || '').replace(/\D/g, '')
  if (!/^\d{3,4}$/.test(v)) return null
  const min = parseInt(v.slice(0, -2), 10) * 60 + parseInt(v.slice(-2), 10)
  return min < 1440 ? min : null
}

const fnKey = fn => String(fn || '').toUpperCase().replace(/\s/g, '').replace(/^JX/, '').replace(/^0+(?=\d)/, '')
const apt   = s => String(s || '').toUpperCase()

// ── 正規化 ────────────────────────────────────

/** 飛行紀錄 → 分錄。紀錄的 date／outTime 是 UTC。 */
export function flightEntry(f) {
  const date = toIso(f.date)
  const out  = hmMin(f.outTime || f.offTime)
  const duty = toIso(f.rosterDate)
  let day = duty || date
  if (date && out != null) {
    let ms = dayMs(date) + out * 60000
    // date 依表定時間決定。表定在 00Z 前後、實際提早或延後跨過 00Z 時，date 會差一天。
    // 只校正 UTC+7～+9 的離場地；更遠的時區，當地日期本來就可能與台灣不同，照 UTC 換算即可。
    const lon = getAirportCoords(apt(f.from))?.[1]
    if (duty && lon != null && Math.abs(Math.round(lon / 15) - 8) <= 1) {
      const d = taipeiDay(ms)
      if (out >= 23 * 60 && d === addDays(duty, 1))  ms -= DAY_MS
      if (out < 60       && d === addDays(duty, -1)) ms += DAY_MS
    }
    day = taipeiDay(ms)
  }
  return {
    day,
    min: Number(f.blockTime) || 0,
    fn: fnKey(f.flightNumber), from: apt(f.from), to: apt(f.to),
    source: 'logged',
  }
}

/** 表定離場時間（epoch ms）；班表沒有時間則為 null */
export function legDepMs(lg, day) {
  // std_local 是當地時間；有 std_utc 就換回真正的 UTC，沒有則依既有慣例視為 UTC+8
  const localDay = toIso(day)
  const local = hmMin(lg.std_local)
  const utc   = hmMin(lg.std_utc)
  if (!localDay || local == null) return null
  let offset = utc != null ? local - utc : 480
  if (offset <= -720) offset += 1440
  if (offset > 840)   offset -= 1440
  return dayMs(localDay) + (local - offset) * 60000
}

/** 班表 pairings → 航段分錄（去重；高鐵與他航班號不是本人飛時，排除） */
export function rosterEntries(pairings) {
  const seen = new Set()
  const out  = []
  for (const p of Array.isArray(pairings) ? pairings : []) {
    for (const lg of p.legs || []) {
      if (!/^JX\s?\d/i.test(lg.flightNumber || '')) continue
      const localDay = toIso(lg.tripDate) || toIso(p.date)
      if (!localDay) continue

      const depMs = legDepMs(lg, localDay)
      const entry = {
        day: depMs != null ? taipeiDay(depMs) : localDay,
        depMs,
        min: Number(lg.blockTime) || 0,
        flightNumber: lg.flightNumber,
        fn: fnKey(lg.flightNumber), from: apt(lg.dep), to: apt(lg.dest),
        source: 'roster',
        // 供補登時帶入新增頁
        rosterDate: localDay, stdLocal: String(lg.std_local || '').replace(':', ''),
        activityId: lg.activityId || p.activityId || '',
      }
      const key = [entry.day, entry.fn, entry.from, entry.to].join('|')
      if (seen.has(key)) continue
      seen.add(key)
      out.push(entry)
    }
  }
  return out
}

/**
 * 找出班表中尚未登錄的航段。
 * 只認同一天：差一天無法分辨是日期誤差還是另一班，寧可列為未登錄而高估。
 * 未離場的航段不可能已登錄，不參與配對，避免同班號的前一天紀錄誤把明天的班消掉。
 */
export function unloggedLegs(logged, legs, nowMs) {
  const today    = taipeiDay(nowMs)
  const departed = l => (l.depMs != null ? l.depMs <= nowMs : l.day <= today)
  const used     = new Set()
  const matched  = new Set()
  const passes = [
    (l, f) => f.from === l.from && f.to === l.to && f.day === l.day,
    (l, f) => f.day === l.day,   // 轉降或起訖站未填
  ]
  for (const ok of passes) {
    for (const l of legs) {
      if (matched.has(l) || !departed(l)) continue
      const hit = logged.find(f => !used.has(f) && f.day && f.fn === l.fn && ok(l, f))
      if (hit) { used.add(hit); matched.add(l) }
    }
  }
  return legs.filter(l => !matched.has(l)).map(l => ({ ...l, departed: departed(l) }))
}

// ── 預測 ──────────────────────────────────────

/**
 * @param {object[]} flights   Logbook 紀錄
 * @param {object[]} pairings  班表服務回傳的 pairings（可為 null）
 * @param {number}   nowMs
 * @returns {{ today, lastDay, days, alerts, earliest, lastLogged, logGap, hasRoster, counts }}
 *   days[]   今天到班表最後一天，每天 { day, legs, sums:{d7,d30,d90,m12}, level }
 *   alerts[] 每個限度第一次接近／超過的日子
 */
export function projectFtl({ flights = [], pairings = null, nowMs = Date.now() }) {
  const today  = taipeiDay(nowMs)
  const logged = flights
    .filter(f => !isSimulator(f))
    .map(flightEntry)
    .filter(e => e.day)
  const legs   = rosterEntries(pairings)
  const open   = unloggedLegs(logged, legs, nowMs)

  const byDay = new Map()
  for (const e of [...logged, ...open]) byDay.set(e.day, (byDay.get(e.day) || 0) + e.min)
  const sorted = [...byDay].sort((a, b) => (a[0] < b[0] ? -1 : 1))

  // 最後登錄日到班表起點（沒有班表則到今天）空白超過一週，可能有航班沒算到
  const lastLogged = logged.reduce((m, e) => (e.day > m ? e.day : m), '')
  const firstLeg   = legs.reduce((m, l) => (l.day < m ? l.day : m), today)
  const logGap     = !lastLogged || lastLogged < addDays(firstLeg, -7)

  const lastDay = legs.reduce((m, l) => (l.day > m ? l.day : m), today)
  const days = []
  for (let day = today; day <= lastDay; day = addDays(day, 1)) {
    const sums = {}
    let level = 'ok'
    for (const lim of FTL_LIMITS) {
      const start = windowStart(lim, day)
      let sum = 0
      for (const [d, min] of sorted) if (d >= start && d <= day) sum += min
      sums[lim.id] = sum
      const lv = levelOf(sum, lim)
      if (lv === 'over' || (lv === 'near' && level === 'ok')) level = lv
    }
    days.push({ day, legs: open.filter(l => l.day === day), sums, level })
  }

  const alerts = []
  for (const lim of FTL_LIMITS) {
    const near = days.find(d => levelOf(d.sums[lim.id], lim) !== 'ok')
    if (!near) continue
    const over = days.find(d => levelOf(d.sums[lim.id], lim) === 'over')
    alerts.push({
      limit: lim, day: near.day, min: near.sums[lim.id],
      level: levelOf(near.sums[lim.id], lim),
      overDay: over?.day ?? null, overMin: over?.sums[lim.id] ?? null,
    })
  }
  alerts.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))

  return {
    today, lastDay, days, alerts,
    earliest: alerts[0] || null,
    lastLogged, logGap,
    hasRoster: legs.some(l => l.day >= today),
    counts: {
      planned:  open.filter(l => !l.departed).length,
      unlogged: open.filter(l => l.departed).length,
      noBlock:  open.filter(l => !l.min).length,
    },
  }
}

export function levelOf(min, limit) {
  if (min > limit.capMin) return 'over'
  return min >= limit.capMin * NEAR_RATIO ? 'near' : 'ok'
}
