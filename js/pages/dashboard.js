// ══════════════════════════════════════════════
// Dashboard — Pilot Home Screen
// ══════════════════════════════════════════════
import { getAllFlights, saveProfile,
         dismissPendingLeg }            from '../db.js'
import { state, setProfile }            from '../state.js'
import { fmtDuration }                  from '../utils/time.js'
import { navigate, showToast }          from '../app.js'
import { AIRLINES, getAirlineLogoUrl,
         getAirlineByIata }             from '../data/airlines.js'
import { navIcon }                      from '../ui/nav-icons.js'
import { FTL_LIMITS, FTD_REGS, levelOf,
         projectFtl }                   from '../utils/ftl.js'
import { ftlHeadlineHtml, ftlMoreHtml, ftlNotesHtml,
         limitText, md }                from '../ui/ftl-card.js'
import { pendingLegs, addFlightPath }    from '../utils/pending.js'
import { getCachedRoster, warmRosterCache } from './roster.js'

const _esc = v => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

// ── Main render ───────────────────────────────

export async function renderDashboard(root) {
  root.innerHTML = buildShell()
  attachNav(root)

  try {
    const uid     = state.user.uid
    const flights = await getAllFlights(uid)
    const stats   = computeDashStats(flights)
    Object.assign(stats, computeFtl(uid, flights), { pending: computePending(uid, flights) })
    renderAll(root, stats, flights)

    // 班表若在背景更新，只重畫用到班表的兩張卡
    // page 是這次畫的；離開再回來時已換新頁，舊回呼不可用舊紀錄覆蓋
    const page = root.querySelector('#dash-page')
    warmRosterCache(uid).then(() => {
      const card = page?.isConnected && page.querySelector('#dash-ftl')
      if (!card || (getCachedRoster(uid)?.t || null) === stats.rosterAt) return
      Object.assign(stats, computeFtl(uid, flights), { pending: computePending(uid, flights) })
      card.outerHTML = ftlHtml(stats)
      renderPending(page, stats)
    }).catch(() => {})
  } catch (e) {
    root.querySelector('#dash-scroll').innerHTML =
      `<div class="empty-state"><div class="empty-state-icon">⚠</div>
       <div class="empty-state-title">Load failed</div>
       <div class="empty-state-sub">${e.message}</div></div>`
  }
}

// ── Shell ─────────────────────────────────────

function buildShell() {
  return `
    <div class="page" id="dash-page">
      <div class="scroll" id="dash-scroll" style="padding-top:var(--safe-top)">
        <div class="list-loading"><div class="loader"></div></div>
      </div>
      ${bottomNav()}
    </div>`
}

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
        <button class="nav-item ${i.id === 'dashboard' ? 'active' : ''}"
                data-nav="${i.id}">
          <span class="nav-icon">${navIcon(i.id)}</span>
          <span>${i.label}</span>
        </button>`).join('')}
    </nav>`
}

function attachNav(root) {
  root.querySelectorAll('[data-nav]').forEach(btn => {
    btn.addEventListener('click', () => navigate(btn.dataset.nav))
  })
}

// ── Compute ───────────────────────────────────

function computeDashStats(flights) {
  const real    = flights.filter(f => !FTD_REGS.has(f.registration))

  // Totals
  let block = 0, pfTo = 0, pfLdg = 0, picBlock = 0
  const airports = new Set()
  const byType   = {}

  for (const f of real) {
    block += f.blockTime || 0
    if (f.pfTakeoff) pfTo++
    if (f.pfLanding) pfLdg++
    if (f.pic)        picBlock += f.blockTime || 0
    if (f.from) airports.add(f.from)
    if (f.to)   airports.add(f.to)

    const t = f.aircraftType || 'Unknown'
    if (!byType[t]) byType[t] = { block: 0, sectors: 0 }
    byType[t].block   += f.blockTime || 0
    byType[t].sectors += 1
  }

  // Currency (last 3 PF T/O and PF LDG, 90-day rule)
  const lastToFlights  = real.filter(f => f.pfTakeoff).slice(0, 3)
  const lastLdgFlights = real.filter(f => f.pfLanding).slice(0, 3)

  const toExp  = currencyExpiry(lastToFlights)
  const ldgExp = currencyExpiry(lastLdgFlights)

  // Recent flights (last 8)
  const recentFlights = real.slice(0, 8)

  // Monthly hours (last 6 months)
  const monthly = buildMonthly(real, 6)

  return {
    sectors: real.length,
    block,
    pfTo,
    pfLdg,
    picBlock,
    airports: airports.size,
    lastToFlights,
    lastLdgFlights,
    toExp,
    ldgExp,
    recentFlights,
    monthly,
    byType,
  }
}

function currencyExpiry(last3) {
  if (last3.length < 3) return null
  const oldest = last3[2].date
  const [y, m, d] = oldest.split('-').map(Number)
  const exp = new Date(Date.UTC(y, m - 1, d) + 90 * 86400000)
  return exp
}

function buildMonthly(flights, months) {
  const result = []
  const now   = new Date()
  for (let i = months - 1; i >= 0; i--) {
    const d  = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1))
    const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
    const label = d.toLocaleString('en', { month: 'short', timeZone: 'UTC' })
    const block = flights
      .filter(f => (f.date || '').startsWith(ym))
      .reduce((s, f) => s + (f.blockTime || 0), 0)
    result.push({ ym, label, block, isCurrent: i === 0 })
  }
  return result
}

// ── Render ────────────────────────────────────

function renderAll(root, s, flights) {
  const prof       = state.profile || {}
  const name       = prof.name || state.user?.displayName || '—'
  const airline    = prof.airline    || ''
  const airlineIata = prof.airlineIata || ''

  const scroll = root.querySelector('#dash-scroll')
  if (!scroll) return

  scroll.innerHTML = `
    ${heroHtml(name, airline, airlineIata, s)}
    <div id="dash-pending"></div>
    ${statsGridHtml(s)}
    ${ftlHtml(s)}
    ${currencyHtml(s)}
    ${recentFlightsHtml(s.recentFlights)}
    ${monthlyHtml(s.monthly)}
    ${fleetHtml(s.byType)}
    <div style="height:24px"></div>
  `

  renderPending(scroll, s)

  // Recent flight rows
  scroll.querySelectorAll('.recent-row').forEach(row => {
    row.addEventListener('click', () => navigate('detail/' + row.dataset.id))
  })

  // View All / nav buttons inside scroll content
  scroll.querySelectorAll('[data-nav]').forEach(btn => {
    btn.addEventListener('click', () => navigate(btn.dataset.nav))
  })

  // Airline logo tap → picker
  const logoBtnEl = scroll.querySelector('#dash-logo-btn')
  if (logoBtnEl) {
    // Load tail image programmatically so we can handle errors cleanly
    if (airlineIata) {
      const img = document.createElement('img')
      img.src = getAirlineLogoUrl(airlineIata)
      img.style.cssText = 'width:100%;height:100%;object-fit:contain'
      img.onerror = () => { logoBtnEl.innerHTML = '<span style="font-size:24px">✈</span>' }
      logoBtnEl.innerHTML = ''
      logoBtnEl.appendChild(img)
    }
    logoBtnEl.addEventListener('click', () => _showAirlinePicker(airlineIata, root, s))
  }
}

// ── Hero ──────────────────────────────────────

function formatPilotName(name) {
  if (!name) return '—'
  // "Chang, Po-Kang" → "PO-KANG CHANG"
  if (name.includes(',')) {
    const [last, first] = name.split(',').map(s => s.trim())
    return `${first} ${last}`.toUpperCase()
  }
  return name.toUpperCase()
}

function heroHtml(name, airline, airlineIata, s) {
  const displayName = formatPilotName(name)
  return `
    <div class="dash-hero">
      <div class="dash-airline-logo" id="dash-logo-btn" style="cursor:pointer;overflow:hidden;padding:0;display:flex;align-items:center;justify-content:center">
        <span style="font-size:24px">✈</span>
      </div>
      <div class="dash-pilot-info">
        <div class="dash-pilot-name">${displayName}</div>
        ${airline ? `<div class="dash-airline-name">${airline}</div>` : '<div class="dash-airline-name" style="color:var(--text-faint);font-size:11px">Tap logo to select airline</div>'}
      </div>
      <div class="dash-grand-total">
        <div class="dash-gt-value">${fmtDuration(s.block)}</div>
        <div class="dash-gt-label">Grand Total</div>
      </div>
    </div>`
}

// ── Airline Picker ────────────────────────────

function _showAirlinePicker(currentIata, root, s) {
  let filteredAirlines = AIRLINES

  const overlay = document.createElement('div')
  overlay.className = 'airline-picker-overlay'
  overlay.innerHTML = `
    <div class="airline-picker-topbar">
      <button class="airline-picker-cancel" id="ap-cancel">Cancel</button>
      <div class="airline-picker-title">Select Airline</div>
      <div style="width:64px"></div>
    </div>
    <div class="airline-picker-search-bar" style="border-top:none;border-bottom:1px solid var(--border)">
      <input class="airline-picker-search" id="ap-search"
             type="text" placeholder="Search by code or name"
             autocomplete="off" autocorrect="off" autocapitalize="off">
    </div>
    <div class="airline-picker-grid" id="ap-grid">
      ${_airlineGridHtml(AIRLINES, currentIata)}
    </div>`
  document.body.appendChild(overlay)

  // Cancel
  overlay.querySelector('#ap-cancel').addEventListener('click', () => overlay.remove())

  // Search
  overlay.querySelector('#ap-search').addEventListener('input', e => {
    const q = e.target.value.toLowerCase().trim()
    filteredAirlines = q
      ? AIRLINES.filter(a =>
          a.iata.toLowerCase().includes(q) ||
          a.name.toLowerCase().includes(q)
        )
      : AIRLINES
    overlay.querySelector('#ap-grid').innerHTML = _airlineGridHtml(filteredAirlines, currentIata)
    attachGridClicks()
  })

  function _loadImagesInGrid(gridEl) {
    gridEl.querySelectorAll('.airline-card-img-wrap').forEach(wrap => {
      const iata = wrap.dataset.iata
      if (!iata) return
      const img = document.createElement('img')
      img.src = getAirlineLogoUrl(iata)
      img.style.cssText = 'width:100%;height:100%;object-fit:contain;position:absolute;inset:0;border-radius:8px'
      img.onload = () => {
        const f = wrap.querySelector('.airline-card-fallback')
        if (f) f.style.display = 'none'
      }
      img.onerror = () => img.remove()
      wrap.style.position = 'relative'
      wrap.appendChild(img)
    })
  }

  function attachGridClicks() {
    const gridEl = overlay.querySelector('#ap-grid')
    if (gridEl) _loadImagesInGrid(gridEl)

    overlay.querySelectorAll('.airline-card').forEach(card => {
      card.addEventListener('click', async () => {
        const iata    = card.dataset.iata
        const airline = getAirlineByIata(iata)
        if (!airline) return
        overlay.remove()
        const newProfile = {
          ...(state.profile || {}),
          airlineIata: iata,
          airline:     airline.name,
        }
        try {
          await saveProfile(state.user.uid, { airlineIata: iata, airline: airline.name })
          setProfile(newProfile)
          showToast('Airline updated', 'success')
          renderAll(root, s, [])
        } catch (e) {
          showToast('Save failed', 'error')
        }
      })
    })
  }

  attachGridClicks()
}

function _airlineGridHtml(airlines, currentIata) {
  if (!airlines.length) {
    return `<div style="grid-column:1/-1;text-align:center;padding:40px 0;color:var(--text-dim)">No airlines found</div>`
  }
  return airlines.map(a => `
    <div class="airline-card ${a.iata === currentIata ? 'selected' : ''}" data-iata="${a.iata}">
      <div class="airline-card-img-wrap" data-iata="${a.iata}">
        <div class="airline-card-fallback">${a.iata}</div>
      </div>
      <div class="airline-card-iata">${a.iata}</div>
      <div class="airline-card-name">${a.name}</div>
    </div>`).join('')
}

// ── Stats Grid ────────────────────────────────

function statsGridHtml(s) {
  const nonPic = s.block - s.picBlock
  const cells = [
    { icon: '✈', value: fmtNum(s.sectors), label: 'Flights' },
    { icon: '📍', value: fmtNum(s.airports), label: 'Unique Airports' },
    { icon: '↑', value: fmtNum(s.pfTo), label: 'Takeoffs' },
    { icon: '↓', value: fmtNum(s.pfLdg), label: 'Landings' },
    { icon: '★', value: fmtDuration(s.picBlock), label: 'PIC Hours' },
    { icon: '👤', value: fmtDuration(nonPic), label: 'Non-PIC Hours' },
  ]
  return `
    <div class="dash-stats-grid">
      ${cells.map(c => `
        <div class="dash-stat-card">
          <div class="dash-stat-icon">${c.icon}</div>
          <div class="dash-stat-value">${c.value}</div>
          <div class="dash-stat-label">${c.label}</div>
        </div>`).join('')}
    </div>`
}

// ── Flight Time Limits ────────────────────────
// 上限與口徑見 js/utils/ftl.js（FOM 4.7.5）
const LIMIT_LABELS = { d7: '7 Days', d30: '30 Days', d90: '90 Days', m12: '12 Months' }

function ftlHtml(s) {
  const now = s.ftl.days[0].sums
  return `
    <div class="dash-card" id="dash-ftl">
      <div class="dash-section-title">FLIGHT TIME LIMITS</div>
      ${ftlHeadlineHtml(s.ftl)}
      ${ftlMoreHtml(s.ftl)}
      ${FTL_LIMITS.map(l => `
        <div class="act-row">
          <span class="act-label">${LIMIT_LABELS[l.id]}</span>
          <div class="act-bar-bg">
            <div class="act-bar-fill ftl-bar-${levelOf(now[l.id], l)}" style="width:${Math.min(100, Math.round(now[l.id] / l.capMin * 100))}%"></div>
          </div>
          <span class="act-val ftl-val">${limitText(now[l.id], l)}</span>
        </div>`).join('')}
      ${ftlNotesHtml(s.ftl, s.rosterAt)}
    </div>`
}

function computeFtl(uid, flights) {
  const roster = getCachedRoster(uid)
  return { ftl: projectFtl({ flights, pairings: roster?.pairings }), rosterAt: roster?.t || null }
}

// ── Pending confirmation ──────────────────────
// 已落地未登錄的班；按「確認」帶入新增頁，使用者核對並 SAVE 後才寫入
const PENDING_SHOWN = 6

function computePending(uid, flights) {
  return pendingLegs({
    flights, pairings: getCachedRoster(uid)?.pairings, dismissed: state.profile?.pendingDismissed || [],
  })
}

function renderPending(scope, s) {
  const box = scope.querySelector('#dash-pending')
  if (!box) return
  const list = s.pending || []
  const more = list.length - PENDING_SHOWN
  box.innerHTML = !list.length ? '' : `
    <div class="dash-card">
      <div class="dash-section-title">待確認航班 ${list.length}</div>
      ${list.slice(0, PENDING_SHOWN).map((l, i) => `
        <div class="pend-row">
          <div class="recent-date">${md(l.day)}</div>
          <div class="recent-route">
            <span class="recent-airports">${_esc(l.from)} → ${_esc(l.to)}</span>
            <span class="recent-fn">${_esc(l.flightNumber)}</span>
          </div>
          <button class="pend-skip" data-skip="${i}" aria-label="${_esc(l.flightNumber)} 不用記">不用記</button>
          <button class="btn btn-sm btn-primary" data-confirm="${i}">確認</button>
        </div>`).join('')}
      ${more > 0 ? `<div class="ftl-notes">另有 ${more} 班，確認後依序顯示</div>` : ''}
    </div>`

  box.querySelectorAll('[data-confirm]').forEach(b =>
    b.addEventListener('click', () => navigate(addFlightPath(list[b.dataset.confirm]))))
  box.querySelectorAll('[data-skip]').forEach(b => b.addEventListener('click', async () => {
    const l = list[b.dataset.skip]
    if (!confirm(`${md(l.day)} ${l.flightNumber} ${l.from} → ${l.to}\n不列入待確認？（之後仍可從班表補記錄）`)) return
    b.disabled = true
    try {
      await dismissPendingLeg(state.user.uid, l.key)
      setProfile({ ...(state.profile || {}), pendingDismissed: [...(state.profile?.pendingDismissed || []), l.key] })
      s.pending = s.pending.filter(x => x.key !== l.key)   // 等待期間清單可能已更新
      renderPending(scope, s)
    } catch (e) {
      b.disabled = false
      showToast('儲存失敗，請再試一次', 'error')
    }
  }))
}

// ── Currency ──────────────────────────────────

function currencyHtml(s) {
  const fmt = (f) => {
    const [, m, d] = (f.date || '').split('-')
    const months = ['','Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
    return `${parseInt(d, 10)} ${months[parseInt(m, 10)]} ${f.from || '?'} ${f.flightNumber || ''}`
  }

  const expStr = (exp) => {
    if (!exp) return '—'
    // exp 是失效日（第 90 天，當天已不合格）；最後一個合格日是 exp 前一天
    const now           = new Date()
    const todayMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
    const lastValidMs   = exp.getTime() - 86400000
    const daysLeft       = Math.floor((lastValidMs - todayMidnight) / 86400000)
    const dateStr = exp.toLocaleDateString('en', {
      day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC'
    })
    const color = daysLeft <= 30 ? 'var(--red)' : daysLeft <= 60 ? 'var(--amber)' : 'var(--green)'
    return `<span style="color:${color}">${dateStr}<br>${daysLeft >= 0 ? daysLeft + ' days to go' : 'EXPIRED'}</span>`
  }

  const toCount  = s.lastToFlights.length
  const ldgCount = s.lastLdgFlights.length
  const toOk     = toCount >= 3
  const ldgOk    = ldgCount >= 3

  return `
    <div class="dash-card">
      <div class="dash-section-title">CURRENCY</div>
      <div class="curr-grid">
        <div class="curr-col">
          <div class="curr-head">
            <span class="curr-icon">↑</span>
            <span class="curr-type">TAKEOFFS</span>
            <span class="curr-count" style="color:${toOk?'var(--green)':'var(--amber)'}">${toCount}/3</span>
          </div>
          ${s.lastToFlights.map(f => `<div class="curr-item">${fmt(f)}</div>`).join('')}
          <div class="curr-expiry">${expStr(s.toExp)}</div>
        </div>
        <div class="curr-col">
          <div class="curr-head">
            <span class="curr-icon">↓</span>
            <span class="curr-type">LANDINGS</span>
            <span class="curr-count" style="color:${ldgOk?'var(--green)':'var(--amber)'}">${ldgCount}/3</span>
          </div>
          ${s.lastLdgFlights.map(f => `<div class="curr-item">${fmt(f)}</div>`).join('')}
          <div class="curr-expiry">${expStr(s.ldgExp)}</div>
        </div>
      </div>
    </div>`
}

// ── Recent Flights ────────────────────────────

function recentFlightsHtml(flights) {
  if (!flights.length) return ''
  return `
    <div class="dash-card">
      <div class="dash-section-header">
        <div class="dash-section-title">RECENT FLIGHTS</div>
        <button class="dash-view-all" data-nav="list">View All</button>
      </div>
      ${flights.map(f => {
        const [, mo, d] = (f.date || '').split('-')
        const months = ['','Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
        const dateLbl = mo && d ? `${parseInt(d,10)} ${months[parseInt(mo,10)]}` : f.date || ''
        return `
          <div class="recent-row" data-id="${f.id}">
            <div class="recent-date">${dateLbl}</div>
            <div class="recent-route">
              <span class="recent-airports">${f.from || '?'} → ${f.to || '?'}</span>
              <span class="recent-fn">${f.flightNumber || ''}</span>
            </div>
            <div class="recent-block">${fmtDuration(f.blockTime)}</div>
          </div>`
      }).join('')}
    </div>`
}

// ── Monthly Hours ─────────────────────────────

function monthlyHtml(monthly) {
  const max = Math.max(...monthly.map(m => m.block), 1)
  return `
    <div class="dash-card">
      <div class="dash-section-title">MONTHLY HOURS</div>
      <div class="month-chart">
        ${monthly.map(m => {
          const pct = Math.round(m.block / max * 100)
          return `
            <div class="month-col ${m.isCurrent ? 'current' : ''}">
              <div class="month-val">${m.block ? fmtDuration(m.block) : ''}</div>
              <div class="month-bar-wrap">
                <div class="month-bar" style="height:${pct}%"></div>
              </div>
              <div class="month-label">${m.label}</div>
            </div>`
        }).join('')}
      </div>
    </div>`
}

// ── Fleet Experience ──────────────────────────

function fleetHtml(byType) {
  const types = Object.entries(byType)
    .filter(([t]) => t !== 'DA40-NG-FTD' && t !== 'DA42-NG-FTD')
    .sort((a, b) => b[1].block - a[1].block)

  if (!types.length) return ''
  return `
    <div class="dash-card">
      <div class="dash-section-title">FLEET EXPERIENCE</div>
      <div class="fleet-grid">
        ${types.map(([type, d]) => `
          <div class="fleet-card">
            <div class="fleet-type">${type}</div>
            <div class="fleet-stats">
              <div>
                <div class="fleet-val">${fmtDuration(d.block)}</div>
                <div class="fleet-lbl">hours</div>
              </div>
              <div>
                <div class="fleet-val">${fmtNum(d.sectors)}</div>
                <div class="fleet-lbl">flights</div>
              </div>
            </div>
          </div>`).join('')}
      </div>
    </div>`
}

// ── Utils ─────────────────────────────────────

function fmtNum(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}
