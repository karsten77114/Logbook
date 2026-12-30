// 航跡推算時間回測：用已登錄、且存有航跡的紀錄，比對推算值與使用者登錄值。
// 用法：node tools/backtest_track_times.mjs <logbook 匯出.json> [切分日 YYYY-MM-DD]
//   切分日之前是校正期，之後是驗證期。只印統計與異常班次，不寫檔。
import { readFileSync } from 'node:fs'
import { timesFromTrack, isWrongTrack } from '../js/utils/pending.js'

const [path, split = '2026-09-01'] = process.argv.slice(2)
if (!path) { console.error('參數不足，請看檔頭用法'); process.exit(2) }
const raw = JSON.parse(readFileSync(path, 'utf8'))
const flights = (Array.isArray(raw) ? raw : raw.flights || raw.records)
  .filter(f => f.flightTrack?.length && f.outTime && f.offTime && f.onTime && f.inTime)

const min  = s => +s.slice(0, 2) * 60 + +s.slice(-2)
const diff = (a, b) => ((min(a) - min(b) + 2160) % 1440) - 720
const KEYS = ['outTime', 'offTime', 'onTime', 'inTime']

for (const [name, set] of [
  ['校正期', flights.filter(f => f.date < split)], ['驗證期', flights.filter(f => f.date >= split)],
]) {
  const err = Object.fromEntries(KEYS.map(k => [k, []]))
  const blank = Object.fromEntries(KEYS.map(k => [k, 0]))
  let rejected = 0
  for (const f of set) {
    const depMs = Date.parse(`${f.date}T${f.outTime}:00Z`)   // 以登錄的 OUT 代替表定時間
    const t = timesFromTrack(f.flightTrack, { from: f.from, to: f.to, depMs })
    if (!t) { rejected++; console.log(`  不採用 ${f.date} ${f.flightNumber} ${f.from}-${f.to}${isWrongTrack(f.flightTrack, f.from) ? '（航跡屬於別班）' : ''}`); continue }
    for (const k of KEYS) {
      if (!t[k]) { blank[k]++; continue }
      const d = diff(t[k], f[k]); err[k].push(d)
      if (Math.abs(d) > 3) console.log(`  差 ${d} 分 ${k} ${f.date} ${f.flightNumber} ${f.from}-${f.to}`)
    }
  }
  console.log(`${name}：${set.length} 班，不採用 ${rejected}`)
  for (const k of KEYS) {
    const e = err[k], n = m => e.filter(d => Math.abs(d) <= m).length
    console.log(`  ${k.padEnd(8)} ${e.length} 筆  完全相同 ${n(0)}  1 分內 ${n(1)}  2 分內 ${n(2)}  3 分內 ${n(3)}  留空 ${blank[k]}  平均 ${(e.reduce((a, b) => a + b, 0) / (e.length || 1)).toFixed(2)}`)
  }
}
