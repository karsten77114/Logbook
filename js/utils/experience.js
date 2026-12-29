// ══════════════════════════════════════════════
// 應徵用時數表（純函式）
// ══════════════════════════════════════════════
import { isSimulator, flightEntry, taipeiDay, windowStart } from './ftl.js'

const M12 = { months: 12 }

/** 兩人制機型：非 PIC 時數列為 SIC。其他機型的非 PIC 多為受訓，另列 Other，不併入 SIC。 */
export function isMultiPilotType(type) {
  return /^(ATR|A3\d\d|A2\dN|7\d7|B7\d[\dA-Z]|E1\d\d|E2\d\d|CRJ|DHC-?8|Q400)/i.test(type || '')
}

const blank = () => ({ sectors: 0, total: 0, pic: 0, sic: 0, other: 0, night: 0 })

function add(row, f, multi) {
  const block = Number(f.blockTime) || 0
  row.sectors += 1
  row.total   += block
  if (f.pic)      row.pic   += block
  else if (multi) row.sic   += block
  else            row.other += block
  row.night += Math.min(Number(f.nightTime) || 0, block)
}

export function buildExperience(flights, nowMs = Date.now()) {
  const asOf  = taipeiDay(nowMs)
  const from  = windowStart(M12, asOf)
  const types = new Map()
  const total = { all: blank(), m12: blank() }
  const sim   = { sectors: 0, total: 0 }
  const notes = { nightCapped: 0, nightMissing: 0 }
  let lastFlight = ''

  for (const f of flights) {
    if (isSimulator(f)) {
      sim.sectors += 1
      sim.total   += Number(f.blockTime) || 0
      continue
    }
    const { day } = flightEntry(f)
    if (!day || day > asOf) continue
    if (day > lastFlight) lastFlight = day

    const type  = f.aircraftType || 'Unknown'
    const multi = isMultiPilotType(type)
    if (!types.has(type)) types.set(type, { type, all: blank(), m12: blank() })
    const t = types.get(type)
    add(t.all, f, multi); add(total.all, f, multi)
    if (day >= from) { add(t.m12, f, multi); add(total.m12, f, multi) }

    if ((Number(f.nightTime) || 0) > (Number(f.blockTime) || 0)) notes.nightCapped += 1
    if (!f.nightTime && !(f.offTime && f.onTime)) notes.nightMissing += 1
  }

  return {
    asOf, from, lastFlight, sim, notes, total,
    types: [...types.values()].sort((a, b) => b.all.total - a.all.total),
  }
}

export function fmtHm(min) {
  return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`
}

export const COLUMNS = [
  ['total', 'Total'], ['pic', 'PIC'], ['sic', 'SIC'],
  ['night', 'Night'], ['other', 'Other'], ['sectors', 'Sectors'],
]

// 開頭為 = + - @ 的文字會被試算表當成公式
function csvCell(v) {
  let s = String(v)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function experienceCsv(x, name = '') {
  const cells = row => COLUMNS.map(([k]) => (k === 'sectors' ? row[k] : fmtHm(row[k])))
  const rows = [
    ['Pilot Flight Experience Summary'],
    ['Name', name],
    ['As of', x.asOf],
    ['Last logged flight', x.lastFlight],
    ['Time basis', 'Block time, HH:MM'],
    [],
    ['Period', 'Aircraft type', ...COLUMNS.map(c => c[1])],
  ]
  for (const [key, label] of [['all', 'Career'], ['m12', `Last 12 months (from ${x.from})`]]) {
    for (const t of x.types) if (t[key].sectors) rows.push([label, t.type, ...cells(t[key])])
    rows.push([label, 'TOTAL', ...cells(x.total[key])])
  }
  if (x.sim.sectors) rows.push([], ['Simulator (not included above)', '', fmtHm(x.sim.total)])
  return '\uFEFF' + rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n'
}
