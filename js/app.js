// ══════════════════════════════════════════════
// Pilot Logbook — Main App Router
// ══════════════════════════════════════════════
import { initFirebase, onAuth,
         handleRedirectResult }  from './auth.js'
import { initDb }                from './db.js'
import { state, setUser,
         setProfile, setCrew,
         setAircraftSettings,
         setCustomAircraft }     from './state.js'
import { getProfile, getCrew,
         getAircraftSettings,
         getCustomAircraftList,
         updateCustomAircraft } from './db.js'
import { dedupeCustomAircraft }  from './data/fleet.js'
import { renderLogin }           from './pages/login.js'
import { renderDashboard }       from './pages/dashboard.js'
import { renderList }            from './pages/list.js'
import { renderAdd }             from './pages/add.js'
import { renderDetail }          from './pages/detail.js'
import { renderSettings }        from './pages/settings.js'
import { renderRoster,
         warmRosterCache,
         warmRosterService,
         warmAddFlightData }      from './pages/roster.js'
import { renderCrewDetail }      from './pages/crew-detail.js'
import { renderAirplaneDetail }  from './pages/airplane-detail.js'
import { renderExperience }      from './pages/experience.js'

const root = document.getElementById('app')
let _swReloading = false

function reloadForAppUpdate() {
  if (_swReloading) return
  _swReloading = true
  setTimeout(() => window.location.reload(), 300)
}

// ── Init ──────────────────────────────────────

async function init() {
  // Register service worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('controllerchange', reloadForAppUpdate)
    // 新版 SW 接管後收到通知 → 強制重載以載入最新程式碼
    navigator.serviceWorker.addEventListener('message', event => {
      if (event.data?.type === 'SW_UPDATED') {
        console.log('[App] SW updated to', event.data.version, '- reloading...')
        reloadForAppUpdate()
      }
    })
    navigator.serviceWorker.register('./sw.js')
      .then(reg => {
        reg.update().catch(() => {})
        if (reg.waiting) reloadForAppUpdate()
      })
      .catch(() => {})
  }

  // Init Firebase
  initFirebase()
  initDb()

  // Handle OAuth redirect result (iOS)
  await handleRedirectResult()

  // Auth state listener
  onAuth(async user => {
    if (user) {
      setUser(user)
      await loadUserData(user.uid)
      // Route to list (or whatever hash says)
      const page = currentPage()
      if (!page || page === 'login') {
        navigate('dashboard')
      } else {
        router()
      }
    } else {
      setUser(null)
      renderLogin(root)
      hideSplash()
    }
  })
}

async function loadUserData(uid) {
  const [profile, crew, aircraftSettings, customAircraft] = await Promise.all([
    getProfile(uid).catch(() => null),
    getCrew(uid).catch(() => []),
    getAircraftSettings(uid).catch(() => ({})),
    getCustomAircraftList(uid).catch(() => []),
  ])
  if (profile)          setProfile(profile)
  if (crew)             setCrew(crew)
  if (aircraftSettings) setAircraftSettings(aircraftSettings)
  // 內建機隊已收錄的機號，自訂那筆就清掉；讀取失敗時清單為空，不會觸發寫回
  const ownAircraft = dedupeCustomAircraft(customAircraft)
  setCustomAircraft(ownAircraft)
  if (ownAircraft.length !== customAircraft.length) updateCustomAircraft(uid, l => l).then(setCustomAircraft).catch(() => {})

  // App 一開就 fire-and-forget 喚醒 Render（/health 不碰 PegaSys），等真正抓班表時已暖機
  warmRosterService().catch(() => {})
  // 靜默暖機 Roster 快取（不等待，不阻塞登入流程）
  warmRosterCache(uid).catch(() => {})
  warmAddFlightData(uid).catch(() => {})
}

// App 回到前台時補刷 Roster 快取
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.user?.uid) {
    warmRosterCache(state.user.uid).catch(() => {})
    warmAddFlightData(state.user.uid).catch(() => {})
  }
})

// ── Router ────────────────────────────────────

function currentPage() {
  const hash = location.hash.slice(1) || ''
  return hash.split('?')[0].split('/')[0]
}

function currentParams() {
  const hash  = location.hash.slice(1) || ''
  const parts = hash.split('?')[0].split('/')
  return parts.slice(1)
}

function router() {
  if (!state.user) { renderLogin(root); return }

  const page   = currentPage()
  const params = currentParams()

  hideSplash()

  switch (page) {
    case 'add':             renderAdd(root, params);            break
    case 'detail':          renderDetail(root, params);         break
    case 'roster':          renderRoster(root, params);          break
    case 'settings':        renderSettings(root, params);       break
    case 'list':            renderList(root, params);           break
    case 'crew-detail':     renderCrewDetail(root, params);     break
    case 'airplane-detail': renderAirplaneDetail(root, params); break
    case 'experience':      renderExperience(root, params);     break
    case 'dashboard':
    default:                renderDashboard(root, params);      break
  }
}

export function navigate(path) {
  location.hash = path
}

window.addEventListener('hashchange', () => {
  if (state.user) router()
})

// ── Visual viewport (mobile keyboard) ─────────
// 把目前可視區高度 / 位移同步成 CSS 變數，讓搜尋中的 Hub 與 Crew 選單
// 能貼著鍵盤上緣顯示。沒有 visualViewport 的瀏覽器退回 window.innerHeight。

function syncViewportVars() {
  const vv    = window.visualViewport
  const style = document.documentElement.style
  style.setProperty('--vv-h',   `${Math.round(vv ? vv.height : window.innerHeight)}px`)
  style.setProperty('--vv-top', `${Math.round(vv ? vv.offsetTop : 0)}px`)
}

syncViewportVars()
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', syncViewportVars)
  window.visualViewport.addEventListener('scroll', syncViewportVars)
} else {
  window.addEventListener('resize', syncViewportVars)
}

// ── Splash ────────────────────────────────────

function hideSplash() {
  const splash = document.getElementById('splash')
  if (splash) {
    splash.style.opacity = '0'
    splash.style.transition = 'opacity 0.3s'
    setTimeout(() => splash.remove(), 300)
  }
}

// ── Toast ─────────────────────────────────────

export function showToast(message, type = '') {
  const existing = document.querySelector('.toast')
  if (existing) existing.remove()

  const toast = document.createElement('div')
  toast.className = `toast ${type}`
  toast.textContent = message
  document.body.appendChild(toast)
  setTimeout(() => {
    toast.style.opacity = '0'
    toast.style.transition = 'opacity 0.3s'
    setTimeout(() => toast.remove(), 300)
  }, 2500)
}

// ── Start ─────────────────────────────────────

init().catch(e => {
  console.error('App init error:', e)
  root.innerHTML = `
    <div style="display:flex;flex-direction:column;align-items:center;
                justify-content:center;height:100%;gap:16px;color:#e04040;padding:32px;text-align:center">
      <div style="font-size:32px">⚠</div>
      <div style="font-size:16px">Initialization failed</div>
      <div style="font-size:12px;color:#6888a0">${e.message}</div>
      <div style="font-size:12px;color:#6888a0">Please check Firebase config in js/config.js</div>
    </div>`
  hideSplash()
})
