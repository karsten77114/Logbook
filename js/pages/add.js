// ══════════════════════════════════════════════
// Add Flight — 5-Step Wizard (Prototype Design)
// ══════════════════════════════════════════════
import { addFlight, saveCrew,
         updateCustomAircraft,
         getFlightsByDate }        from '../db.js'
import { state, setCustomAircraft } from '../state.js'
import { navigate, showToast }     from '../app.js'
import { invalidateStats }                from './list.js'
import { backgroundFetchAndSaveTrack,
         fetchTrackDraft }                from './detail.js'
import { utcDateNear, utcDay }      from '../utils/pending.js'
import { diffMin, normalizeHm,
         isValidHm, todayUTC }     from '../utils/time.js'
import { calcNightTime }           from '../utils/nighttime.js'
import { APPROACH_TYPES,
         ALL_REGISTRATIONS,
         getTypeByReg, getTrustedType, isExactType,
         KNOWN_TYPES }             from '../data/fleet.js'
import { ALL_AIRPORT_CODES,
         getAirportCoords,
         lookupAirport }           from '../data/airports.js'
import { isAircraftActive,
         isCrewActive }            from '../state.js'
import { showCountryPicker,
         getCountryName }          from '../data/countries.js'
import { crewMatchesQuery,
         crewMeta,
         crewFullName,
         crewNickname, crewLabel,
         normalizeCrewNickname,
         CREW_NICKNAME_MAX }       from '../utils/crew.js'

function _esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
import { getRecentLegsForPicker,
         fetchCrewForActivity,
         getCachedAddFlightData,
         invalidateRosterLoggedFlights,
         WORKER_URL }               from './roster.js'

const STEP_LABELS = ['Route', 'Times', 'Aircraft', 'Piloting', 'Crew']
const CREW_ROLES  = ['Pilot in Command', 'Crew 2', 'Crew 3', 'Crew 4']
const TOTAL       = 5

// 判斷 roster crew 成員是否「在線駕駛艙」(operating cockpit)：
//   新版 PegaSys 來源(leg.cockpit) 已預先篩選；bookmarklet 來源為完整名單需自行過濾
const _COCKPIT_RANKS = new Set(['CAP', 'FO', 'TFO', 'SO', 'SFO', 'PFO', 'TCAP', 'CP', 'FI'])
function _normalizeFlightNumber(fn) {
  const v = (fn || '').trim().toUpperCase()
  if (/^\d{2,4}$/.test(v)) return `JX${v}`
  return v
}
function _isCockpitCrew(c) {
  if (c.workCode && c.workCode !== 'OPR') return false        // deadhead/OET 排除
  if (typeof c.isCockpit === 'boolean') return c.isCockpit
  if (/\bP1\b|\bP2\b|PIC/i.test(c.position || '')) return true // P1/P2/PIC = 駕駛艙
  return _COCKPIT_RANKS.has(c.rank)
}
// PIC 排第一
function _picFirst(a, b) {
  const ap = (/PIC|P1/i.test(a.position || '') || a.rank === 'CAP' || a.rank === 'TCAP') ? 0 : 1
  const bp = (/PIC|P1/i.test(b.position || '') || b.rank === 'CAP' || b.rank === 'TCAP') ? 0 : 1
  return ap - bp
}

// 用 employeeId(staffId) 比對 Crew List，把在線駕駛艙組員(PIC 第一)填入 crewSlots
function _autofillCockpit(rosterCrew, crewSlots, root, renderCrewSlots) {
  if (!rosterCrew?.length || !state.crew?.length) return
  const cockpit = rosterCrew.filter(_isCockpitCrew).sort(_picFirst)
  let slot = 0
  for (const rc of cockpit) {
    if (slot >= crewSlots.length) break
    const matched = state.crew.find(c => c.employeeId && c.employeeId === rc.staffId)
    if (matched && !crewSlots.some(s => s?.id === matched.id)) {
      crewSlots[slot++] = matched
    }
  }
  if (slot > 0) renderCrewSlots(root, crewSlots)
}

// 自動帶入組員的狀態列：讓使用者清楚知道「讀取中/已帶入/抓不到/失敗/未設定」
function setCrewStatus(root, st, detail) {
  const el = root.querySelector('#crew-status')
  if (!el) return
  const map = {
    loading:    ['⏳ 讀取組員中…',                          'var(--text-dim,#888)'],
    done:       [`✓ 已自動帶入 ${detail || 0} 位駕駛艙組員`, 'var(--green,#1a7838)'],
    empty:      ['查無此航班的在線駕駛艙資料',                'var(--accent,#a06818)'],
    error:      ['✕ 組員讀取失敗，可手動加入',               '#c0392b'],
    'no-creds': ['未設定 PegaSys 帳密，無法自動帶入',         'var(--accent,#a06818)'],
    manual:     ['手動輸入航班，未自動帶組員',               'var(--text-faint,#aaa)'],
    idle:       ['', ''],
  }
  const [txt, color] = map[st] || map.idle
  el.textContent = txt
  el.style.color = color
  el.style.display = txt ? '' : 'none'
}

function setAircraftStatus(root, st, detail) {
  const el = root.querySelector('#aircraft-status')
  if (!el) return
  el.onclick = null
  const map = {
    loading: ['⏳ 查詢派遣機號中…',                   'var(--text-dim,#888)'],
    done:    [`✓ 已帶入 ${detail || '派遣機號'}`,   'var(--green,#1a7838)'],
    empty:   ['目前查無派遣機號，可先手動輸入',       'var(--accent,#a06818)'],
    confirm: [`⚠️ ${detail}`,                        'var(--accent,#a06818)'],
    error:   ['✕ 機號查詢失敗，可手動輸入',           '#c0392b'],
    idle:    ['', ''],
  }
  const [txt, color] = map[st] || map.idle
  el.textContent = txt
  el.style.color = color
  el.style.display = txt ? '' : 'none'
}

function setTimesStatus(root, st, detail) {
  const el = root.querySelector('#times-status')
  if (!el) return
  const txt = {
    loading: '⏳ 讀取航跡中…',
    done:    `✈ ${detail} 由航跡推算，請核對。OFF／ON 約 ±1 分，OUT／IN 約 ±3 分。`,
    empty:   '沒有可用的航跡，請手動輸入時間',
  }[st] || ''
  el.textContent = txt
  el.style.display = txt ? '' : 'none'
}

// PegaSys rank/position → app 的 Position 選項
function _rankToPosition(rc) {
  const r = (rc.rank || '').toUpperCase()
  if (r === 'TCAP') return 'Check Captain'
  if (r === 'CAP')  return 'CA'
  if (r === 'SFO')  return 'SFO'
  if (r === 'FO')   return 'FO'
  if (/PIC|P1/i.test(rc.position || '')) return 'CA'
  if (/P2/i.test(rc.position  || '')) return 'FO'
  return ''
}

// 在線駕駛艙(已 PIC 第一)：已存的(員編比中)直接填；未存的逐一跳「預填新增」視窗，
// 新增後填入空格。回傳填入總數。
async function _autofillCockpitFlow(cockpit, crewSlots, root, renderCrewSlots) {
  const missing = []
  for (const rc of (cockpit || [])) {
    const matched = (state.crew || []).find(c => c.employeeId && c.employeeId === rc.staffId)
    if (matched) {
      if (!crewSlots.some(s => s?.id === matched.id)) {
        const idx = crewSlots.findIndex(s => !s)
        if (idx >= 0) crewSlots[idx] = matched
      }
    } else if (rc.staffId) {
      missing.push(rc)
    }
  }
  renderCrewSlots(root, crewSlots)

  for (const rc of missing) {
    if (crewSlots.every(s => s)) break          // 無空位
    const added = await _promptPrefilledCrew(rc)
    if (added && !crewSlots.some(s => s?.id === added.id)) {
      const idx = crewSlots.findIndex(s => !s)
      if (idx >= 0) { crewSlots[idx] = added; renderCrewSlots(root, crewSlots) }
    }
  }
  return crewSlots.filter(Boolean).length
}

// 預填「姓名 + 員編 + 職位」的新增組員視窗；存→resolve(新crew obj)，略過→resolve(null)
function _promptPrefilledCrew(rc) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div')
    overlay.className = 'modal-overlay'
    overlay.style.zIndex = '10002'
    const pos = _rankToPosition(rc)
    const posOpts = ['FO', 'SFO', 'CA', 'Check Captain', 'Student Pilot', 'Other']
    const esc = _esc
    overlay.innerHTML = `
      <div class="modal-sheet">
        <div class="modal-handle"></div>
        <div class="modal-title">新增組員（已帶入班表資料）</div>
        <div style="font-size:12px;color:var(--text-dim);margin:-4px 0 12px">
          ${esc(rc.position || rc.rank || '')} · 員編 ${esc(rc.staffId)} — 確認後加入你的 Crew 名單
        </div>
        <div class="form-row">
          <div class="form-group">
            <label class="form-label">First Name</label>
            <input class="form-input" id="pf-first" type="text" value="${esc(rc.firstName)}">
          </div>
          <div class="form-group">
            <label class="form-label">Last Name</label>
            <input class="form-input" id="pf-last" type="text" value="${esc(rc.lastName)}">
          </div>
        </div>
        <div class="form-group">
          <label class="form-label" for="pf-nick">Nickname (optional)</label>
          <input class="form-input" id="pf-nick" type="text" maxlength="${CREW_NICKNAME_MAX}"
                 placeholder="e.g. Ace" autocomplete="off">
        </div>
        <div class="form-group">
          <label class="form-label">Position</label>
          <select class="form-select" id="pf-pos">
            <option value="">— Select —</option>
            ${posOpts.map(p => `<option value="${p}"${p === pos ? ' selected' : ''}>${p}</option>`).join('')}
          </select>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label class="form-label">Employee ID</label>
            <input class="form-input mono" id="pf-empid" type="text" value="${esc(rc.staffId)}">
          </div>
          <div class="form-group">
            <label class="form-label">Licence No.</label>
            <input class="form-input mono" id="pf-lic" type="text">
          </div>
        </div>
        <div class="form-group">
          <label class="form-label">Nationality</label>
          <button class="form-picker-btn" id="pf-nat-btn" type="button">
            <span id="pf-nat-display" style="color:var(--text-faint)">Tap to select…</span>
          </button>
        </div>
        <div style="display:flex;gap:10px;margin-top:8px">
          <button class="btn" id="pf-skip" style="flex:1">略過</button>
          <button class="btn btn-primary" id="pf-save" style="flex:2">加入並帶入</button>
        </div>
      </div>`
    document.body.appendChild(overlay)

    // 國籍選擇器（與 Crew 頁 Edit 相同欄位，之後不必再補建檔）
    let _natCode = ''
    overlay.querySelector('#pf-nat-btn').addEventListener('click', () => {
      showCountryPicker(_natCode, (code, name) => {
        _natCode = code
        const flag = [...code].map(x => String.fromCodePoint(0x1F1E6 + x.charCodeAt(0) - 65)).join('')
        const display = overlay.querySelector('#pf-nat-display')
        if (display) {
          display.textContent = `${flag}  ${name}`
          display.style.color = 'var(--text)'
        }
      })
    })

    const close = (val) => { overlay.remove(); resolve(val) }
    overlay.querySelector('#pf-skip').addEventListener('click', () => close(null))
    overlay.addEventListener('click', e => { if (e.target === overlay) close(null) })
    overlay.querySelector('#pf-save').addEventListener('click', async () => {
      const first = (overlay.querySelector('#pf-first').value || '').trim()
      const last  = (overlay.querySelector('#pf-last').value  || '').trim()
      const nick  = normalizeCrewNickname(overlay.querySelector('#pf-nick').value)
      const posv  = overlay.querySelector('#pf-pos').value
      const empId = (overlay.querySelector('#pf-empid').value || '').trim()
      const lic   = (overlay.querySelector('#pf-lic').value   || '').trim()
      if (!first && !last) { showToast('Name is required', 'error'); return }
      const existing = (state.crew || []).find(c => c.employeeId && c.employeeId === empId)
      if (existing) { close(existing); return }   // 員編已存在 → 用既有，不重複建檔
      const id = `crew_${Date.now()}`
      const data = {
        firstName: first, lastName: last, nickname: nick, position: posv, active: true,
        ...(empId   && { employeeId: empId }),
        ...(lic      && { licenceNumber: lic }),
        ...(_natCode && { nationality: _natCode }),
      }
      try {
        await saveCrew(state.user.uid, id, data)
        const obj = { id, ...data }
        state.crew = [...(state.crew || []), obj]
        close(obj)
      } catch (e) { showToast('新增失敗', 'error') }
    })
  })
}

// ── Custom Aircraft helpers ────────────────────
function getCustomAircraft() {
  return state.customAircraft || []
}
async function addCustomAircraftEntry(reg, type, { confirmed = false } = {}) {
  setCustomAircraft(await updateCustomAircraft(state.user.uid, list => (
    getTrustedType(reg, list) ? list
      : [...list.filter(a => a.reg !== reg), confirmed ? { reg, type, confirmed } : { reg, type }]
  )))
}

// ── URL params prefill (Roster / KneeBoard integration) ─
function _addDaysIso(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
function _dsToIso(ds) {
  if (!ds) return ''
  if (ds.includes('-')) return ds
  return `${ds.slice(0, 4)}-${ds.slice(4, 6)}-${ds.slice(6, 8)}`
}
function _utcDateFromRosterLocal(rosterDate, stdLocal) {
  const iso = _dsToIso(rosterDate)
  const hhmm = (stdLocal || '').replace(':', '')
  if (!iso || !/^\d{3,4}$/.test(hhmm)) return iso
  const h = parseInt(hhmm.length === 4 ? hhmm.slice(0, 2) : hhmm.slice(0, 1), 10)
  const m = parseInt(hhmm.slice(-2), 10)
  // PegaSys roster times are treated as Taiwan local time in this app.
  return (h * 60 + m) < 8 * 60 ? _addDaysIso(iso, -1) : iso
}
function _utcDateFromRosterUtcTime(rosterDate, utcHm) {
  const iso = _dsToIso(rosterDate)
  const hhmm = (utcHm || '').replace(':', '')
  if (!iso || !/^\d{3,4}$/.test(hhmm)) return ''
  const h = parseInt(hhmm.length === 4 ? hhmm.slice(0, 2) : hhmm.slice(0, 1), 10)
  const m = parseInt(hhmm.slice(-2), 10)
  // UTC 16:00-23:59 belongs to the next local roster date (UTC+8).
  return (h * 60 + m) >= 16 * 60 ? _addDaysIso(iso, -1) : iso
}

// 機號查詢：同 Worker GET /api/aircraft（UTC 航班日），回傳 {aircraft, acType, source}。
// 單次請求、不重試；同一 fn+date 在本頁只查一次（見 renderAdd 內 _acLookups）。
async function _fetchAircraftInfo(fn, date) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 18000)
  try {
    const qs = new URLSearchParams({ fno: fn, date })
    const token = await state.user.getIdToken()
    const resp = await fetch(`${WORKER_URL}/api/aircraft?${qs}`, {
      headers: { Authorization: 'Bearer ' + token }, signal: ctrl.signal, redirect: 'error', cache: 'no-store',
    })
    const data = await resp.json().catch(() => ({}))
    if (!resp.ok) throw Object.assign(new Error(data.error || `HTTP ${resp.status}`), { status: resp.status })
    return data
  } finally {
    clearTimeout(timer)
  }
}

function parseUrlParams() {
  const hash   = location.hash
  const search = hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : ''
  const p      = new URLSearchParams(search)

  // Decode roster crew from base64 JSON (from PegaSys bookmarklet)
  let rosterCrew = []
  const crewB64 = p.get('crew')
  if (crewB64) {
    try { rosterCrew = JSON.parse(atob(crewB64)) } catch (_) {}
  }

  const rosterDate = p.get('rosterDate') || p.get('date') || ''
  const stdLocal = p.get('std') || ''
  const depMs = parseInt(p.get('dep') || '', 10)   // 表定離場 epoch ms（班表連結才有）

  return {
    flightNumber:       _normalizeFlightNumber(p.get('fn') || ''),
    date:               Number.isFinite(depMs) ? utcDay(depMs)
                        : rosterDate ? _utcDateFromRosterLocal(rosterDate, stdLocal) : todayUTC(),
    rosterDate:         _dsToIso(rosterDate),
    from:               p.get('from') || '',
    to:                 p.get('to')   || '',
    registration:       p.get('reg')  || '',
    aircraftType:       p.get('type') || '',
    flightPlanDistance: parseInt(p.get('dist') || '0', 10),
    // Roster-injected fields
    stdUtc:             stdLocal,              // HHMM local from roster e.g. "0745"
    staUtc:             p.get('sta')  || '',   // HHMM UTC
    blockMinutes:       parseInt(p.get('block') || '0', 10),
    depMs,
    activityId:         p.get('act') || '',   // Roster 補記錄深連結 → 按需抓該班 crew
    rosterCrew,
  }
}

// ── Main render ───────────────────────────────
export function renderAdd(root) {
  const prefill = parseUrlParams()

  const form = {
    date:               prefill.date,
    rosterDate:         prefill.rosterDate,
    flightNumber:       prefill.flightNumber,
    from:               prefill.from,
    to:                 prefill.to,
    outTime: '', offTime: '', onTime: '', inTime: '',
    blockTime: 0, flightTime: 0, nightTime: 0,
    registration:       prefill.registration,
    aircraftType:       getTrustedType(prefill.registration, getCustomAircraft())
                        || (isExactType(prefill.aircraftType) ? prefill.aircraftType : ''),
    approachType:       '',
    runway:             '',
    pfTakeoff: false, pfLanding: false, pic: false,
    autoland:  false, goAround:  false, diverted: false,
    totalPax: 0, totalPayload: 0,
    flightPlanDistance: prefill.flightPlanDistance,
    crew: [], crewNames: [],
  }

  // crewSlots[i] = crew object | null
  const crewSlots   = [null, null, null, null]
  let currentStep   = 0
  let activeSlotIdx = -1
  let _crewAutofillPromise = null

  root.innerHTML = buildHTML(form)

  // Element refs
  const wizSteps    = root.querySelector('#wizard-steps')
  const btnBack     = root.querySelector('#btn-wiz-back')
  const btnNext     = root.querySelector('#btn-wiz-next')
  const sheetEl     = root.querySelector('#crew-sheet')
  const sheetSearch = root.querySelector('#sheet-search')
  const sheetList   = root.querySelector('#sheet-list')

  root.addEventListener('input', () => setWizardError(root, ''))
  root.addEventListener('change', () => setWizardError(root, ''))

  // ── Cancel ───────────────────────────────────
  root.querySelector('#btn-cancel').addEventListener('click', () => navigate('list'))

  // ── Next / Save ──────────────────────────────
  btnNext.addEventListener('click', async () => {
    if (btnNext.classList.contains('save')) {
      const unreviewed = autoTimes.size && !timesReviewed
      if (unreviewed || !validateStep(root, form, 1)) {
        currentStep = 1
        goToStep(root, currentStep, wizSteps)
        updateNav(root, currentStep, btnBack, btnNext)
        setWizardError(root, unreviewed ? '時間是由航跡推算，請先核對再儲存。' : '時間未填或格式不對，請檢查。')
        return
      }
      saving = true
      pageEl.inert = true      // 儲存期間不接受修改，避免存到一半的內容
      try {
        await saveFlight(root, form, crewSlots, btnNext, tryAutoFillAircraft, () => _crewAutofillPromise)
      } finally { saving = false; pageEl.inert = false }
      return
    }
    if (!validateStep(root, form, currentStep)) return
    leaveStep()
    currentStep++
    goToStep(root, currentStep, wizSteps)
    updateNav(root, currentStep, btnBack, btnNext)
  })

  // ── Back ─────────────────────────────────────
  btnBack.addEventListener('click', () => {
    currentStep--
    goToStep(root, currentStep, wizSteps)
    updateNav(root, currentStep, btnBack, btnNext)
  })

  // ── Step 1 — auto uppercase ──────────────────
  ;['f-fn', 'f-from', 'f-to'].forEach(id => {
    root.querySelector(`#${id}`)?.addEventListener('input', e => {
      e.target.value = e.target.value.toUpperCase()
    })
  })
  root.querySelector('#f-fn')?.addEventListener('blur', e => {
    e.target.value = _normalizeFlightNumber(e.target.value)
  })

  // ── Step 1 — airport auto-lookup on blur ─────
  // 若輸入的 IATA 不在內建表，背景查 Worker，補座標後重算 Night Time
  ;['f-from', 'f-to'].forEach(id => {
    root.querySelector(`#${id}`)?.addEventListener('blur', async e => {
      const code = (e.target.value || '').toUpperCase().trim()
      if (code.length !== 3) return
      // 內建表 / 本機快取已有就不打 Worker（lookupAirport 內也是本地優先）
      if (getAirportCoords(code)) return
      const result = await lookupAirport(code)
      // If coords were newly fetched (not in built-in), recalc night time
      if (result) recalc()
    })
  })

  // ── Step 1 — 機號自動帶入（Worker /api/aircraft，UTC 航班日）──
  // fn + date 一齊知道後查實際派遣機號，自動填入 Step 3 Registration/Type。
  // 使用者已選機號就不查也不覆蓋；同一 fn+date 只查一次，查不到就手動輸入。
  const _acLookups = new Map()   // `${fn}_${date}` → Promise<data|null>
  let _autoReg = ''              // 最近一次自動帶入的機號（使用者沒改過才允許換日期後重帶）

  // ── 航跡推算時間 ──
  // 只填空白欄位、只預填畫面；使用者看過 Times 這一步才允許儲存。
  const autoTimes = new Set()    // 目前仍是自動帶入值的 input id；使用者一改就移除
  let timesReviewed = false
  let sched = { key: '', depMs: null }   // 選定班表航段的表定離場
  let autoRunway = ''
  let draftSeq = 0                       // 每次換航段或重查就 +1，較早的查詢結果作廢
  let saving = false                     // 儲存期間不再改動表單
  const pageEl = root.querySelector('.page')
  const schedDep = () => (sched.key && sched.key === selectedKey() ? sched.depMs : null)

  function clearAutoTimes({ force = false } = {}) {
    draftSeq++
    const rw = root.querySelector('#f-runway')
    if (autoRunway && rw?.value === autoRunway) rw.value = form.runway = ''
    autoRunway = ''
    if (timesReviewed && !force) return      // 已核對過，不因日期校正而清掉
    if (autoTimes.size) {
      for (const id of autoTimes) {
        const el = root.querySelector(`#${id}`)
        if (el) { el.value = ''; el.classList.remove('est') }
      }
      autoTimes.clear()
      const night = root.querySelector('#f-night')
      if (night && !night.dataset.manual) { night.value = ''; form.nightTime = 0 }
      root.querySelector('#c-block').textContent = root.querySelector('#c-flight').textContent = '—:——'
      form.blockTime = form.flightTime = 0
      recalc()
    }
    timesReviewed = false
    setTimesStatus(root, 'idle')
  }

  async function applyTrackDraft(reg) {
    const key  = selectedKey()
    const from = (root.querySelector('#f-from')?.value || form.from || '').toUpperCase()
    const to   = (root.querySelector('#f-to')?.value   || form.to   || '').toUpperCase()
    const [fn, date] = key.split('_')
    if (saving || !key || !reg || !from || !to || date > todayUTC()) return
    const depMs = schedDep()
    const seq = ++draftSeq
    if (Number.isFinite(depMs)) setTimesStatus(root, 'loading')

    const draft = await fetchTrackDraft({ fn, date, rosterDate: form.rosterDate, reg, from, to, depMs }).catch(() => null)
    if (seq !== draftSeq || saving || !pageEl.isConnected || selectedKey() !== key || form.registration !== reg) return

    const rwEl = root.querySelector('#f-runway')
    if (draft?.runway && rwEl && !rwEl.value) {
      autoRunway = rwEl.value = form.runway = draft.runway
      showToast(`Runway ${draft.runway} auto-detected`, 'success')
    }
    if (!Number.isFinite(depMs)) return

    const filled = []
    for (const [id, name] of [['f-out', 'outTime'], ['f-off', 'offTime'], ['f-on', 'onTime'], ['f-in', 'inTime']]) {
      const el = root.querySelector(`#${id}`)
      const val = (draft?.times?.[name] || '').replace(':', '')
      if (!el || !val || el.value) continue
      el.value = val
      el.classList.add('est')
      autoTimes.add(id)
      filled.push(id.slice(2).toUpperCase())
    }
    if (filled.length) { timesReviewed = false; recalc() }
    setTimesStatus(root, filled.length ? 'done' : 'empty', filled.join('／'))
  }

  function leaveStep() {
    const depMs = schedDep()
    collectStep(root, form, currentStep, depMs)
    if (currentStep !== 1) return
    timesReviewed = true                                    // 離開 Times 這一步＝使用者看過推算值
    if (depMs != null) sched.key = selectedKey()            // 日期可能剛校正過，仍是同一班
  }

  let activeLookup = ''
  function selectedKey() {
    const fn = _normalizeFlightNumber(root.querySelector('#f-fn')?.value ?? form.flightNumber)
    const date = _dsToIso(root.querySelector('#f-date')?.value ?? form.date)
    return fn && date ? fn + '_' + date : ''
  }
  function _userReg() {
    const reg = root.querySelector('#f-reg')?.value || form.registration || ''
    return reg && reg !== _autoReg ? reg : ''
  }

  async function applyAircraftData(data, key) {
    if (!data?.aircraft) return false
    if (_userReg() || key !== selectedKey()) return false

    const reg  = String(data.aircraft).toUpperCase()
    // 已知機號優先用本地機隊或自訂清單的型號（如 A321-252NX），
    // 新機號的外部機型夠明確才直接採用並加入自訂機隊，否則留空請使用者確認
    const known = getTrustedType(reg, getCustomAircraft())
    const type  = known || (isExactType(data.acType) ? data.acType : '')
    if (!known && type) await addCustomAircraftEntry(reg, type)

    if (_userReg() || key !== selectedKey()) return false
    form.registration = reg
    form.aircraftType = type
    _autoReg = reg

    // 同步 Step 3 UI（無論目前在哪一步都先更新好，使用者翻到時就看到）
    const regSel = root.querySelector('#f-reg')
    if (regSel) {
      if (!regSel.querySelector(`option[value="${reg}"]`)) {
        const opt = document.createElement('option')
        opt.value = reg
        opt.textContent = `${reg} — ${type || '機型待確認'}`
        regSel.appendChild(opt)
      }
      regSel.value = reg
    }
    const typeEl = root.querySelector('#f-type-display')
    if (typeEl) typeEl.textContent = type || '—'
    if (type) setAircraftStatus(root, 'done', reg)
    else      askAircraftType(root, form, reg, data.acType)
    return true
  }

  async function tryAutoFillAircraft({ quiet = true } = {}) {
    const key = selectedKey()
    if (_userReg()) return null
    if (activeLookup && activeLookup !== key) clearAutoTimes()
    if (activeLookup !== key && _autoReg) {
      _autoReg = form.registration = form.aircraftType = ''
      root.querySelector('#f-reg').value = ''
      root.querySelector('#f-type-display').textContent = '—'
      setAircraftStatus(root, 'idle')
    }
    activeLookup = key
    if (!key) return null
    const [fn, date] = key.split('_')
    if (!/^JX\d{1,4}$/.test(fn)) return null
    const lookup = (async () => {
      if (!quiet) setAircraftStatus(root, 'loading')
      let data
      try {
        if (!_acLookups.has(key)) _acLookups.set(key, _fetchAircraftInfo(fn, date))
        data = await _acLookups.get(key)
      } catch (_) {
        _acLookups.delete(key)
        if (selectedKey() === key && !_userReg()) setAircraftStatus(root, 'error')
        return null
      }
      if (selectedKey() !== key || _userReg()) return null
      if (!data?.aircraft) {
        if (!quiet) setAircraftStatus(root, 'empty')
        return null
      }

      if (_autoReg === data.aircraft) {
        if (form.aircraftType) setAircraftStatus(root, 'done', _autoReg)
        return data
      }
      if (!await applyAircraftData(data, key)) return data

      // 背景抓航跡，帶入落地跑道與推算時間（過去航班才有）
      applyTrackDraft(String(data.aircraft).toUpperCase())
      return data
    })().catch(() => null)
    return lookup
  }

  // 使用者改了航段：先前推算的時間不再適用，須重新帶入並核對
  ;['f-fn', 'f-date', 'f-from', 'f-to'].forEach(id => {
    root.querySelector(`#${id}`)?.addEventListener('change', () => {
      clearAutoTimes({ force: true })
      if (form.registration && !_autoReg || id === 'f-from' || id === 'f-to') applyTrackDraft(form.registration)
    })
  })
  root.querySelector('#f-fn')?.addEventListener('blur', () => tryAutoFillAircraft())
  root.querySelector('#f-date')?.addEventListener('change', () => tryAutoFillAircraft())

  // ── Step 2 — time calc ───────────────────────
  const blockVal  = root.querySelector('#c-block')
  const flightVal = root.querySelector('#c-flight')
  const nightInp  = root.querySelector('#f-night')

  function recalc() {
    const out = root.querySelector('#f-out')?.value
    const off = root.querySelector('#f-off')?.value
    const on  = root.querySelector('#f-on')?.value
    const inT = root.querySelector('#f-in')?.value

    if (isValidHm(out) && isValidHm(inT)) {
      const bt = diffMin(out, inT)
      form.blockTime = bt
      if (blockVal) blockVal.textContent = minHm(bt)

      // Night time 用 Block time 區間（OUT→IN）計算
      if (!nightInp?.dataset.manual) {
        const date = root.querySelector('#f-date')?.value || form.date
        const from = root.querySelector('#f-from')?.value || form.from
        const to   = root.querySelector('#f-to')?.value   || form.to
        if (date && from && to) {
          try {
            const nt = calcNightTime(date, normalizeHm(out), normalizeHm(inT), from, to)
            form.nightTime = nt
            if (nightInp && !nightInp.dataset.manual) nightInp.value = minHm(nt)
          } catch (_) {}
        }
      }
    }
    if (isValidHm(off) && isValidHm(on)) {
      const ft = diffMin(off, on)
      form.flightTime = ft
      if (flightVal) flightVal.textContent = minHm(ft)
    }
  }

  const OOOI_IDS = ['f-out', 'f-off', 'f-on', 'f-in']
  OOOI_IDS.forEach((id, i) => {
    const input = root.querySelector(`#${id}`)
    input?.addEventListener('input', e => {
      // 純數字 + 限 4 碼（避免貼上或某些鍵盤帶入非數字字元）
      e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4)
      e.target.classList.remove('est')
      autoTimes.delete(e.target.id)
      recalc()
      if (e.target.value.length === 4) {
        const nextId = OOOI_IDS[i + 1]
        if (nextId) root.querySelector(`#${nextId}`)?.focus()
        else e.target.blur()
      }
    })
  })
  nightInp?.addEventListener('input', () => { nightInp.dataset.manual = '1' })

  // ── Step 3 — registration select ─────────────
  root.querySelector('#f-reg')?.addEventListener('change', e => {
    _autoReg = ''
    form.registration = e.target.value
    form.aircraftType = getTrustedType(e.target.value, getCustomAircraft())
    const el = root.querySelector('#f-type-display')
    if (el) el.textContent = form.aircraftType || '—'
    setAircraftStatus(root, 'idle')
    clearAutoTimes({ force: true })
    applyTrackDraft(form.registration)
  })

  // ── Step 3 — approach select ──────────────────
  root.querySelector('#f-approach')?.addEventListener('change', e => {
    form.approachType = e.target.value
  })

  // ── Step 4 — toggles ─────────────────────────
  root.querySelectorAll('[data-toggle]').forEach(row => {
    row.addEventListener('click', () => {
      const key = row.dataset.toggle
      form[key] = !form[key]
      row.dataset.val = form[key] ? '1' : '0'
      row.querySelector('.hub-toggle-switch')?.classList.toggle('on', form[key])
    })
  })

  // ── Step 3 — Aircraft quick-add ──────────────
  root.querySelector('#btn-add-ac')?.addEventListener('click', () => {
    showAircraftQuickAdd(root, form)
  })

  // ── Step 5 — crew slots ───────────────────────
  root.querySelectorAll('.crew-slot').forEach((slot, idx) => {
    slot.addEventListener('click', () => {
      activeSlotIdx = idx
      openSheet(sheetEl, sheetSearch, sheetList, crewSlots, idx)
    })
  })

  root.querySelector('#sheet-close')?.addEventListener('click', () => closeSheet(sheetEl))
  sheetEl?.addEventListener('click', e => { if (e.target === sheetEl) closeSheet(sheetEl) })

  // Crew quick-add in sheet
  root.querySelector('#sheet-add-crew')?.addEventListener('click', () => {
    showCrewQuickAdd(sheetList, crewSlots, activeSlotIdx, sheetSearch)
  })

  sheetSearch?.addEventListener('input', () => {
    renderSheetList(sheetList, crewSlots, activeSlotIdx, sheetSearch.value)
  })

  sheetList?.addEventListener('click', e => {
    const item = e.target.closest('.sheet-crew-item')
    if (!item) return
    const id     = item.dataset.id
    const crew   = state.crew || []
    const person = crew.find(c => c.id === id)
    if (!person || activeSlotIdx < 0) return

    // Toggle: tap same person again → remove from slot
    if (crewSlots[activeSlotIdx]?.id === id) {
      crewSlots[activeSlotIdx] = null
    } else {
      // Remove from any other slot if already assigned there
      for (let i = 0; i < crewSlots.length; i++) {
        if (crewSlots[i]?.id === id) crewSlots[i] = null
      }
      crewSlots[activeSlotIdx] = person
    }
    closeSheet(sheetEl)
    renderCrewSlots(root, crewSlots)
  })

  // ── 步驟標籤自由跳轉 ─────────────────────────
  root.querySelectorAll('.step-lbl').forEach((lbl, idx) => {
    lbl.addEventListener('click', () => {
      leaveStep()  // 儲存目前步驟資料
      currentStep = idx
      goToStep(root, currentStep, wizSteps)
      updateNav(root, currentStep, btnBack, btnNext)
      setWizardError(root, '')
    })
  })

  // Initial state
  updateNav(root, 0, btnBack, btnNext)
  renderSheetList(sheetList, crewSlots, -1, '')

  sched = { key: selectedKey(), depMs: prefill.depMs }

  // 已有 fn+date 來源（Roster 補記錄按鈕 / PegaSys 連結）但沒帶機號 → 立即查
  if (prefill.flightNumber && prefill.date && !prefill.registration) {
    tryAutoFillAircraft({ quiet: false })
  }

  // Pre-fill cockpit crew from roster URL params (PegaSys bookmarklet)
  _autofillCockpit(prefill.rosterCrew, crewSlots, root, renderCrewSlots)

  // 來自 Roster「補記錄」深連結（帶 act=activityId）→ 按需抓該班 crew 自動帶入
  if (prefill.activityId && prefill.from && prefill.to) {
    _crewAutofillPromise = (async () => {
      setCrewStatus(root, 'loading')
      try {
        const byRoute = await fetchCrewForActivity(state.user.uid, prefill.activityId)
        const cockpit = byRoute[`${prefill.from}>${prefill.to}`] || []
        if (!cockpit.length) { setCrewStatus(root, 'empty'); return }
        const n = await _autofillCockpitFlow(cockpit, crewSlots, root, renderCrewSlots)
        setCrewStatus(root, 'done', n)
      } catch (e) {
        setCrewStatus(root, e.code === 'no_creds' ? 'no-creds' : 'error')
      } finally {
        _crewAutofillPromise = null
      }
    })()
  }

  // 載入 Roster 選擇器（若已有 prefill 則隱藏）
  _loadRosterPicker(root, form, prefill, async (leg) => {
    const cached = getCachedAddFlightData(state.user.uid, leg.enrichKey)
    const cachedCockpit = cached?.status === 'ready' ? cached.data?.cockpit : null

    clearAutoTimes({ force: true })
    sched = { key: selectedKey(), depMs: leg.depMs }
    // 背景暖機只預載 crew；機號在選定航班後才按需查一次
    tryAutoFillAircraft({ quiet: false })

    // 按需抓「該班」crew → 自動帶入駕駛艙（PIC 第一）；過程顯示狀態
    if (cachedCockpit?.length) {
      setCrewStatus(root, 'loading')
      const n = await _autofillCockpitFlow(cachedCockpit, crewSlots, root, renderCrewSlots)
      setCrewStatus(root, 'done', n)
      return
    }
    if (!leg.activityId) { setCrewStatus(root, 'manual'); return }
    setCrewStatus(root, 'loading')
    showToast('讀取組員中…')
    _crewAutofillPromise = (async () => {
      try {
        const byRoute = await fetchCrewForActivity(state.user.uid, leg.activityId)
        const cockpit = byRoute[`${leg.from}>${leg.to}`] || []
        if (!cockpit.length) { setCrewStatus(root, 'empty'); showToast('查無此航班組員資料'); return }
        const n = await _autofillCockpitFlow(cockpit, crewSlots, root, renderCrewSlots)
        setCrewStatus(root, 'done', n)
      } catch (e) {
        setCrewStatus(root, e.code === 'no_creds' ? 'no-creds' : 'error')
        showToast(e.code === 'no_creds' ? '未設定 PegaSys 帳密' : '組員讀取失敗', 'error')
      } finally {
        _crewAutofillPromise = null
      }
    })()
  })
}

// ── Roster Picker ─────────────────────────────

const _RP_MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
function _rpFmtDate(iso) {
  const [, m, d] = iso.split('-')
  return `${_RP_MON[parseInt(m,10)-1]} ${parseInt(d,10)}`
}

async function _loadRosterPicker(root, form, prefill, onPick) {
  const section = root.querySelector('#rp-section')
  const listEl  = root.querySelector('#rp-list')
  if (!section || !listEl) return

  // Came from Roster "補記錄" button — already prefilled, hide picker
  if (prefill.flightNumber) { section.remove(); return }

  let legs
  try { legs = await getRecentLegsForPicker(state.user.uid) } catch {}

  if (!legs?.length) { section.remove(); return }

  const legByKey = new Map()
  listEl.innerHTML = legs.map((lg, i) => {
    const key = lg.enrichKey || String(i)
    legByKey.set(key, lg)
    const ready = lg.enrichStatus === 'ready'
    const loading = lg.enrichStatus === 'loading'
    const enrichBadge = ready
      ? '<span style="font-size:9px;font-weight:800;color:var(--green,#1a7838);margin-left:6px">READY</span>'
      : loading
        ? '<span style="font-size:9px;font-weight:800;color:var(--text-faint);margin-left:6px">LOADING</span>'
        : ''
    return `
    <div class="rp-row${lg.logged ? ' rp-logged' : ''}"
         data-key="${key}"
         data-fn="${lg.flightNumber}" data-date="${lg.dateIso}"
         data-roster-date="${lg.rosterDate || lg.dateIso}"
         data-std="${lg.stdLocal || ''}"
         data-from="${lg.from}" data-to="${lg.to}" data-act="${lg.activityId || ''}">
      <span class="rp-fn">${lg.flightNumber}${enrichBadge}</span>
      <span class="rp-route">${lg.from}&nbsp;→&nbsp;${lg.to}</span>
      <span class="rp-meta">${_rpFmtDate(lg.dateIso)}${lg.stdLocal ? ' · ' + lg.stdLocal + 'L' : ''}</span>
      ${lg.logged ? '<span class="rp-check">✓</span>' : ''}
    </div>`
  }).join('')

  listEl.querySelectorAll('.rp-row').forEach(row => {
    row.addEventListener('click', () => {
      const leg = legByKey.get(row.dataset.key) || {}
      const fn   = row.dataset.fn
      const date = row.dataset.date
      const rosterDate = row.dataset.rosterDate || date
      const from = row.dataset.from
      const to   = row.dataset.to

      form.flightNumber = fn
      form.date         = date
      form.rosterDate   = rosterDate
      form.from         = from
      form.to           = to

      const q = s => root.querySelector(s)
      const el = q('#f-fn'); if (el) el.value = fn
      const ed = q('#f-date'); if (ed) ed.value = date
      const ef = q('#f-from'); if (ef) ef.value = from
      const et = q('#f-to');   if (et) et.value = to

      // Highlight selected row
      listEl.querySelectorAll('.rp-row').forEach(r => r.classList.remove('rp-selected'))
      row.classList.add('rp-selected')

      onPick({ fn, date, rosterDate, from, to, depMs: leg.depMs, activityId: row.dataset.act || null, enrichKey: leg.enrichKey || '' })
    })
  })
}

// ── Sheet ─────────────────────────────────────

function openSheet(sheetEl, searchEl, listEl, crewSlots, slotIdx) {
  if (!sheetEl) return
  sheetEl.classList.add('open')
  if (searchEl) { searchEl.value = ''; setTimeout(() => searchEl.focus(), 100) }
  renderSheetList(listEl, crewSlots, slotIdx, '')
}

function closeSheet(sheetEl) {
  sheetEl?.classList.remove('open')
}

function renderSheetList(listEl, crewSlots, slotIdx, query) {
  if (!listEl) return
  listEl.scrollTop = 0
  const q    = (query || '').toLowerCase().trim()
  // 只顯示 Active 機師（搜尋時也只在 Active 裡找）
  const crew = (state.crew || []).filter(c => isCrewActive(c))
  const list = q ? crew.filter(c => crewMatchesQuery(c, q)) : crew

  if (list.length === 0) {
    listEl.innerHTML = `<div style="padding:24px;text-align:center;color:var(--text-faint);font-size:13px">
      ${q ? 'No crew found' : 'No crew yet. Tap ＋ to add.'}
    </div>`
    return
  }

  const currentId = slotIdx >= 0 ? crewSlots[slotIdx]?.id : null
  listEl.innerHTML = list.map(c => {
    const checked  = c.id === currentId
    const nick = crewNickname(c)
    return `<div class="sheet-crew-item" data-id="${_esc(c.id)}">
      ${crewAvatarHtml(c, 16)}
      <div class="sci-name">${_esc(crewFullName(c))}${nick ? ` <span style="color:var(--text-dim)">(${_esc(nick)})</span>` : ''}
        <span style="font-size:11px;color:var(--text-dim);display:block">${_esc(crewMeta(c))}</span>
      </div>
      ${checked ? '<span class="sci-check">✓</span>' : ''}
    </div>`
  }).join('')
}

// ── Crew slots display ────────────────────────

function renderCrewSlots(root, crewSlots) {
  crewSlots.forEach((person, i) => {
    const slot    = root.querySelector(`.crew-slot[data-slot="${i}"]`)
    if (!slot) return
    const avatarEl = slot.querySelector('.crew-avatar')
    const nameEl   = slot.querySelector('.crew-name-val')
    if (person) {
      slot.classList.add('filled')
      if (avatarEl) avatarEl.textContent = initials2(person)
      if (nameEl) nameEl.textContent = crewLabel(person)
    } else {
      slot.classList.remove('filled')
      if (avatarEl) avatarEl.textContent = String(i + 1)
      if (nameEl)   nameEl.textContent   = 'Tap to assign'
    }
  })
}

// ── Navigation ────────────────────────────────

function goToStep(root, step, wizSteps) {
  if (wizSteps) wizSteps.style.transform = `translateX(-${step * 100}%)`

  root.querySelectorAll('.prog-seg').forEach((seg, i) => {
    seg.className = 'prog-seg' +
      (i < step ? ' done' : i === step ? ' active' : '')
  })
  root.querySelectorAll('.step-lbl').forEach((lbl, i) => {
    lbl.className = 'step-lbl' +
      (i < step ? ' done' : i === step ? ' active' : '')
  })
}

function updateNav(root, step, btnBack, btnNext) {
  if (btnBack) btnBack.style.display = step > 0 ? '' : 'none'
  if (!btnNext) return
  if (step === TOTAL - 1) {
    btnNext.textContent = 'SAVE'
    btnNext.classList.add('save')
  } else {
    btnNext.textContent = 'Continue'
    btnNext.classList.remove('save')
  }
}

function setWizardError(root, message) {
  const el = root.querySelector('#wizard-error')
  if (!el) return
  el.textContent = message || ''
  el.classList.toggle('show', Boolean(message))
}

// ── Validate ──────────────────────────────────

function validateStep(root, form, step) {
  if (step === 0) {
    const date = root.querySelector('#f-date')?.value
    const from = root.querySelector('#f-from')?.value
    const to   = root.querySelector('#f-to')?.value
    if (!date)        { setWizardError(root, 'Please enter a date.'); showToast('Please enter a date', 'error'); return false }
    if (!from || !to) { setWizardError(root, 'Please enter departure and arrival airports.'); showToast('Please enter departure and arrival airports', 'error'); return false }
  }
  if (step === 1) {
    const out = root.querySelector('#f-out')?.value
    const inT = root.querySelector('#f-in')?.value
    if (!isValidHm(out) || !isValidHm(inT)) {
      setWizardError(root, 'Please enter OUT and IN times in HHMM format.')
      showToast('Please enter OUT / IN times (HHMM)', 'error'); return false
    }
  }
  if (step === 1 && ['f-off', 'f-on'].some(id => { const v = root.querySelector(`#${id}`)?.value; return v && !isValidHm(v) })) {
    setWizardError(root, 'OFF / ON times must be HHMM.')
    showToast('OFF / ON times must be HHMM', 'error'); return false
  }
  setWizardError(root, '')
  return true
}

// ── Collect ───────────────────────────────────

function collectStep(root, form, step, depMs = null) {
  if (step === 0) {
    form.date         = root.querySelector('#f-date')?.value || ''
    form.flightNumber = _normalizeFlightNumber(root.querySelector('#f-fn')?.value || '')
    form.from         = (root.querySelector('#f-from')?.value || '').toUpperCase()
    form.to           = (root.querySelector('#f-to')?.value || '').toUpperCase()
    const fnEl = root.querySelector('#f-fn')
    if (fnEl) fnEl.value = form.flightNumber
  }
  if (step === 1) {
    form.outTime  = normalizeHm(root.querySelector('#f-out')?.value || '')
    form.offTime  = normalizeHm(root.querySelector('#f-off')?.value || '')
    form.onTime   = normalizeHm(root.querySelector('#f-on')?.value  || '')
    form.inTime   = normalizeHm(root.querySelector('#f-in')?.value  || '')
    // 紀錄日期以 OUT 為準（見 PILOT_LOGBOOK_SPEC.md），沒有 OUT 才看 OFF
    const actualDate = utcDateNear(depMs, form.outTime || form.offTime) ||
      _utcDateFromRosterUtcTime(form.rosterDate, form.outTime || form.offTime)
    if (actualDate) {
      form.date = actualDate
      const dateEl = root.querySelector('#f-date')
      if (dateEl) dateEl.value = actualDate
    }
    const nightRaw = root.querySelector('#f-night')?.value
    if (nightRaw && isValidHm(nightRaw)) {
      form.nightTime = diffMin('00:00', normalizeHm(nightRaw))
    }
  }
  if (step === 2) {
    form.registration = root.querySelector('#f-reg')?.value || form.registration
    form.aircraftType = getTrustedType(form.registration, getCustomAircraft()) || form.aircraftType
    form.approachType = root.querySelector('#f-approach')?.value || ''
    form.runway       = (root.querySelector('#f-runway')?.value || '').toUpperCase()
  }
  if (step === 3) {
    form.totalPax           = parseInt(root.querySelector('#f-pax')?.value     || '0', 10)
    form.totalPayload       = parseFloat(root.querySelector('#f-payload')?.value || '0')
    form.flightPlanDistance = parseInt(root.querySelector('#f-dist')?.value    || '0', 10)
  }
}

// ── Save ──────────────────────────────────────

async function saveFlight(root, form, crewSlots, btn, ensureAircraft, getCrewAutofillPromise) {
  btn.disabled = true
  btn.textContent = 'Checking…'

  // Collect remaining steps
  collectStep(root, form, 2)
  collectStep(root, form, 3)

  try {
    const crewAutofill = getCrewAutofillPromise?.()
    if (crewAutofill) {
      btn.textContent = 'Fetching crew…'
      await crewAutofill.catch(() => {})
    }

    if (!form.registration && form.flightNumber && form.date && ensureAircraft) {
      btn.textContent = 'Fetching aircraft…'
      await ensureAircraft({ quiet: false })
      collectStep(root, form, 2)
    }

    // 有機號沒機型就先不存，免得存進空白或籠統的機型
    if (form.registration && !form.aircraftType) {
      showToast('請先確認機型', 'error')
      const ask = root.querySelector('#aircraft-status')?.onclick
      if (ask) ask()
      else showAircraftQuickAdd(root, form, { reg: form.registration })
      btn.disabled = false
      btn.textContent = 'SAVE'
      btn.classList.add('save')
      return
    }

    // Build crew arrays from slots after any pending roster autofill finishes.
    form.crew      = crewSlots.filter(Boolean).map(c => c.id)
    form.crewNames = crewSlots.filter(Boolean).map(c => `${c.firstName} ${c.lastName}`)

    // ── Duplicate flight detection ─────────────
    if (form.date) {
      const sameDay = await getFlightsByDate(state.user.uid, form.date)
      const dup = sameDay.find(f =>
        f.flightNumber === form.flightNumber &&
        f.from         === form.from &&
        f.to           === form.to
      )
      if (dup) {
        const go = confirm(
          `Duplicate detected:\n${form.date}  ${form.flightNumber || '—'}  ${form.from || '?'} → ${form.to || '?'}\n\nThis flight appears to already exist. Save anyway?`
        )
        if (!go) {
          btn.disabled = false
          btn.textContent = 'SAVE'
          btn.classList.add('save')
          return
        }
      }
    }

    const flightId = await addFlight(state.user.uid, form)
    invalidateStats()
    invalidateRosterLoggedFlights()
    // 背景抓取 ADS-B track，不等結果、不阻擋 UI
    backgroundFetchAndSaveTrack(state.user.uid, flightId, form).catch(() => {})
    showToast('✓ Saved', 'success')
    navigate('list')
  } catch (e) {
    showToast(e.message || 'Save failed', 'error')
    btn.disabled = false
    btn.textContent = 'SAVE'
    btn.classList.add('save')
  }
}

// ── HTML Builders ─────────────────────────────

function buildHTML(form) {
  return `
    <div class="page">
      <div class="topbar">
        <button class="topbar-action" id="btn-cancel" style="font-size:20px;color:var(--text-dim)">✕</button>
        <div class="topbar-title" style="font-family:var(--font-mono);font-size:12px;letter-spacing:0.14em">LOG FLIGHT</div>
        <div style="width:44px"></div>
      </div>

      <div class="wizard">
        <div class="wizard-progress">
          ${[...Array(TOTAL)].map((_, i) =>
            `<div class="prog-seg ${i === 0 ? 'active' : ''}"></div>`
          ).join('')}
        </div>

        <div class="step-labels">
          ${STEP_LABELS.map((lbl, i) =>
            `<button type="button" class="step-lbl ${i === 0 ? 'active' : ''}" aria-label="Go to ${lbl} step">
              <span class="step-lbl-num">${i + 1}</span>
              <span class="step-lbl-text">${lbl}</span>
            </button>`
          ).join('')}
        </div>

        <div class="wizard-steps-port">
          <div class="wizard-steps" id="wizard-steps">
            ${step1Html(form)}
            ${step2Html(form)}
            ${step3Html(form)}
            ${step4Html(form)}
            ${step5Html()}
          </div>
        </div>

        <div class="step-nav">
          <div class="wizard-error" id="wizard-error" aria-live="polite"></div>
          <button class="btn-wiz-back" id="btn-wiz-back" style="display:none">← Back</button>
          <button class="btn-wiz-next" id="btn-wiz-next">Continue</button>
        </div>
      </div>
    </div>

    ${crewSheetHtml()}
    ${airportDatalistHtml()}
  `
}

// ── Step 1: Route ─────────────────────────────

function step1Html(form) {
  return `
    <div class="wizard-step" data-step="0">
      <div class="step-head">
        <div class="step-num">01 / 05</div>
        <div class="step-title">Route</div>
      </div>

      <div id="rp-section" class="rp-section">
        <div class="rp-header">Roster Flights</div>
        <div id="rp-list" class="rp-list">
          <div class="rp-loading"><div class="loader" style="width:18px;height:18px;border-width:2px"></div></div>
        </div>
      </div>

      <div class="input-row">
        <span class="row-icon">📅</span>
        <div class="row-lbl">
          Date
          <div class="row-sub">UTC</div>
        </div>
        <input class="date-input" id="f-date" type="date" value="${_esc(form.date)}">
      </div>

      <div class="input-row">
        <span class="row-icon">✈</span>
        <div class="row-lbl">Flight No.</div>
        <input class="inline-input" id="f-fn" type="text"
               placeholder="JX761" value="${_esc(form.flightNumber)}"
               autocomplete="off" autocorrect="off" autocapitalize="characters">
      </div>

      <div class="input-row">
        <span class="row-icon">🛫</span>
        <div class="row-lbl">From</div>
        <input class="inline-input" id="f-from" type="text"
               placeholder="TPE" value="${_esc(form.from)}"
               maxlength="4" list="airport-list" autocomplete="off" autocapitalize="characters">
      </div>

      <div class="input-row">
        <span class="row-icon">🛬</span>
        <div class="row-lbl">To</div>
        <input class="inline-input" id="f-to" type="text"
               placeholder="NRT" value="${_esc(form.to)}"
               maxlength="4" list="airport-list" autocomplete="off" autocapitalize="characters">
      </div>
    </div>`
}

// ── Step 2: Times ─────────────────────────────

function step2Html(form) {
  const cells = [
    { key: 'out', dot: 'dot-out', label: 'OUT', val: form.outTime },
    { key: 'off', dot: 'dot-off', label: 'OFF', val: form.offTime },
    { key: 'on',  dot: 'dot-on',  label: 'ON',  val: form.onTime  },
    { key: 'in',  dot: 'dot-in',  label: 'IN',  val: form.inTime  },
  ]
  return `
    <div class="wizard-step" data-step="1">
      <div class="step-head">
        <div class="step-num">02 / 05</div>
        <div class="step-title">Times</div>
      </div>

      <div class="oooi-grid">
        ${cells.map(o => `
          <div class="oooi-cell">
            <div class="oooi-label">
              <div class="oooi-dot ${o.dot}"></div>
              ${o.label}
            </div>
            <input class="oooi-input" id="f-${o.key}"
                   type="text" inputmode="numeric"
                   placeholder="HHMM" maxlength="4"
                   value="${o.val || ''}">
          </div>`).join('')}
      </div>
      <div id="times-status" class="times-status" style="display:none" aria-live="polite"></div>

      <div class="calc-strip">
        <div class="calc-box">
          <div class="calc-lbl">Block</div>
          <div class="calc-val" id="c-block">—:——</div>
        </div>
        <div class="calc-box">
          <div class="calc-lbl">Flight</div>
          <div class="calc-val" id="c-flight">—:——</div>
        </div>
        <div class="calc-box">
          <div class="calc-lbl">Night</div>
          <input class="night-input" id="f-night"
                 type="text" inputmode="numeric"
                 placeholder="auto" maxlength="4">
        </div>
      </div>
    </div>`
}

// ── Step 3: Aircraft ──────────────────────────

function step3Html(form) {
  // 顯示 Active 飛機 + localStorage 自訂機號
  const activeRegs   = ALL_REGISTRATIONS.filter(r => isAircraftActive(r))
  const customAC     = getCustomAircraft()
  const regOptions   = activeRegs.map(r => {
    const type = getTypeByReg(r)
    const sel  = r === form.registration ? ' selected' : ''
    return `<option value="${r}"${sel}>${r} — ${type}</option>`
  }).join('')
  const customOptions = customAC.map(a => {
    const sel = a.reg === form.registration ? ' selected' : ''
    return `<option value="${_esc(a.reg)}"${sel}>${_esc(a.reg)} — ${_esc(a.type)}</option>`
  }).join('')

  const approachOptions = APPROACH_TYPES.map(a => {
    const sel = a === form.approachType ? ' selected' : ''
    return `<option value="${a}"${sel}>${a}</option>`
  }).join('')

  return `
    <div class="wizard-step" data-step="2">
      <div class="step-head">
        <div class="step-num">03 / 05</div>
        <div class="step-title">Aircraft</div>
      </div>

      <div class="input-row">
        <span class="row-icon">🪪</span>
        <div class="row-lbl">Registration</div>
        <div style="display:flex;align-items:center;gap:6px;flex:1;min-width:0">
          <select class="inline-select" id="f-reg" style="flex:1;min-width:0">
            <option value="">—</option>
            ${regOptions}
            ${customOptions}
          </select>
          <button class="wiz-inline-add" id="btn-add-ac" title="Add Aircraft" style="margin-left:0">＋</button>
        </div>
      </div>

      <div class="input-row">
        <span class="row-icon">🛩</span>
        <div class="row-lbl">Type</div>
        <span id="f-type-display" style="font-family:var(--font-mono);font-size:16px;font-weight:700;color:var(--text)">${_esc(form.aircraftType || '—')}</span>
      </div>

      <div id="aircraft-status" style="display:none;font-size:12.5px;font-weight:600;margin:0 0 12px;padding:9px 12px;border-radius:8px;background:var(--surface-2,rgba(0,0,0,.04))"></div>

      <div class="input-row">
        <span class="row-icon">🛬</span>
        <div class="row-lbl">Approach</div>
        <select class="inline-select" id="f-approach">
          <option value="">—</option>
          ${approachOptions}
        </select>
      </div>

      <div class="input-row">
        <span class="row-icon">🏁</span>
        <div class="row-lbl">Runway</div>
        <input class="inline-input" id="f-runway" type="text"
               placeholder="05L" maxlength="4"
               value="${form.runway}" autocapitalize="characters"
               autocomplete="off">
      </div>
    </div>`
}

// ── Step 4: Piloting ──────────────────────────

function step4Html(form) {
  const toggles = [
    { id: 'pfTakeoff', label: 'PF Takeoff' },
    { id: 'pfLanding', label: 'PF Landing' },
    { id: 'pic',       label: 'PIC' },
    { id: 'autoland',  label: 'Autoland' },
    { id: 'goAround',  label: 'Go-Around' },
    { id: 'diverted',  label: 'Diverted' },
  ]
  return `
    <div class="wizard-step" data-step="3">
      <div class="step-head">
        <div class="step-num">04 / 05</div>
        <div class="step-title">Piloting</div>
      </div>

      <div class="dash-card" style="padding:4px 16px;margin:4px 0">
        ${toggles.map(t => `
          <div class="edit-toggle-row" data-toggle="${t.id}" data-val="${form[t.id] ? '1' : '0'}">
            <span class="edit-toggle-lbl">${t.label}</span>
            <div class="hub-toggle-switch ${form[t.id] ? 'on' : ''}"></div>
          </div>`).join('')}
      </div>

      <div style="font-size:10px;letter-spacing:0.1em;text-transform:uppercase;
                  color:var(--text-dim);margin:20px 0 8px">Load</div>
      <div class="num-grid">
        <div class="num-box">
          <div class="num-box-lbl">PAX</div>
          <input class="num-box-input" id="f-pax" type="number"
                 inputmode="numeric" placeholder="0" min="0"
                 value="${form.totalPax || ''}">
          <div class="num-box-unit">passengers</div>
        </div>
        <div class="num-box">
          <div class="num-box-lbl">Payload</div>
          <input class="num-box-input" id="f-payload" type="number"
                 inputmode="decimal" placeholder="0.0" step="0.1" min="0"
                 value="${form.totalPayload || ''}">
          <div class="num-box-unit">tonnes</div>
        </div>
        <div class="num-box" style="grid-column:1/-1">
          <div class="num-box-lbl">Distance</div>
          <input class="num-box-input" id="f-dist" type="number"
                 inputmode="numeric" placeholder="0" min="0"
                 value="${form.flightPlanDistance || ''}">
          <div class="num-box-unit">nautical miles</div>
        </div>
      </div>
    </div>`
}

// ── Step 5: Crew ──────────────────────────────

function step5Html() {
  return `
    <div class="wizard-step" data-step="4">
      <div class="step-head">
        <div class="step-num">05 / 05</div>
        <div class="step-title">Crew</div>
      </div>

      <div id="crew-status" style="display:none;font-size:12.5px;font-weight:600;margin:0 0 12px;padding:9px 12px;border-radius:8px;background:var(--surface-2,rgba(0,0,0,.04))"></div>

      <div class="crew-slots">
        ${CREW_ROLES.map((role, i) => `
          <div class="crew-slot" data-slot="${i}">
            <div class="crew-avatar">${i + 1}</div>
            <div class="crew-info">
              <div class="crew-role">${role}</div>
              <div class="crew-name-val">Tap to assign</div>
            </div>
            <span class="crew-chevron">›</span>
          </div>`).join('')}
      </div>

    </div>`
}

// ── Crew Bottom Sheet ─────────────────────────

function crewSheetHtml() {
  return `
    <div class="sheet-overlay crew-picker" id="crew-sheet">
      <div class="sheet">
        <div class="sheet-handle"></div>
        <div class="sheet-head">
          <div class="sheet-head-title">Select Crew</div>
          <button class="sheet-close" id="sheet-add-crew"
                  style="color:var(--accent);font-size:22px;margin-right:4px"
                  title="Add Crew Member">＋</button>
          <button class="sheet-close" id="sheet-close">✕</button>
        </div>
        <div class="sheet-search-wrap">
          <input class="sheet-search-input" id="sheet-search"
                 type="text" placeholder="Search by name, nickname or staff ID…"
                 autocomplete="off" autocorrect="off">
        </div>
        <div class="sheet-list" id="sheet-list"></div>
      </div>
    </div>`
}

// ── Utils ─────────────────────────────────────

function minHm(min) {
  if (min == null || isNaN(min)) return '—:——'
  const h = Math.floor(min / 60)
  const m = min % 60
  return `${h}:${String(m).padStart(2, '0')}`
}

function initials2(person) {
  if (!person) return '?'
  return `${person.firstName?.[0] || ''}${person.lastName?.[0] || ''}`.toUpperCase() || '?'
}

/** Convert 2-letter ISO country code to flag emoji, or return null */
function flagEmoji(cc) {
  if (!cc || cc.length !== 2) return null
  const c = cc.toUpperCase()
  if (!/^[A-Z]{2}$/.test(c)) return null
  return [...c].map(x => String.fromCodePoint(0x1F1E6 + x.charCodeAt(0) - 65)).join('')
}

/** Flag circle if nationality set, otherwise SVG person icon */
function crewAvatarHtml(person, size = 16) {
  const flag = flagEmoji(person?.nationality)
  if (flag) {
    return `<div class="sci-avatar" style="font-size:20px;background:none;border:none;overflow:visible">${flag}</div>`
  }
  return `<div class="sci-avatar"><svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm0 10c-4.4 0-8 2-8 4v1h16v-1c0-2-3.6-4-8-4z"/></svg></div>`
}

// ── Aircraft Quick-Add ─────────────────────────

/** 新機號但外部機型不明確：在狀態列提示，點一下確認 */
function askAircraftType(root, form, reg, hint = '') {
  const el = root.querySelector('#aircraft-status')
  setAircraftStatus(root, 'confirm', `${reg} 是新機號${hint ? `，外部資料只寫「${hint}」` : ''}。點這裡確認機型`)
  if (el) el.onclick = () => showAircraftQuickAdd(root, form, { reg, hint })
}

function showAircraftQuickAdd(root, form, { reg: askReg = '', hint = '' } = {}) {
  const overlay = document.createElement('div')
  overlay.className = 'modal-overlay'
  overlay.style.zIndex = '10001'
  overlay.innerHTML = `
    <div class="modal-sheet">
      <div class="modal-handle"></div>
      <div class="modal-title">${askReg ? 'Confirm Aircraft Type' : 'Add Aircraft'}</div>
      <div class="form-group">
        <label class="form-label">Registration</label>
        <input class="form-input mono" id="qac-reg" type="text"
               placeholder="B-12345" autocapitalize="characters" autocomplete="off">
      </div>
      <div class="form-group">
        <label class="form-label">Type</label>
        <input class="form-input mono" id="qac-type" type="text" list="qac-types"
               placeholder="A321-252NX" autocomplete="off">
        <datalist id="qac-types">${KNOWN_TYPES.map(t => `<option value="${t}">`).join('')}</datalist>
      </div>
      <button class="btn btn-primary btn-full" id="qac-save">${askReg ? 'Confirm' : 'Add'}</button>
    </div>`
  document.body.appendChild(overlay)
  if (askReg) {
    overlay.querySelector('#qac-reg').value = askReg
    overlay.querySelector('#qac-reg').readOnly = true
    // ICAO 代碼 A21N 在星宇就是 A321-252NX；仍由使用者按下確認
    if (/^A21N$/i.test(hint)) overlay.querySelector('#qac-type').value = 'A321-252NX'
  }
  setTimeout(() => overlay.querySelector(askReg ? '#qac-type' : '#qac-reg')?.focus(), 50)

  overlay.querySelector('#qac-save').addEventListener('click', async () => {
    const reg  = (overlay.querySelector('#qac-reg').value  || '').trim().toUpperCase()
    // 已有的機號沿用清單裡的機型，不另存一筆
    const known = getTrustedType(reg, getCustomAircraft())
    const type  = known || (overlay.querySelector('#qac-type').value || '').trim()
    if (!reg || !type) { showToast('Registration and type required', 'error'); return }

    try {
      await addCustomAircraftEntry(reg, type, { confirmed: true })
    } catch (_) {
      showToast('Save failed', 'error')
      return
    }

    // Append to Registration select and select it
    const sel = root.querySelector('#f-reg')
    if (sel) {
      const existing = sel.querySelector(`option[value="${reg}"]`)
      if (existing) existing.remove()
      const opt = document.createElement('option')
      opt.value = reg
      opt.textContent = `${reg} — ${type}`
      opt.selected = true
      sel.appendChild(opt)
      // 只是確認同一架的機型時，不清掉已推算的時間
      if (!askReg) sel.dispatchEvent(new Event('change'))
    }
    form.registration = reg
    form.aircraftType = type
    const typeEl = root.querySelector('#f-type-display')
    if (typeEl) typeEl.textContent = type
    setAircraftStatus(root, 'done', reg)

    overlay.remove()
    showToast(known ? '此機號已在清單，已直接選取' : 'Aircraft added', 'success')
  })

  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove() })
}

// ── Crew Quick-Add ─────────────────────────────

function showCrewQuickAdd(listEl, crewSlots, slotIdx, searchEl) {
  let _natCode = ''

  const overlay = document.createElement('div')
  overlay.className = 'modal-overlay'
  overlay.style.zIndex = '10001'
  overlay.innerHTML = `
    <div class="modal-sheet">
      <div class="modal-handle"></div>
      <div class="modal-title">Add Crew Member</div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">First Name</label>
          <input class="form-input" id="qc-first" type="text">
        </div>
        <div class="form-group">
          <label class="form-label">Last Name</label>
          <input class="form-input" id="qc-last" type="text">
        </div>
      </div>
      <div class="form-group">
        <label class="form-label" for="qc-nick">Nickname (optional)</label>
        <input class="form-input" id="qc-nick" type="text" maxlength="${CREW_NICKNAME_MAX}"
               placeholder="e.g. Ace" autocomplete="off">
      </div>
      <div class="form-group">
        <label class="form-label">Position</label>
        <select class="form-select" id="qc-pos">
          <option value="">— Select —</option>
          ${['FO','SFO','CA','Check Captain','Student Pilot','Other'].map(p =>
            `<option value="${p}">${p}</option>`
          ).join('')}
        </select>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">Employee ID</label>
          <input class="form-input mono" id="qc-empid" type="text">
        </div>
        <div class="form-group">
          <label class="form-label">Licence No.</label>
          <input class="form-input mono" id="qc-lic" type="text">
        </div>
      </div>
      <div class="form-group">
        <label class="form-label">Nationality</label>
        <button class="form-picker-btn" id="qc-nat-btn" type="button">
          <span id="qc-nat-display" style="color:var(--text-faint)">Tap to select…</span>
        </button>
      </div>
      <button class="btn btn-primary btn-full" id="qc-save">Add</button>
    </div>`
  document.body.appendChild(overlay)
  setTimeout(() => overlay.querySelector('#qc-first')?.focus(), 50)

  overlay.querySelector('#qc-nat-btn').addEventListener('click', () => {
    showCountryPicker(_natCode, (code, name) => {
      _natCode = code
      const flagCp = [...code].map(x => String.fromCodePoint(0x1F1E6 + x.charCodeAt(0) - 65)).join('')
      const display = overlay.querySelector('#qc-nat-display')
      if (display) {
        display.textContent = `${flagCp}  ${name}`
        display.style.color = 'var(--text)'
      }
    })
  })

  overlay.querySelector('#qc-save').addEventListener('click', async () => {
    const first = (overlay.querySelector('#qc-first').value || '').trim()
    const last  = (overlay.querySelector('#qc-last').value  || '').trim()
    const nick  = normalizeCrewNickname(overlay.querySelector('#qc-nick').value)
    const pos   = overlay.querySelector('#qc-pos').value
    const empId = (overlay.querySelector('#qc-empid').value || '').trim()
    const lic   = (overlay.querySelector('#qc-lic').value   || '').trim()
    if (!first && !last) { showToast('Name is required', 'error'); return }

    // ── Duplicate crew detection ───────────────
    const existingCrew = state.crew || []
    const dupByEmpId = empId && existingCrew.find(c => c.employeeId && c.employeeId === empId)
    const dupByName  = existingCrew.find(c =>
      `${c.firstName} ${c.lastName}`.toLowerCase() === `${first} ${last}`.toLowerCase()
    )
    if (dupByEmpId) {
      showToast(`Employee ID "${empId}" already exists`, 'error'); return
    }
    if (dupByName) {
      const go = confirm(`A crew member named "${first} ${last}" already exists. Add anyway?`)
      if (!go) return
    }

    const id   = `crew_${Date.now()}`
    const data = {
      firstName: first, lastName: last, nickname: nick, position: pos, active: true,
      ...(empId    && { employeeId: empId }),
      ...(lic      && { licenceNumber: lic }),
      ...(_natCode && { nationality: _natCode }),
    }
    try {
      await saveCrew(state.user.uid, id, data)
      state.crew = [...(state.crew || []), { id, ...data }]
      overlay.remove()
      renderSheetList(listEl, crewSlots, slotIdx, searchEl?.value || '')
      showToast('Crew member added', 'success')
    } catch (e) {
      showToast('Add failed', 'error')
    }
  })

  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove() })
}

// ── Airport Datalist ──────────────────────────

function airportDatalistHtml() {
  const options = ALL_AIRPORT_CODES.map(code =>
    `<option value="${code}">`
  ).join('')
  return `<datalist id="airport-list">${options}</datalist>`
}
