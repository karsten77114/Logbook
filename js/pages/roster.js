// ══════════════════════════════════════════════
// Roster Page — PegaSys 月曆版 (v52)
// ══════════════════════════════════════════════
import { getDoc, setDoc, doc, collection, query, where, getDocs,
         serverTimestamp, deleteField, runTransaction } from 'firebase/firestore'
import { getFirestore }          from 'firebase/firestore'
import { currentUser, getFirebaseApp } from '../auth.js'
import { state }                 from '../state.js'
import { navigate, showToast }   from '../app.js'
import { navIcon }               from '../ui/nav-icons.js'
import { getFlightsSince }       from '../db.js'
import { projectFtl, addDays, taipeiDay } from '../utils/ftl.js'
import { ftlHeadlineHtml, ftlMoreHtml, ftlNotesHtml,
         ftlDayHtml }            from '../ui/ftl-card.js'

export const WORKER_URL  = 'https://jx-briefing.karsten77114.workers.dev'
// PegaSys roster 抓取改打獨立服務（Render，全新可丟棄 IP，繞過 Worker IP 封鎖）。
// 其餘 Worker 端點（機號/機場查詢等，未被封）仍用 WORKER_URL。
const ROSTER_SERVICE_URL = 'https://pegasys-fetch.onrender.com'
const KB_URL      = 'https://karsten77114.github.io/Kneeboard/'
const MONTHS      = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC']
const WDAYS       = ['日','一','二','三','四','五','六']
const STYLE_ID    = 'roster-cal-v3'
const ROSTER_TIMEOUT_MS = 70000   // Render 免費方案冷啟動偶爾超過 45s
const ROSTER_RETRY_MS   = 1200

// ── Roster 快取（localStorage）────────────────
const _RC_KEY = 'lb_roster_v1'
const _RC_TTL = 45 * 60 * 1000  // 45 分鐘
const _ENRICH_KEY = 'lb_add_enrich_v1'
const _ENRICH_TTL = 24 * 60 * 60 * 1000
const _ENRICH_PENDING_TTL = 5 * 60 * 1000
const _ENRICH_MAX_LEGS = 4

function _rcGet(uid) {
  try {
    const c = JSON.parse(localStorage.getItem(_RC_KEY) || 'null')
    if (!c || c.uid !== uid || Date.now() - c.t > _RC_TTL) return null
    return c.pairings
  } catch { return null }
}

// last-good 讀取：忽略 TTL，只要 uid 相符就回傳（抓取失敗時的離線回退用）
function _rcGetStale(uid) {
  try {
    const c = JSON.parse(localStorage.getItem(_RC_KEY) || 'null')
    if (!c || c.uid !== uid) return null
    return c.pairings
  } catch { return null }
}

/** 給飛時預測用：最後一次成功的班表與抓取時間（不論新舊） */
export function getCachedRoster(uid) {
  try {
    const c = JSON.parse(localStorage.getItem(_RC_KEY) || 'null')
    return c && c.uid === uid && Array.isArray(c.pairings) ? { pairings: c.pairings, t: c.t } : null
  } catch { return null }
}

function _rcSet(uid, pairings) {
  try {
    localStorage.setItem(_RC_KEY, JSON.stringify({ uid, pairings, t: Date.now() }))
  } catch {}
}

function _enrichLoad(uid) {
  try {
    const c = JSON.parse(localStorage.getItem(_ENRICH_KEY) || 'null')
    if (!c || c.uid !== uid) return { uid, items: {} }
    return { uid, items: c.items || {} }
  } catch {
    return { uid, items: {} }
  }
}

function _enrichSave(uid, cache) {
  try {
    localStorage.setItem(_ENRICH_KEY, JSON.stringify({ uid, items: cache.items || {} }))
  } catch {}
}

function _legEnrichKey(leg) {
  const fn = leg.flightNumber || ''
  const date = leg.dateDs || (leg.rosterDate || leg.dateIso || '').replace(/-/g, '')
  return [date, fn, leg.from, leg.to, leg.activityId || ''].join('|')
}

export function getCachedAddFlightData(uid, enrichKey) {
  if (!uid || !enrichKey) return null
  const entry = _enrichLoad(uid).items?.[enrichKey]
  if (!entry || Date.now() - entry.t > _ENRICH_TTL) return null
  return entry
}

/** 靜默暖機：App 開啟 / 回前台時呼叫，確保快取是新鮮的 */
export async function warmRosterCache(uid) {
  if (_rcGet(uid)) return            // 快取還新鮮，不重抓
  const creds = await getPegasysCreds(uid).catch(() => null)
  if (!creds?.employeeId || !creds?.password) return
  try {
    await warmRosterService().catch(() => {})
    const r = await fetchRoster(creds.employeeId, creds.password)
    if (r.pairings?.length) _rcSet(uid, r.pairings)
  } catch {}                         // 靜默失敗，不影響主流程
}

let _rosterWarmupPromise = null
export function warmRosterService() {
  if (_rosterWarmupPromise) return _rosterWarmupPromise
  _rosterWarmupPromise = (async () => {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), ROSTER_TIMEOUT_MS)
    try {
      await fetch(`${ROSTER_SERVICE_URL}/health`, {
        cache: 'no-store',
        signal: ctrl.signal,
      })
    } finally {
      clearTimeout(timer)
    }
  })()
  _rosterWarmupPromise.finally(() => { _rosterWarmupPromise = null }).catch(() => {})
  return _rosterWarmupPromise
}

// ── CSS 注入（版本號防重複）─────────────────────
function _injectStyles() {
  document.getElementById('roster-cal-v1')?.remove()  // 清除舊版
  document.getElementById('roster-cal-v2')?.remove()  // 清除舊版
  if (document.getElementById(STYLE_ID)) return
  const s = document.createElement('style')
  s.id = STYLE_ID
  s.textContent = `
    .cal-day {
      display:flex; flex-direction:column; align-items:center;
      padding:3px 1px; min-height:50px; border-radius:7px;
      box-sizing:border-box;
    }
    .cal-day.cal-duty { cursor:pointer; }
    .cal-day.cal-selected { background:rgba(160,104,24,.10); }
    .cal-day-num {
      font-size:14px; line-height:26px; width:26px; height:26px;
      text-align:center; border-radius:50%; flex-shrink:0;
    }
    .cal-today .cal-day-num {
      background:var(--color-primary,#60a5fa);
      color:#000; font-weight:700;
    }
    .cal-fn {
      font-size:9px; font-weight:700; line-height:1.3;
      text-align:center; word-break:keep-all;
    }
    .cal-fn-future   { color:var(--accent,#a06818); }
    .cal-fn-logged   { color:var(--green,#1a7838); }
    .cal-fn-unlogged { color:var(--amber,#b85808); }
    .cal-fn-old      { color:var(--text-faint,#9a7858); }
    .cal-dot {
      width:5px; height:5px; border-radius:50%;
      background:var(--color-primary,#60a5fa); margin-top:3px;
    }
    .roster-update-bar {
      height:32px; line-height:32px; text-align:center;
      font-size:12px; color:var(--color-text-secondary);
      background:var(--bg-card,var(--color-surface));
      border-radius:8px; margin-bottom:8px;
    }
  `
  document.head.appendChild(s)
}

// ── Firestore helpers ─────────────────────────
function db() { return getFirestore(getFirebaseApp()) }

async function getPegasysCreds(uid) {
  try {
    const snap = await getDoc(doc(db(), 'users', uid, 'meta', 'pegasys'))
    return snap.exists() ? snap.data() : null
  } catch { return null }
}
async function savePegasysCreds(uid, employeeId, password) {
  const data = { employeeId, password }
  // 僅在使用者已 opt-in（meta/pegasys.calendarSync === true）時，同文件記錄待同步 revision
  // （server timestamp；之後以 epoch millis 作為 revision）。
  const existing = await getPegasysCreds(uid)
  if (existing?.calendarSync === true) data.calendarPendingRevision = serverTimestamp()
  await setDoc(doc(db(), 'users', uid, 'meta', 'pegasys'), data, { merge: true })
}
async function clearPegasysCreds(uid) {
  // merge：保留 calendarSync opt-in 設定，只清帳密與待同步標記
  await setDoc(doc(db(), 'users', uid, 'meta', 'pegasys'),
    { employeeId: null, password: null, calendarPendingRevision: deleteField() }, { merge: true })
}

// ── roster-calendar Worker 轉送（opt-in）──────────
const CALENDAR_CRED_URL = 'https://roster-calendar.karsten77114.workers.dev/credentials'
const CALENDAR_TIMEOUT_MS = 15000
let _calendarForwarding = false

// 以 Firestore 內的 pending revision 轉送最新帳密；失敗保留 pending，下次開 Roster 重試。
// 不記錄帳密；任何錯誤都靜默，不影響原本儲存/登入流程。
async function forwardCalendarCreds(uid) {
  if (_calendarForwarding) return
  _calendarForwarding = true
  try {
    const ref  = doc(db(), 'users', uid, 'meta', 'pegasys')
    const snap = await getDoc(ref)
    const data = snap.exists() ? snap.data() : null
    if (data?.calendarSync !== true) return
    const revision = data.calendarPendingRevision?.toMillis?.()
    if (!revision || !data.employeeId || !data.password) return

    const user = currentUser()
    if (!user || user.uid !== uid) return
    const token = await user.getIdToken()

    const ctrl  = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), CALENDAR_TIMEOUT_MS)
    let resp
    try {
      resp = await fetch(CALENDAR_CRED_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify({ employeeId: String(data.employeeId), password: data.password, revision }),
        cache: 'no-store',
        redirect: 'error',
        signal: ctrl.signal,
      })
    } finally {
      clearTimeout(timer)
    }
    if (!resp.ok) return

    // 僅在 revision 仍相同時清除 pending（期間若又更新帳密則保留新的 pending）
    await runTransaction(db(), async tx => {
      const cur = await tx.get(ref)
      if (cur.data()?.calendarPendingRevision?.toMillis?.() === revision) {
        tx.update(ref, { calendarPendingRevision: deleteField() })
      }
    })
  } catch {
    // 靜默：離線 / 逾時 / 轉址 / 失敗皆保留 pending 待重試
  } finally {
    _calendarForwarding = false
  }
}

// ── Helpers ───────────────────────────────────
function todayStr() {
  const n = new Date()
  return `${n.getFullYear()}${String(n.getMonth()+1).padStart(2,'0')}${String(n.getDate()).padStart(2,'0')}`
}
function blockStr(min) {
  if (!min) return ''
  return `${Math.floor(min/60)}h${String(min%60).padStart(2,'0')}m`
}
// "20260524" → "2026-05-24"
function _dsToIso(ds) {
  return `${ds.slice(0,4)}-${ds.slice(4,6)}-${ds.slice(6,8)}`
}
// "06:55" → "0655"  （add.js 的 std/sta 參數不含冒號）
function _hhmm(s) { return (s || '').replace(':', '') }
// n 天前的 YYYYMMDD 字串
function _daysAgo(n) {
  const d = new Date(); d.setDate(d.getDate() - n)
  return `${d.getFullYear()}${String(d.getMonth()+1).padStart(2,'0')}${String(d.getDate()).padStart(2,'0')}`
}
// n 天後的 YYYYMMDD 字串
function _daysAhead(n) {
  const d = new Date(); d.setDate(d.getDate() + n)
  return `${d.getFullYear()}${String(d.getMonth()+1).padStart(2,'0')}${String(d.getDate()).padStart(2,'0')}`
}
function _addDaysDs(ds, n) {
  const d = new Date(Date.UTC(
    parseInt(ds.slice(0, 4), 10),
    parseInt(ds.slice(4, 6), 10) - 1,
    parseInt(ds.slice(6, 8), 10) + n
  ))
  return d.toISOString().slice(0, 10).replace(/-/g, '')
}
function _toDs(s) {
  return (s || '').replace(/-/g, '')
}
function _hmToMin(s) {
  const v = String(s || '').replace(/\D/g, '')
  if (!/^\d{3,4}$/.test(v)) return null
  const hh = parseInt(v.length === 4 ? v.slice(0, 2) : v.slice(0, 1), 10)
  const mm = parseInt(v.slice(-2), 10)
  return hh * 60 + mm
}
function _nowLocalMin() {
  const hhmm = new Date(Date.now() + 8 * 3600000).toISOString().slice(11, 16)
  return _hmToMin(hhmm)
}
function _isRosterLegTrackableOnDate(leg, rosterDs, today = todayStr(), nowMin = _nowLocalMin()) {
  if (rosterDs < today) return true
  if (rosterDs > today) return false
  const depMin = _hmToMin(leg?.std_local || leg?.stdLocal)
  if (depMin == null || nowMin == null) return true
  return nowMin >= depMin
}
function _loggedKeysForFlight(f) {
  const fn = (f.flightNumber || '').replace(/^JX/i, '')
  const dateKey = _toDs(f.date)
  if (!dateKey || !fn) return []

  const route = `${(f.from || '').toUpperCase()}_${(f.to || '').toUpperCase()}`
  const routeOk = route !== '_'
  const keys = new Set([`${dateKey}_${fn}`])
  if (routeOk) keys.add(`${dateKey}_${fn}_${route}`)

  const rosterDateKey = _toDs(f.rosterDate)
  if (rosterDateKey) {
    keys.add(`${rosterDateKey}_${fn}`)
    if (routeOk) keys.add(`${rosterDateKey}_${fn}_${route}`)
  }

  // Logbook date is UTC, while PegaSys roster dates are local duty dates.
  // Early local departures such as 07:20L Taiwan depart after 16:00Z on
  // the previous UTC date, so also match UTC date + 1 for legacy records.
  const depMin = _hmToMin(f.offTime || f.outTime)
  if (depMin != null && depMin >= 16 * 60) {
    keys.add(`${_addDaysDs(dateKey, 1)}_${fn}`)
    if (routeOk) keys.add(`${_addDaysDs(dateKey, 1)}_${fn}_${route}`)
  } else if (routeOk && !rosterDateKey) {
    // Manual/legacy records may have the UTC date but no OOOI times yet.
    // Route-scoped +1 avoids most false positives while still matching
    // early local departures like TPE-CGK JX761 shown under the next local day.
    keys.add(`${_addDaysDs(dateKey, 1)}_${fn}_${route}`)
  }
  return [...keys]
}
function _loggedKeysForRosterLeg(rosterDs, leg) {
  const fn = (leg.flightNumber || '').replace(/^JX/i, '')
  if (!rosterDs || !fn) return []
  const keys = [`${rosterDs}_${fn}`]
  const route = `${(leg.dep || leg.from || '').toUpperCase()}_${(leg.dest || leg.to || '').toUpperCase()}`
  if (route !== '_') keys.push(`${rosterDs}_${fn}_${route}`)
  return keys
}
function _loggedFlightIdForRosterLeg(rosterDs, leg) {
  for (const key of _loggedKeysForRosterLeg(rosterDs, leg)) {
    const id = _loggedFlights.get(key)
    if (id) return id
  }
  return null
}
function _isRosterLegLogged(rosterDs, leg) {
  return Boolean(_loggedFlightIdForRosterLeg(rosterDs, leg))
}
function _utcDateFromRosterLocal(rosterDs, stdLocal) {
  const hhmm = (stdLocal || '').replace(':', '')
  if (!/^\d{3,4}$/.test(hhmm)) return _dsToIso(rosterDs)
  const h = parseInt(hhmm.length === 4 ? hhmm.slice(0, 2) : hhmm.slice(0, 1), 10)
  const m = parseInt(hhmm.slice(-2), 10)
  // App-level convention: PegaSys roster times are treated as UTC+8 local time.
  const utcDs = (h * 60 + m) < 8 * 60 ? _addDaysDs(rosterDs, -1) : rosterDs
  return _dsToIso(utcDs)
}

// ── Worker fetch ──────────────────────────────
// In-flight 去重：warmRosterCache / doFetch / getLatestUnloggedLeg /
// getRecentLegsForPicker 皆同一使用者、同參數，過期視窗內天然共用同一請求，
// 避免對 PegaSys（有反濫用封鎖前科）發併發抓取。
let _rosterInflight = null
function _sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}
function _shouldRetryRosterFetch(err) {
  if (!err) return false
  if (err.status === 401 || err.status === 403) return false
  return err.name === 'AbortError' || !err.status || err.status === 429 || err.status >= 500
}
async function _fetchRosterJson(path, body, { attempts = 2 } = {}) {
  let lastErr
  await warmRosterService().catch(() => {})
  for (let i = 0; i < attempts; i++) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), ROSTER_TIMEOUT_MS)
    try {
      const resp = await fetch(`${ROSTER_SERVICE_URL}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        cache: 'no-store',
        signal: ctrl.signal,
      })
      const data = await resp.json()
      if (!resp.ok) throw Object.assign(new Error(data.error || `HTTP ${resp.status}`), { status: resp.status })
      return data
    } catch (e) {
      lastErr = e
      if (i >= attempts - 1 || !_shouldRetryRosterFetch(e)) break
      await _sleep(ROSTER_RETRY_MS * (i + 1))
    } finally {
      clearTimeout(timer)
    }
  }
  throw lastErr
}
function fetchRoster(employeeId, password) {
  if (_rosterInflight) return _rosterInflight
  _rosterInflight = (async () => {
    return _fetchRosterJson('/roster', { employeeId, password })
  })()
  // .finally 的衍生 promise 需自行吞掉 rejection（原 promise 由呼叫端處理），
  // 否則 fetch 失敗時會多報一次 unhandled rejection
  _rosterInflight.finally(() => { _rosterInflight = null }).catch(() => {})
  return _rosterInflight
}

// 按需抓「某 activity」的在線駕駛艙 crew（Add Flight 自動帶入用）。
// 回傳 { "TPE>SGN":[在線駕駛艙(PIC 第一)], ... }；無帳密 throw {code:'no_creds'}。
export async function fetchCrewForActivity(uid, activityId) {
  const creds = await getPegasysCreds(uid)
  if (!creds?.employeeId || !creds?.password) { const e = new Error('no_creds'); e.code = 'no_creds'; throw e }
  const key = `${creds.employeeId}:${activityId}`
  if (_crewInflight.has(key)) return _crewInflight.get(key)
  const p = (async () => {
    const data = await _fetchRosterJson('/crew', {
      employeeId: creds.employeeId,
      password: creds.password,
      activityId,
    }, { attempts: 3 })
    // 排除登入者本人（自己的 logbook，crew 槽是給其他駕駛艙成員，不必把自己帶入/跳新增）
    const byRoute = data.cockpitByRoute || {}
    const me = String(creds.employeeId)
    for (const k of Object.keys(byRoute)) byRoute[k] = (byRoute[k] || []).filter(c => String(c.staffId) !== me)
    return byRoute
  })()
  _crewInflight.set(key, p)
  p.finally(() => { _crewInflight.delete(key) }).catch(() => {})
  return p
}

const _crewInflight = new Map()

async function _fetchGateInfoForEnrichment(fn, date) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 18000)
  try {
    const qs = new URLSearchParams({ fno: fn, date, _: String(Date.now()) })
    const resp = await fetch(`${WORKER_URL}/api/gate?${qs}`, {
      cache: 'no-store',
      signal: ctrl.signal,
    })
    const data = await resp.json().catch(() => ({}))
    if (!resp.ok) throw Object.assign(new Error(data.error || `HTTP ${resp.status}`), { status: resp.status })
    return data
  } finally {
    clearTimeout(timer)
  }
}

function _isRosterLegDeparted(leg, today, nowHhmm) {
  if (leg.dateDs < today) return true
  if (leg.dateDs > today) return false
  const std = (leg.stdLocal || '').replace(':', '')
  return !std || std <= nowHhmm
}

function _recentUnloggedDepartedLegs(pairings) {
  const today  = todayStr()
  const cutoff = _daysAgo(7)
  const nowHhmm = new Date(Date.now() + 8 * 3600000).toISOString().slice(11, 16).replace(':', '')
  return pairings
    .filter(p => p.date >= cutoff && p.date <= today)
    .flatMap(p => (p.legs || []).map(lg => ({
      flightNumber: lg.flightNumber,
      dateDs:       p.date,
      dateIso:      _utcDateFromRosterLocal(p.date, lg.std_local || ''),
      rosterDate:   _dsToIso(p.date),
      from:         lg.dep,
      to:           lg.dest,
      stdLocal:     lg.std_local || '',
      blockTime:    lg.blockTime || 0,
      activityId:   lg.activityId || p.activityId || null,
      logged:       _isRosterLegLogged(p.date, lg),
    })))
    .filter(leg => !leg.logged && _isRosterLegDeparted(leg, today, nowHhmm))
    .sort((a, b) => {
      const d = b.dateDs.localeCompare(a.dateDs)
      if (d) return d
      return (b.stdLocal || '').localeCompare(a.stdLocal || '')
    })
}

let _addFlightWarmupPromise = null
export async function warmAddFlightData(uid) {
  if (_addFlightWarmupPromise) return _addFlightWarmupPromise
  _addFlightWarmupPromise = (async () => {
    const creds = await getPegasysCreds(uid).catch(() => null)
    if (!creds?.employeeId || !creds?.password) return

    let pairings = _rcGet(uid)
    if (!pairings) {
      try {
        const r = await fetchRoster(creds.employeeId, creds.password)
        pairings = r.pairings
        if (pairings?.length) _rcSet(uid, pairings)
      } catch {
        pairings = _rcGetStale(uid)
      }
    }
    if (!Array.isArray(pairings) || !pairings.length) return

    await loadLoggedFlights(uid, pairings)
    const cache = _enrichLoad(uid)
    const now = Date.now()
    const legs = _recentUnloggedDepartedLegs(pairings).slice(0, _ENRICH_MAX_LEGS)

    for (const leg of legs) {
      const key = _legEnrichKey(leg)
      const existing = cache.items[key]
      if (existing && existing.status === 'ready' && now - existing.t < _ENRICH_TTL) continue
      if (existing && existing.status === 'loading' && now - existing.t < _ENRICH_PENDING_TTL) continue

      cache.items[key] = { status: 'loading', t: Date.now(), data: { leg } }
      _enrichSave(uid, cache)

      let gate = null
      for (const d of [leg.dateIso, leg.rosterDate]) {
        if (!d) continue
        try {
          const g = await _fetchGateInfoForEnrichment(leg.flightNumber, d)
          if (g?.aircraft) { gate = g; break }
        } catch {}
      }

      let cockpit = null
      if (leg.activityId) {
        try {
          const byRoute = await fetchCrewForActivity(uid, leg.activityId)
          cockpit = byRoute?.[`${leg.from}>${leg.to}`] || []
        } catch {}
      }

      const hasData = Boolean(gate?.aircraft) || Boolean(cockpit?.length)
      cache.items[key] = {
        status: hasData ? 'ready' : 'empty',
        t: Date.now(),
        data: {
          leg,
          gate: gate ? {
            aircraft: gate.aircraft || '',
            acType: gate.acType || '',
            aircraftHex: gate.aircraftHex || '',
          } : null,
          cockpit: cockpit || [],
        },
      }
      _enrichSave(uid, cache)
    }
  })()
  _addFlightWarmupPromise.finally(() => { _addFlightWarmupPromise = null }).catch(() => {})
  return _addFlightWarmupPromise
}

// ── Logbook 連動：查詢過去航班是否已記錄 ─────
// key: "YYYYMMDD_fnWithoutJX"  →  value: Firestore flightId
let _loggedFlights = new Map()

async function loadLoggedFlights(uid, pairings) {
  const today  = todayStr()
  const cutoff = _daysAgo(PAST_DAYS_LIMIT)   // 90 天前，不追蹤更舊的
  const nowMin = _nowLocalMin()

  // 查最近 90 天的過去出勤日；今天只在至少一段已完成後才納入。
  const past = pairings.filter(p =>
    p.date >= cutoff &&
    (p.date < today || (p.date === today && (p.legs || []).some(lg => _isRosterLegTrackableOnDate(lg, p.date, today, nowMin))))
  )
  if (past.length === 0) { _loggedFlights = new Map(); return }

  // fingerprint：過去出勤日清單（歷史班表固定，可長效快取）
  const sig = uid + ':' + past.map(p => p.date).sort().join(',')

  // cache hit：同一批日期且距上次查詢 < 5 分鐘
  if (sig === _loggedFlightsSig && Date.now() - _loggedFlightsTs < LOGGED_TTL_MS) return

  const dates = past.map(p => p.date)
  const minDs = dates.reduce((a, b) => a < b ? a : b)
  const maxDs = dates.reduce((a, b) => a > b ? a : b)
  const queryMinDs = _addDaysDs(minDs, -1)

  try {
    const q    = query(
      collection(db(), 'users', uid, 'flights'),
      where('date', '>=', _dsToIso(queryMinDs)),
      where('date', '<=', _dsToIso(maxDs))
    )
    const snap = await getDocs(q)
    _loggedFlights = new Map()
    for (const d of snap.docs) {
      const f = d.data()
      for (const key of _loggedKeysForFlight(f)) {
        if (!_loggedFlights.has(key)) _loggedFlights.set(key, d.id)
      }
    }
    _loggedFlightsSig = sig
    _loggedFlightsTs  = Date.now()
  } catch (e) {
    console.warn('[Roster] loadLoggedFlights failed:', e)
    _loggedFlights = new Map()
  }
}

// ── 給 Add Flight 用：取得「最新一筆尚未記錄」的 leg ─
// 供 add.js 在使用者直接點 + 新增（非經 Roster 補記錄按鈕）時自動帶入
export async function getLatestUnloggedLeg(uid) {
  const creds = await getPegasysCreds(uid)
  if (!creds?.employeeId || !creds?.password) return null

  // 快取命中 → 立即回傳，同時在背景更新
  let pairings = _rcGet(uid)
  if (pairings) {
    fetchRoster(creds.employeeId, creds.password)
      .then(r => { if (r.pairings?.length) _rcSet(uid, r.pairings) })
      .catch(() => {})
  } else {
    try {
      const result = await fetchRoster(creds.employeeId, creds.password)
      pairings = result.pairings
      if (pairings?.length) _rcSet(uid, pairings)
    } catch { return null }
  }
  if (!Array.isArray(pairings) || !pairings.length || !pairings[0]?.date) return null

  await loadLoggedFlights(uid, pairings)

  const today  = todayStr()
  const cutoff = _daysAgo(PAST_DAYS_LIMIT)

  // 含今天、不含未來；由新到舊
  const candidates = pairings
    .filter(p => p.date <= today && p.date >= cutoff)
    .flatMap(p => (p.legs || []).map(lg => ({ ...lg, date: p.date })))
    .sort((a, b) => b.date.localeCompare(a.date))

  for (const lg of candidates) {
    if (!_isRosterLegLogged(lg.date, lg)) {
      return {
        flightNumber: lg.flightNumber,
        date:         _dsToIso(lg.date),
        from:         lg.dep,
        to:           lg.dest,
      }
    }
  }
  return null
}

/** Add Flight Step 1 選擇器：取得最近 7 天 + 未來 3 天的所有 legs，含已記錄狀態 */
export async function getRecentLegsForPicker(uid) {
  const creds = await getPegasysCreds(uid).catch(() => null)
  if (!creds?.employeeId || !creds?.password) return null

  let pairings = _rcGet(uid)
  if (!pairings) {
    try {
      const r = await fetchRoster(creds.employeeId, creds.password)
      pairings = r.pairings
      if (pairings?.length) _rcSet(uid, pairings)
    } catch { pairings = _rcGetStale(uid) }   // 抓取失敗 → 用 last-good 快取，picker 仍可列航班
  }
  if (!Array.isArray(pairings) || !pairings.length) return null

  await loadLoggedFlights(uid, pairings)

  const cache = _enrichLoad(uid)
  const legs = _recentUnloggedDepartedLegs(pairings).map(leg => {
    const enrichKey = _legEnrichKey(leg)
    const enriched = cache.items[enrichKey]
    const stale = enriched && Date.now() - enriched.t > _ENRICH_TTL
    return {
      ...leg,
      enrichKey,
      enrichStatus: stale ? '' : (enriched?.status || ''),
    }
  })

  // 最近未記錄航班在最上面（只有過去航班，直接由新到舊）
  return legs.sort((a, b) => b.dateDs.localeCompare(a.dateDs))
}

// ── 月曆狀態 ──────────────────────────────────
let _calYear  = new Date().getFullYear()
let _calMonth = new Date().getMonth()   // 0-indexed
let _pairings = []
let _selected = null                    // 'YYYYMMDD'
let _myEmployeeId = ''                  // 用來在組員名單中標示自己
let _showUpdateBar = false              // stale-while-revalidate：背景更新時顯示細更新列

// ── 駕駛艙組員渲染 ────────────────────────────
// cockpit 成員（PegaSys，已是在線駕駛艙、PIC 第一）：
//   { staffId, firstName, lastName, preferredName, rank, position, workCode }
function _crewHtml(cockpit) {
  const list = cockpit || []
  if (!list.length) return ''
  return `<div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border-subtle)">
    <div style="font-size:11px;color:var(--color-text-tertiary);margin-bottom:6px;font-weight:600;letter-spacing:.5px">COCKPIT CREW</div>
    ${list.map(c => {
      const isMe  = c.staffId && c.staffId === _myEmployeeId
      const name  = `${c.lastName || ''} ${c.firstName || ''}`.trim() || c.staffId || '—'
      const pref  = c.preferredName ? ` <span style="color:var(--color-text-tertiary)">(${c.preferredName})</span>` : ''
      const role  = c.position || c.rank || ''
      return `<div style="display:flex;gap:10px;align-items:center;padding:4px 0">
        <span style="width:64px;font-size:11px;color:var(--color-text-secondary);font-weight:700;flex-shrink:0">${role}</span>
        <span style="font-size:13px;${isMe ? 'color:var(--color-primary);font-weight:700' : ''}">${name}${pref}${isMe ? ' ★' : ''}</span>
      </div>`
    }).join('')}
  </div>`
}

// ── loadLoggedFlights 快取狀態 ────────────────
let _loggedFlightsTs  = 0     // 上次查詢時間（ms）
let _loggedFlightsSig = ''    // 過去出勤日 fingerprint
const LOGGED_TTL_MS   = 5 * 60 * 1000   // 5 分鐘 TTL
const PAST_DAYS_LIMIT = 90              // 只追蹤最近 90 天

// ── 飛時限度 ──────────────────────────────────
let _ftl          = null   // projectFtl 結果
let _ftlFlights   = null   // { uid, t, flights }，近 13 個月

async function _loadFtl(uid, pairings) {
  if (!_ftlFlights || _ftlFlights.uid !== uid || Date.now() - _ftlFlights.t > LOGGED_TTL_MS) {
    const flights = await getFlightsSince(uid, addDays(taipeiDay(Date.now()), -400))
    _ftlFlights = { uid, t: Date.now(), flights }
  }
  const result = projectFtl({ flights: _ftlFlights.flights, pairings })
  if (_pairings === pairings) _ftl = result
}

export function invalidateRosterLoggedFlights() {
  _ftlFlights = null
  _loggedFlights = new Map()
  _loggedFlightsTs = 0
  _loggedFlightsSig = ''
}

// ── 月曆渲染 ──────────────────────────────────
function renderCalendar(scrollEl) {
  _injectStyles()
  const today = todayStr()
  const nowMin = _nowLocalMin()
  const year  = _calYear
  const month = _calMonth

  const firstDow    = new Date(year, month, 1).getDay()
  const daysInMonth = new Date(year, month + 1, 0).getDate()

  // ── 日期格線 ─────────────────────────────────
  let cells = ''
  for (let i = 0; i < firstDow; i++) cells += '<div></div>'

  for (let d = 1; d <= daysInMonth; d++) {
    const ds      = `${year}${String(month+1).padStart(2,'0')}${String(d).padStart(2,'0')}`
    const ps      = _pairings.filter(p => p.date === ds)
    const isToday = ds === today
    const isSel   = ds === _selected
    const hasDuty = ps.length > 0
    const isPast  = ds < today   // 今天 ds===today 不滿足 < 所以 isPast=false
    const ftlLevel = _ftl?.days.find(x => x.day === _dsToIso(ds))?.level

    const allLegs = hasDuty ? ps.flatMap(p => p.legs) : []

    // 每個腿的顏色：已完成→看 _loggedFlights；未完成/未來→預設色；90 天外→灰色不追蹤。
    const cutoff = _daysAgo(PAST_DAYS_LIMIT)
    let fnBadges = ''
    if (hasDuty) {
      for (const lg of allLegs.slice(0, 2)) {
        const fn  = lg.flightNumber.replace(/^JX/i, '')
        let cls = 'cal-fn-future'
        const isTrackable = _isRosterLegTrackableOnDate(lg, ds, today, nowMin)
        if (isTrackable) {
          if (ds < cutoff) {
            cls = 'cal-fn-old'   // 超過 90 天，不追蹤
          } else {
            cls = _isRosterLegLogged(ds, lg) ? 'cal-fn-logged' : 'cal-fn-unlogged'
          }
        }
        fnBadges += `<div class="cal-fn ${cls}">${fn}</div>`
      }
    }

    cells += `
      <div class="cal-day${isToday?' cal-today':''}${ftlLevel && ftlLevel !== 'ok' ? ` cal-ftl-${ftlLevel}` : ''}${isSel?' cal-selected':''}${hasDuty?' cal-duty':''}"
           ${hasDuty ? `data-date="${ds}"` : ''}>
        <div class="cal-day-num" style="${isPast?'color:var(--color-text-tertiary)':''}">${d}</div>
        ${fnBadges}
        ${hasDuty && allLegs.length === 0 ? '<div class="cal-dot"></div>' : ''}
      </div>`
  }

  // ── 選取日詳情面板 ─────────────────────────────
  let detailHtml = ''
  if (_selected) {
    const ps      = _pairings.filter(p => p.date === _selected)
    const isToday = _selected === today
    const isPast  = _selected < today   // 今天不是 past

    if (ps.length > 0) {
      const p    = ps[0]
      const legs = p.legs || []

      const cutoff = _daysAgo(PAST_DAYS_LIMIT)
      const rows = legs.map(lg => {
        const fn       = lg.flightNumber.replace(/^JX/i, '')
        const inWindow = _selected >= cutoff && _isRosterLegTrackableOnDate(lg, _selected, today, nowMin)
        const fId      = inWindow ? _loggedFlightIdForRosterLeg(_selected, lg) : null
        const logged   = Boolean(fId)
        const unlogged = inWindow && !fId

        // 補記 URL（預填 add wizard）
        const addUrl = `add?fn=${lg.flightNumber}&date=${p.date}` +
          `&from=${lg.dep}&to=${lg.dest}` +
          `&std=${_hhmm(lg.std_local)}&sta=${_hhmm(lg.sta_local)}` +
          `&block=${lg.blockTime || 0}` +
          `&act=${encodeURIComponent(lg.activityId || p.activityId || '')}`

        return `
          <div ${logged && fId ? `data-navigate="detail/${fId}"` : ''}
               style="display:flex;align-items:center;padding:9px 0;
                      border-bottom:1px solid var(--border-subtle);
                      ${logged && fId ? 'cursor:pointer;' : ''}">
            <!-- 左側：航班資訊 -->
            <div style="flex:1;min-width:0">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <span style="font-weight:700;font-size:15px">${lg.flightNumber}</span>
                <span style="font-size:12px;color:var(--color-text-secondary)">${lg.dep} → ${lg.dest}</span>
                ${logged   ? `<span style="font-size:10px;color:#4ade80;font-weight:700">✓ 已記錄</span>` : ''}
                ${unlogged ? `<span style="font-size:10px;color:#fb923c;font-weight:700">⚠ 未記錄</span>` : ''}
              </div>
              <div style="font-size:12px;color:var(--color-text-secondary);margin-top:2px">
                ${lg.std_local}–${lg.sta_local}L
                ${lg.blockTime ? `&nbsp;·&nbsp;${blockStr(lg.blockTime)}` : ''}
              </div>
            </div>
            <!-- 右側 -->
            <div style="flex-shrink:0;margin-left:8px;display:flex;align-items:center;gap:6px">
              ${unlogged ? `
                <button class="btn btn-sm btn-primary"
                        data-navigate="${addUrl}"
                        style="white-space:nowrap;font-size:11px;
                               background:#fb923c;border-color:#fb923c">
                  補記錄
                </button>` : ''}
              ${isToday ? `
                <a href="${KB_URL}#roster?fn=${fn}&date=${p.date}"
                   target="_blank"
                   class="btn btn-sm btn-primary"
                   style="text-decoration:none;white-space:nowrap">
                  KneeBoard ✈
                </a>` : ''}
              ${logged && fId ? `<span style="color:var(--color-text-tertiary);font-size:18px;line-height:1">›</span>` : ''}
            </div>
          </div>`
      }).join('')

      const selDateLabel =
        `${parseInt(_selected.slice(6,8))} ${MONTHS[parseInt(_selected.slice(4,6))-1]} ${_selected.slice(0,4)}`
      const isFuture = _selected > today
      const ftlDay   = _ftl?.days.find(x => x.day === _dsToIso(_selected))

      detailHtml = `
        <div style="margin-top:12px;background:var(--bg-card,var(--color-surface));
                    border-radius:12px;padding:10px 14px">
          <div style="display:flex;align-items:baseline;justify-content:space-between;margin-bottom:6px">
            <div style="font-weight:700;font-size:14px">${selDateLabel}</div>
            ${p.reportTime ? `
              <div style="font-size:12px;color:var(--color-text-secondary)">
                報到 ${p.reportAirport} ${p.reportTime}L
              </div>` : ''}
          </div>
          ${rows || `<div style="font-size:13px;color:var(--color-text-secondary);padding:6px 0">無飛行任務</div>`}
          ${ftlDay ? ftlDayHtml(ftlDay) : ''}
          ${_crewHtml(p.cockpit)}
          ${isFuture && legs.length > 0 ? `
            <div style="font-size:11px;color:var(--color-text-tertiary);text-align:center;
                        padding-top:8px">KneeBoard 僅執勤當天開放</div>` : ''}
        </div>`
    }
  }

  scrollEl.innerHTML = `
    <div style="padding:8px 12px 40px">
      ${_showUpdateBar ? `<div id="roster-update-bar" class="roster-update-bar">↻ 班表更新中…</div>` : ''}

      ${_ftl ? `
      <div class="ftl-banner">
        ${ftlHeadlineHtml(_ftl)}
        ${ftlMoreHtml(_ftl)}
        ${ftlNotesHtml(_ftl)}
      </div>` : ''}

      <!-- 月份導航 -->
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
        <button id="cal-prev"
          style="background:none;border:none;color:var(--color-primary);
                 font-size:26px;padding:2px 10px;cursor:pointer;line-height:1">‹</button>
        <div style="font-weight:700;font-size:17px;letter-spacing:.5px">
          ${MONTHS[month]} ${year}
        </div>
        <button id="cal-next"
          style="background:none;border:none;color:var(--color-primary);
                 font-size:26px;padding:2px 10px;cursor:pointer;line-height:1">›</button>
      </div>

      <!-- 星期標頭 -->
      <div style="display:grid;grid-template-columns:repeat(7,1fr);margin-bottom:4px">
        ${WDAYS.map((w,i) => `
          <div style="text-align:center;font-size:11px;padding:2px 0;
               color:${i===0?'#ef4444':i===6?'#60a5fa':'var(--color-text-secondary)'}">
            ${w}</div>`).join('')}
      </div>

      <!-- 日期格線 -->
      <div style="display:grid;grid-template-columns:repeat(7,1fr);gap:2px">
        ${cells}
      </div>

      <!-- 詳情面板 -->
      <div id="cal-detail">${detailHtml}</div>

    </div>`

  // ── 事件綁定 ─────────────────────────────────
  scrollEl.querySelector('#cal-prev').addEventListener('click', () => {
    _calMonth--
    if (_calMonth < 0) { _calMonth = 11; _calYear-- }
    _selected = null
    renderCalendar(scrollEl)
  })
  scrollEl.querySelector('#cal-next').addEventListener('click', () => {
    _calMonth++
    if (_calMonth > 11) { _calMonth = 0; _calYear++ }
    _selected = null
    renderCalendar(scrollEl)
  })
  // 日期格：點擊選取
  scrollEl.querySelectorAll('.cal-day[data-date]').forEach(cell => {
    cell.addEventListener('click', () => {
      _selected = _selected === cell.dataset.date ? null : cell.dataset.date
      renderCalendar(scrollEl)
    })
  })
  // 詳情按鈕：navigate（查看記錄 / 補記錄）
  scrollEl.querySelectorAll('[data-navigate]').forEach(btn => {
    btn.addEventListener('click', () => navigate(btn.dataset.navigate))
  })
}

// ── Bottom nav ────────────────────────────────
function bottomNav() {
  const items = [
    { id: 'dashboard', label: 'Dashboard' },
    { id: 'list',      label: 'Flights'   },
    { id: 'roster',    label: 'Roster'    },
    { id: 'settings',  label: 'Settings'  },
  ]
  return `
    <nav class="bottom-nav">
      ${items.map(i => `
        <button class="nav-item ${i.id === 'roster' ? 'active' : ''}" data-nav="${i.id}">
          <span class="nav-icon">${navIcon(i.id)}</span>
          <span>${i.label}</span>
        </button>`).join('')}
    </nav>`
}

// ── 登入表單 ──────────────────────────────────
function renderLoginForm(scroll, uid, onSuccess) {
  scroll.innerHTML = `
    <div style="padding:16px 16px 32px">
      <div class="card">
        <div style="font-weight:700;font-size:16px;margin-bottom:4px">PegaSys 登入</div>
        <div style="font-size:13px;color:var(--color-text-secondary);margin-bottom:20px;line-height:1.5">
          帳密加密後存於 Firestore，跨裝置共用。<br>
          公司強制更新密碼後請重新輸入。
        </div>
        <div style="margin-bottom:14px">
          <label style="display:block;font-size:12px;color:var(--color-text-secondary);margin-bottom:6px">員工編號</label>
          <input id="pg-uid" type="text" inputmode="numeric" autocomplete="username"
                 placeholder="員工編號" maxlength="10"
                 style="width:160px;padding:10px 12px;border:1px solid var(--border-subtle);
                        border-radius:8px;background:var(--color-bg);color:var(--color-text);
                        font-size:15px">
        </div>
        <div style="margin-bottom:20px">
          <label style="display:block;font-size:12px;color:var(--color-text-secondary);margin-bottom:6px">密碼</label>
          <input id="pg-pw" type="password" autocomplete="current-password"
                 placeholder="••••••••" maxlength="64"
                 style="width:200px;padding:10px 12px;border:1px solid var(--border-subtle);
                        border-radius:8px;background:var(--color-bg);color:var(--color-text);
                        font-size:15px">
        </div>
        <div id="pg-err" style="display:none;font-size:13px;color:#ef4444;margin-bottom:14px"></div>
        <button id="pg-login-btn" class="btn btn-primary" style="padding:11px 28px;font-size:15px">
          登入
        </button>
      </div>
    </div>`

  const uidInp   = scroll.querySelector('#pg-uid')
  const pwInp    = scroll.querySelector('#pg-pw')
  const errEl    = scroll.querySelector('#pg-err')
  const loginBtn = scroll.querySelector('#pg-login-btn')

  const doLogin = async () => {
    const employeeId = uidInp.value.trim()
    const password   = pwInp.value
    if (!employeeId) { uidInp.focus(); return }
    if (!password)   { pwInp.focus();  return }

    loginBtn.disabled = true
    loginBtn.textContent = '驗證中…'
    errEl.style.display = 'none'

    try {
      const resp = await fetch(`${WORKER_URL}/pegasys/auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ employeeId, password }),
      })
      const data = await resp.json()
      if (!resp.ok) {
        errEl.textContent = data.error === 'invalid_credentials' ? '帳號或密碼錯誤' : `錯誤：${data.error}`
        errEl.style.display = 'block'
        loginBtn.disabled = false
        loginBtn.textContent = '登入'
        return
      }
      await savePegasysCreds(uid, employeeId, password)
      forwardCalendarCreds(uid)   // opt-in 才會實際送出；不等待、不影響登入
      showToast('✅ 登入成功')
      onSuccess(employeeId, password)
    } catch (e) {
      errEl.textContent = `連線失敗：${e.message}`
      errEl.style.display = 'block'
      loginBtn.disabled = false
      loginBtn.textContent = '登入'
    }
  }

  loginBtn.addEventListener('click', doLogin)
  pwInp.addEventListener('keydown',  e => { if (e.key === 'Enter') doLogin() })
  uidInp.addEventListener('keydown', e => { if (e.key === 'Enter') pwInp.focus() })
}

function renderRosterLoading(scroll, message = '正在讀取 PegaSys 班表…') {
  scroll.innerHTML = `
    <div class="roster-state">
      <div class="loader"></div>
      <div class="roster-state-title">${message}</div>
      <div class="roster-state-sub">通常幾秒內會完成；若密碼剛更新，可能需要重新設定帳密。</div>
    </div>`
}

function renderRosterError(scroll, { title, message, showCreds = true }, onRetry, onCreds) {
  scroll.innerHTML = `
    <div class="roster-state">
      <div class="roster-state-icon">⚠</div>
      <div class="roster-state-title">${title}</div>
      <div class="roster-state-sub">${message}</div>
      <div class="roster-state-actions">
        <button class="btn btn-primary btn-sm" id="roster-retry">重新整理</button>
        ${showCreds ? '<button class="btn btn-secondary btn-sm" id="roster-creds">帳密設定</button>' : ''}
      </div>
    </div>`
  scroll.querySelector('#roster-retry')?.addEventListener('click', onRetry)
  scroll.querySelector('#roster-creds')?.addEventListener('click', onCreds)
}

// ── Main export ───────────────────────────────
export async function renderRoster(root) {
  const uid = state.user?.uid
  if (!uid) { navigate('login'); return }

  root.innerHTML = `
    <div class="page">
      <div class="topbar">
        <button id="cred-btn"
          style="width:44px;background:none;border:none;cursor:pointer;padding:0;
                 font-size:11px;color:var(--color-text-tertiary);line-height:1.2">
          帳密<br>設定
        </button>
        <div class="topbar-title" style="text-align:center">Roster</div>
        <button id="roster-refresh"
          style="width:44px;background:none;border:none;
                 color:var(--color-primary);font-size:18px;cursor:pointer;padding:0">↻</button>
      </div>
      <div class="scroll" id="roster-scroll" style="padding-top:0"></div>
      ${bottomNav()}
    </div>`

  root.querySelectorAll('[data-nav]').forEach(btn =>
    btn.addEventListener('click', () => navigate(btn.dataset.nav))
  )

  const scroll     = root.querySelector('#roster-scroll')
  const refreshBtn = root.querySelector('#roster-refresh')
  const credBtn    = root.querySelector('#cred-btn')

  // 帳密按鈕：強制顯示登入表單（更新密碼用）
  credBtn.addEventListener('click', () => {
    renderLoginForm(scroll, uid, (employeeId, password) => {
      _pairings = []
      doFetch(scroll, refreshBtn, uid, employeeId, password, true)
    })
  })

  // 讀取 credentials
  renderRosterLoading(scroll, '正在讀取帳密設定…')
  const creds = await getPegasysCreds(uid)

  if (!creds?.employeeId || !creds?.password) {
    renderLoginForm(scroll, uid, (employeeId, password) => {
      doFetch(scroll, refreshBtn, uid, employeeId, password, true)
    })
    return
  }

  // 重試先前離線/失敗而未送出的 roster-calendar 同步（僅 opt-in 且有 pending 時）
  if (creds.calendarSync === true && creds.calendarPendingRevision) forwardCalendarCreds(uid)

  // 自動取得班表
  doFetch(scroll, refreshBtn, uid, creds.employeeId, creds.password)

  refreshBtn.addEventListener('click', async () => {
    const c = await getPegasysCreds(uid)
    if (c?.employeeId) doFetch(scroll, refreshBtn, uid, c.employeeId, c.password, true)
  })
}

let _fetching = false

// 把 pairings 套進月曆：先畫月曆（快），再背景查 Logbook 已記錄狀態後補上 ✓/⚠ 顏色。
// loadLoggedFlights 有 5 分鐘 signature 快取，第二次重繪的重複呼叫很廉價。
// _selected 是 module 變數，renderCalendar 整段重繪時會自然保留使用者剛點的日期。
function _applyPairings(scroll, uid, pairings, employeeId, { preserveView = false } = {}) {
  _pairings = pairings
  _myEmployeeId = employeeId
  if (_ftlFlights?.uid !== uid) _ftl = null
  const today = todayStr()
  if (!preserveView) {
    const upcoming = pairings.filter(p => p.date >= today).sort((a, b) => a.date.localeCompare(b.date))
    if (upcoming.length > 0) {
      _calYear  = parseInt(upcoming[0].date.slice(0, 4))
      _calMonth = parseInt(upcoming[0].date.slice(4, 6)) - 1
    } else {
      _calYear  = new Date().getFullYear()
      _calMonth = new Date().getMonth()
    }
    _selected = pairings.some(p => p.date === today) ? today : null
  }
  const keepScroll = preserveView ? scroll.scrollTop : 0
  renderCalendar(scroll)                       // 1) 月曆先畫
  if (keepScroll) scroll.scrollTop = keepScroll
  Promise.all([                                // 2) logged 標色與飛時限度後補
    loadLoggedFlights(uid, pairings),
    _loadFtl(uid, pairings).catch(e => { _ftl = null; console.warn('[Roster] FTL failed:', e) }),
  ]).then(() => {
    if (_pairings !== pairings || !scroll.isConnected) return
    const s = scroll.scrollTop
    renderCalendar(scroll)
    scroll.scrollTop = s
  }).catch(() => {})
}

// stale-while-revalidate 的背景抓取：已先顯示 stale 月曆 + 更新列，這裡靜默重抓。
// 成功 → 更新快取 + 重繪 + toast；失敗 → 移除更新列 + 低調 toast（不蓋掉月曆）；401 → 清帳密 + 登入表單。
async function _backgroundRefresh(scroll, refreshBtn, uid, employeeId, password) {
  if (_fetching) return
  _fetching = true
  refreshBtn.disabled = true
  refreshBtn.textContent = '…'
  try {
    const result   = await fetchRoster(employeeId, password)
    const pairings = result.pairings
    const isReal   = Array.isArray(pairings) && pairings.length > 0 && pairings[0].date
    if (isReal) {
      _rcSet(uid, pairings)
      _showUpdateBar = false
      _applyPairings(scroll, uid, pairings, employeeId)
      const futureCount = pairings.filter(p => p.date >= todayStr()).length
      showToast(`✅ 班表已更新（${futureCount} 個出勤日）`)
    } else {
      // debug / 空班表：不覆蓋已顯示的 stale 月曆，只把更新列收掉
      _showUpdateBar = false
      scroll.querySelector('#roster-update-bar')?.remove()
    }
  } catch (e) {
    _showUpdateBar = false
    if (e.status === 401) {
      await clearPegasysCreds(uid)
      showToast('❌ 帳號或密碼已失效，請重新登入')
      renderLoginForm(scroll, uid, (eid, pw) => doFetch(scroll, refreshBtn, uid, eid, pw, true))
    } else {
      scroll.querySelector('#roster-update-bar')?.remove()
      showToast('⚠ 無法更新，顯示快取班表')
    }
  } finally {
    _fetching = false
    refreshBtn.disabled = false
    refreshBtn.textContent = '↻'
  }
}

async function doFetch(scroll, refreshBtn, uid, employeeId, password, forceRefresh = false) {
  if (_fetching) return

  // 1) 新鮮快取命中（非 forceRefresh）→ 立即渲染月曆，不碰 PegaSys
  const fresh = forceRefresh ? null : _rcGet(uid)
  if (fresh) {
    _showUpdateBar = false
    _applyPairings(scroll, uid, fresh, employeeId)
    return
  }

  // 2) stale-while-revalidate：有 last-good 班表（快取過期，或 forceRefresh）→
  //    先顯示 stale + 更新列，背景抓新資料（forceRefresh 時保留當前檢視/捲動位置）
  const stale = _rcGetStale(uid)
  if (stale?.length) {
    _showUpdateBar = true
    _applyPairings(scroll, uid, stale, employeeId, { preserveView: forceRefresh })
    _backgroundRefresh(scroll, refreshBtn, uid, employeeId, password)
    return
  }

  // 3) 完全沒有任何快取（首次使用）→ 維持全螢幕 loading 流程
  _fetching = true
  refreshBtn.disabled = true
  refreshBtn.textContent = '…'
  _showUpdateBar = false
  renderRosterLoading(scroll)

  const slowTimer = setTimeout(() => {
    if (_fetching) {
      renderRosterLoading(scroll, 'PegaSys 回應較久，仍在等待…')
    }
  }, 8000)

  try {
    const result   = await fetchRoster(employeeId, password)
    const pairings = result.pairings
    const isReal   = Array.isArray(pairings) && pairings.length > 0 && pairings[0].date
    const isDebug  = !Array.isArray(pairings) && pairings?._debug === true

    if (isReal) {
      _rcSet(uid, pairings)          // 更新 localStorage 快取
      _applyPairings(scroll, uid, pairings, employeeId)

      const futureCount = pairings.filter(p => p.date >= todayStr()).length
      showToast(`✅ 班表已更新（${futureCount} 個出勤日）`)

    } else if (isDebug) {
      scroll.innerHTML = `
        <div style="padding:16px">
          <div class="card" style="border:1px solid #f59e0b44">
            <div style="font-size:12px;font-weight:700;color:#f59e0b;margin-bottom:6px">
              🔍 ${pairings._reason || '解析中'}
            </div>
            <div style="font-size:11px;font-family:monospace;color:var(--color-text-secondary)">
              alloc: ${pairings.alloc_count ?? '?'} &nbsp;|&nbsp; activity: ${pairings.activity_count ?? '?'}
            </div>
          </div>
        </div>`
      showToast(`⚠ ${pairings._reason || '解析中'}`)

    } else {
      _pairings      = []
      _ftl           = null
      _loggedFlights = new Map()
      _calYear  = new Date().getFullYear()
      _calMonth = new Date().getMonth()
      renderCalendar(scroll)
      showToast('📅 本月無班表')
    }

  } catch (e) {
    if (e.status === 401) {
      await clearPegasysCreds(uid)
      showToast('❌ 帳號或密碼已失效，請重新登入')
      renderLoginForm(scroll, uid, (eid, pw) => doFetch(scroll, refreshBtn, uid, eid, pw, true))
    } else {
      // 抓取失敗 → 退回顯示 last-good 本機快取（Worker 封鎖/離線時仍可看班表、可在 Add Flight 點選航班）
      const stale = _rcGetStale(uid)
      if (stale?.length) {
        _pairings = stale
        _myEmployeeId = employeeId
        await Promise.all([loadLoggedFlights(uid, stale), _loadFtl(uid, stale).catch(() => { _ftl = null })])
        const today    = todayStr()
        const upcoming = stale.filter(p => p.date >= today).sort((a, b) => a.date.localeCompare(b.date))
        if (upcoming.length > 0) {
          _calYear  = parseInt(upcoming[0].date.slice(0, 4))
          _calMonth = parseInt(upcoming[0].date.slice(4, 6)) - 1
        } else {
          _calYear  = new Date().getFullYear()
          _calMonth = new Date().getMonth()
        }
        _selected = stale.some(p => p.date === today) ? today : null
        renderCalendar(scroll)
        showToast('⚠ 無法更新，顯示上次快取班表（離線）')
        return
      }

      const isTimeout = e.name === 'AbortError'
      const message = isTimeout
        ? 'PegaSys 或同步 Worker 回應逾時。請稍後重試；如果公司剛更新密碼，請重新設定帳密。'
        : e.message
      showToast(`❌ ${isTimeout ? '班表讀取逾時' : e.message}`)
      renderRosterError(scroll, {
        title: isTimeout ? '班表讀取逾時' : '班表讀取失敗',
        message,
      }, () => doFetch(scroll, refreshBtn, uid, employeeId, password, true), () => {
        renderLoginForm(scroll, uid, (eid, pw) => doFetch(scroll, refreshBtn, uid, eid, pw, true))
      })
    }
  } finally {
    clearTimeout(slowTimer)
    _fetching = false
    refreshBtn.disabled = false
    refreshBtn.textContent = '↻'
  }
}
