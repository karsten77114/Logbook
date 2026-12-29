// ══════════════════════════════════════════════
// Settings Page
// ══════════════════════════════════════════════
import { getProfile, saveProfile,
         getAllFlights }                        from '../db.js'
import { logout }                              from '../auth.js'
import { state, setProfile }                   from '../state.js'
import { navigate, showToast }                 from '../app.js'
import { navIcon }                             from '../ui/nav-icons.js'

export async function renderSettings(root) {
  root.innerHTML = buildShell()
  attachNav(root)
  await loadData(root)
}

function buildShell() {
  return `
    <div class="page">
      <div class="topbar">
        <div style="width:44px"></div>
        <div class="topbar-title" style="text-align:center">Settings</div>
        <div style="width:44px"></div>
      </div>

      <div class="scroll" id="settings-scroll">
        <div class="list-loading"><div class="loader"></div></div>
      </div>

      <nav class="bottom-nav">
        <button class="nav-item" data-nav="dashboard">
          <span class="nav-icon">${navIcon('dashboard')}</span><span>Dashboard</span>
        </button>
        <button class="nav-item" data-nav="list">
          <span class="nav-icon">${navIcon('list')}</span><span>Flights</span>
        </button>
        <button class="nav-item" data-nav="roster">
          <span class="nav-icon">${navIcon('roster')}</span><span>Roster</span>
        </button>
        <button class="nav-item active" data-nav="settings">
          <span class="nav-icon">${navIcon('settings')}</span><span>Settings</span>
        </button>
      </nav>
    </div>`
}

function attachNav(root) {
  root.querySelectorAll('[data-nav]').forEach(btn => {
    btn.addEventListener('click', () => navigate(btn.dataset.nav))
  })
}

async function loadData(root) {
  const uid  = state.user.uid
  const prof = await getProfile(uid)
  if (prof) setProfile(prof)
  renderContent(root)
}

function renderContent(root) {
  const scroll = root.querySelector('#settings-scroll')
  const prof   = state.profile || {}

  scroll.innerHTML = `
    <!-- Profile -->
    <div class="settings-header">Profile</div>
    <div class="settings-section">
      <div class="settings-row" id="row-name">
        <span class="settings-row-label">Name</span>
        <span class="settings-row-value">${prof.name || 'Not set'}</span>
        <span class="settings-row-chevron">›</span>
      </div>
    </div>

    <!-- Data -->
    <div class="settings-header">Data Management</div>
    <div class="settings-section">
      <div class="settings-row" id="row-export">
        <span class="settings-row-label">Export Backup (JSON)</span>
        <span class="settings-row-chevron">›</span>
      </div>
      <div class="settings-row" id="row-experience">
        <span class="settings-row-label">Flight Experience (CSV / Print)</span>
        <span class="settings-row-chevron">›</span>
      </div>
      <div class="settings-row" id="row-import-tool">
        <span class="settings-row-label">Import Tool</span>
        <span class="settings-row-chevron">›</span>
      </div>
    </div>

    <!-- Account -->
    <div class="settings-header">Account</div>
    <div class="settings-section">
      <div class="settings-row" style="color:var(--text-dim)">
        <span class="settings-row-label">Signed in as</span>
        <span class="settings-row-value" style="font-size:12px">${state.user?.email || ''}</span>
      </div>
      <div class="settings-row" id="row-logout" style="color:var(--red)">
        <span class="settings-row-label">Sign Out</span>
      </div>
    </div>

    <!-- About -->
    <div class="settings-header">About</div>
    <div class="settings-section">
      <div class="settings-row" style="color:var(--text-dim)">
        <span class="settings-row-label">App Version</span>
        <span class="settings-row-value" id="row-version" style="font-family:var(--font-mono);font-size:13px">…</span>
      </div>
      <div id="row-version-note" class="settings-row" style="display:none;color:var(--accent);font-size:12px">
        <span class="settings-row-label" style="font-weight:600">⟳ 有新版待套用 — 完全關閉再重開 App</span>
      </div>
      <div class="settings-row" id="row-reload-latest">
        <span class="settings-row-label">Reload Latest App</span>
        <span class="settings-row-chevron">›</span>
      </div>
    </div>

    <div style="height:20px"></div>
  `

  attachSettingsEvents(root)
  fillVersion(root)
}

// 顯示目前「運行中」的 SW 版本：先問控制中的 SW，後備用 caches.keys()
async function getActiveVersion() {
  try {
    const sw = navigator.serviceWorker?.controller
    if (sw) {
      const v = await new Promise(resolve => {
        const ch = new MessageChannel()
        ch.port1.onmessage = e => resolve(e.data?.version)
        sw.postMessage({ type: 'GET_VERSION' }, [ch.port2])
        setTimeout(() => resolve(null), 800)
      })
      if (v) return v
    }
  } catch (_) {}
  try {
    const keys = await caches.keys()
    const vers = keys.filter(n => /^logbook-v\d+/.test(n))
                     .sort((a, b) => parseInt(b.replace(/\D/g, '')) - parseInt(a.replace(/\D/g, '')))
    if (vers.length) return vers[0]
  } catch (_) {}
  return null
}

async function fillVersion(root) {
  const el = root.querySelector('#row-version')
  if (!el) return
  const v = await getActiveVersion()
  el.textContent = v ? v.replace(/^logbook-/, '') : 'unknown'
  // 是否有等待套用的新 SW（skipWaiting 下通常即時接管，這裡保險檢查）
  try {
    const reg = await navigator.serviceWorker?.getRegistration()
    if (reg?.waiting || reg?.installing) {
      const note = root.querySelector('#row-version-note')
      if (note) note.style.display = ''
    }
  } catch (_) {}
}


function attachSettingsEvents(root) {
  // Name edit
  root.querySelector('#row-name')?.addEventListener('click', () => {
    showInputSheet(root, 'Name', state.profile?.name || '', async val => {
      await saveProfile(state.user.uid, { name: val })
      setProfile({ ...(state.profile || {}), name: val })
      renderContent(root)
    })
  })

  // Export
  root.querySelector('#row-export')?.addEventListener('click', async () => {
    try {
      const flights = await getAllFlights(state.user.uid)
      const blob = new Blob([JSON.stringify(flights, null, 2)], { type: 'application/json' })
      const url  = URL.createObjectURL(blob)
      const a    = document.createElement('a')
      a.href     = url
      a.download = `logbook_${new Date().toISOString().slice(0,10)}.json`
      a.click()
      URL.revokeObjectURL(url)
      showToast(`Exported ${flights.length} records`, 'success')
    } catch (e) {
      showToast('Export failed: ' + e.message, 'error')
    }
  })

  // 應徵用時數表
  root.querySelector('#row-experience')?.addEventListener('click', () => navigate('experience'))

  // Import tool
  root.querySelector('#row-import-tool')?.addEventListener('click', () => {
    window.open('tools/import.html', '_blank')
  })

  // Force app shell refresh
  root.querySelector('#row-reload-latest')?.addEventListener('click', async () => {
    try {
      showToast('Refreshing app…')
      if ('caches' in window) {
        const keys = await caches.keys()
        await Promise.all(keys.filter(k => /^logbook-v\d+/.test(k)).map(k => caches.delete(k)))
      }
      const reg = await navigator.serviceWorker?.getRegistration()
      await reg?.update?.()
    } catch (_) {
    } finally {
      window.location.reload()
    }
  })

  // Logout
  root.querySelector('#row-logout')?.addEventListener('click', () => {
    showConfirm('Sign out?', async () => {
      await logout()
      navigate('login')
    })
  })
}

// ── Sheets ─────────────────────────────────────

function showInputSheet(root, title, value, onSave) {
  const overlay = document.createElement('div')
  overlay.className = 'modal-overlay'
  overlay.innerHTML = `
    <div class="modal-sheet">
      <div class="modal-handle"></div>
      <div class="modal-title">${title}</div>
      <input class="form-input" id="sheet-input" type="text" value="${value}"
             style="font-size:16px">
      <button class="btn btn-primary btn-full" id="sheet-save">Save</button>
    </div>`
  document.body.appendChild(overlay)
  const inp = overlay.querySelector('#sheet-input')
  inp.focus(); inp.select()
  overlay.querySelector('#sheet-save').addEventListener('click', async () => {
    await onSave(inp.value.trim())
    overlay.remove()
    showToast('Saved', 'success')
  })
  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove() })
}


function showConfirm(message, onOk) {
  const overlay = document.createElement('div')
  overlay.className = 'modal-overlay'
  overlay.innerHTML = `
    <div class="modal-sheet" style="gap:16px">
      <div class="modal-handle"></div>
      <div style="text-align:center;font-size:15px;color:var(--text)">${message}</div>
      <button class="btn btn-primary btn-full" id="ok-btn">OK</button>
      <button class="btn btn-secondary btn-full" id="cancel-btn">Cancel</button>
    </div>`
  document.body.appendChild(overlay)
  overlay.querySelector('#ok-btn').addEventListener('click', () => { overlay.remove(); onOk() })
  overlay.querySelector('#cancel-btn').addEventListener('click', () => overlay.remove())
  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove() })
}
