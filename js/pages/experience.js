// ══════════════════════════════════════════════
// 應徵用時數表：CSV + 可列印頁（內容用英文，方便直接交給航空公司）
// ══════════════════════════════════════════════
import { getAllFlights }       from '../db.js'
import { state }               from '../state.js'
import { navigate, showToast } from '../app.js'
import { buildExperience, experienceCsv, fmtHm, COLUMNS } from '../utils/experience.js'

const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

export async function renderExperience(root) {
  root.innerHTML = `
    <div class="page exp-page">
      <div class="topbar exp-noprint">
        <button class="topbar-action btn-back" id="exp-back" aria-label="返回">‹</button>
        <div class="topbar-title" style="text-align:center">Experience</div>
        <div style="width:44px"></div>
      </div>
      <div class="scroll" id="exp-scroll"><div class="list-loading"><div class="loader"></div></div></div>
    </div>`
  root.querySelector('#exp-back').addEventListener('click', () => navigate('settings'))

  const scroll = root.querySelector('#exp-scroll')
  try {
    const name = state.profile?.name || state.user?.displayName || ''
    const x    = buildExperience(await getAllFlights(state.user.uid))
    if (!scroll.isConnected) return
    scroll.innerHTML = `
      <div class="exp-actions exp-noprint">
        <button class="btn btn-primary" id="exp-csv">下載 CSV</button>
        <button class="btn btn-secondary" id="exp-print">列印／存成 PDF</button>
      </div>
      ${sheetHtml(x, name)}`
    scroll.querySelector('#exp-csv').addEventListener('click', () => downloadCsv(x, name))
    scroll.querySelector('#exp-print').addEventListener('click', () => window.print())
  } catch (e) {
    scroll.innerHTML = `<div class="empty-state"><div class="empty-state-title">Load failed</div>
      <div class="empty-state-sub">${esc(e.message)}</div></div>`
  }
}

function tableHtml(x, key) {
  const cells = r => COLUMNS.map(([k]) => `<td>${k === 'sectors' ? r[k] : fmtHm(r[k])}</td>`).join('')
  return `
    <div class="exp-table-wrap">
      <table class="exp-table">
        <thead><tr><th>Aircraft</th>${COLUMNS.map(c => `<th>${c[1]}</th>`).join('')}</tr></thead>
        <tbody>${x.types.filter(t => t[key].sectors).map(t =>
          `<tr><th>${esc(t.type)}</th>${cells(t[key])}</tr>`).join('')}</tbody>
        <tfoot><tr><th>Total</th>${cells(x.total[key])}</tr></tfoot>
      </table>
    </div>`
}

function sheetHtml(x, name) {
  return `
    <article class="exp-sheet" lang="en">
      <h1>Pilot Flight Experience</h1>
      <p class="exp-meta">${esc(name)}<br>As of ${x.asOf}${x.lastFlight ? ` · Last logged flight ${x.lastFlight}` : ''}</p>
      <h2>Career</h2>
      ${tableHtml(x, 'all')}
      <h2>Last 12 months <small>${x.from} to ${x.asOf}</small></h2>
      ${tableHtml(x, 'm12')}
      <p class="exp-foot">
        Block time in HH:MM, from personal logbook.
        SIC: non-PIC time on multi-pilot types. Other: non-PIC time on other types (dual instruction).
        Night: outside civil twilight.${x.sim.sectors ? ` Simulator ${fmtHm(x.sim.total)} not included.` : ''}
      </p>
      ${x.notes.nightMissing ? `<p class="exp-foot exp-noprint">${x.notes.nightMissing} 筆沒有起降時間，無法確認夜航，以 0 計。</p>` : ''}
    </article>`
}

function downloadCsv(x, name) {
  try {
    const url = URL.createObjectURL(new Blob([experienceCsv(x, name)], { type: 'text/csv;charset=utf-8' }))
    const a   = document.createElement('a')
    a.href     = url
    a.download = `flight_experience_${x.asOf}.csv`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 10000)
  } catch (e) {
    showToast('Export failed: ' + e.message, 'error')
  }
}
