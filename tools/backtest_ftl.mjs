// 飛時預測回測：假裝站在起始日，只用班表推算，再與實際紀錄逐日比對。
// 用法：node tools/backtest_ftl.mjs <logbook 匯出.json> <班表.json> <起日> <迄日> <輸出.csv>
//   班表.json：/roster 的回應（{ pairings }）或 pairings 陣列。
// 輸出含個人飛時，請存放在 repo 外。
import { readFileSync, writeFileSync } from 'node:fs'
import { FTL_LIMITS, projectFtl, flightEntry, rosterEntries, addDays, levelOf } from '../js/utils/ftl.js'

const [flightsPath, rosterPath, from, to, outPath] = process.argv.slice(2)
if (!outPath) { console.error('參數不足，請看檔頭用法'); process.exit(2) }

const read     = p => JSON.parse(readFileSync(p, 'utf8'))
const flights  = read(flightsPath)
const raw      = read(rosterPath)
const pairings = Array.isArray(raw) ? raw : raw.pairings
const nowMs    = Date.parse(`${from}T00:00:00+08:00`) - 1

const inRange  = d => d >= from && d <= to
const known    = flights.filter(f => flightEntry(f).day < from)
const plan     = pairings.map(p => ({ ...p, legs: p.legs.filter(l => rosterEntries([{ ...p, legs: [l] }]).some(e => inRange(e.day))) }))
const forecast = new Map(projectFtl({ flights: known, pairings: plan, nowMs }).days.map(d => [d.day, d]))

const planLegs = rosterEntries(plan)
const actual   = flights.map(flightEntry).filter(e => inRange(e.day))
const head = ['date', 'planned_legs', 'logged_legs', 'planned_min', 'logged_min', 'day_diff',
  ...FTL_LIMITS.flatMap(l => [`${l.id}_forecast`, `${l.id}_actual`, `${l.id}_diff`])]
const rows = []
const stat = Object.fromEntries(FTL_LIMITS.map(l => [l.id, { max: 0, sum: 0, levelMiss: 0, over: 0 }]))
let last = null

for (let day = from; day <= to; day = addDays(day, 1)) {
  const f = forecast.get(day) || last && { sums: null }
  if (!f?.sums) break
  last = f
  const a = projectFtl({ flights: flights.filter(x => flightEntry(x).day <= day), nowMs: Date.parse(`${day}T23:59:00+08:00`) }).days[0]
  const p = planLegs.filter(l => l.day === day), g = actual.filter(l => l.day === day)
  const pm = p.reduce((s, l) => s + l.min, 0), gm = g.reduce((s, l) => s + l.min, 0)
  const row = [day, p.length, g.length, pm, gm, pm - gm]
  for (const l of FTL_LIMITS) {
    const fs = f.sums[l.id], as = a.sums[l.id], d = fs - as, s = stat[l.id]
    row.push(fs, as, d)
    s.sum += Math.abs(d)
    if (Math.abs(d) > Math.abs(s.max)) s.max = d
    if (levelOf(fs, l) !== levelOf(as, l)) s.levelMiss += 1
    if (levelOf(as, l) !== 'ok') s.over += 1
  }
  rows.push(row)
}

writeFileSync(outPath, [head, ...rows].map(r => r.join(',')).join('\n') + '\n')
console.log(`比對 ${rows.length} 天，班表 ${planLegs.length} 段，實際 ${actual.length} 段；航段數不同的日子：` +
  (rows.filter(r => r[1] !== r[2]).map(r => r[0]).join(' ') || '無'))
for (const l of FTL_LIMITS) {
  const s = stat[l.id]
  console.log(`${l.label}：平均差 ${(s.sum / rows.length).toFixed(1)} 分，最大差 ${s.max} 分，` +
    `實際接近上限 ${s.over} 天，提醒等級判斷不同 ${s.levelMiss} 天`)
}
