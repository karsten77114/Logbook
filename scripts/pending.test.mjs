import test from 'node:test'
import assert from 'node:assert/strict'
import { timesFromTrack, isWrongTrack, pendingLegs, addFlightPath, dateAfterEdit, offUtcDate, utcDateNear } from '../js/utils/pending.js'

const DEP = Date.parse('2030-01-10T01:00:00Z')
const at = hhmm => Date.parse(`2030-01-10T${hhmm}Z`) / 1000
const TPE = { la: 25.077, lo: 121.233 }, NRT = { la: 35.765, lo: 140.386 }
const pt = (t, pos, a = 0, s = 0) => ({ t: at(t), ...pos, a, s })
const mid = { la: 30, lo: 131 }
const base = () => [
  pt('01:03:20', TPE), pt('01:10:00', TPE, 0, 12),
  pt('01:18:40', TPE, 300, 160), pt('02:30:00', mid, 35000, 450), pt('03:55:30', NRT, 200, 130),
  pt('03:56:10', NRT, 0, 100), pt('04:03:10', NRT, 0, 2),
]
const leg = { from: 'TPE', to: 'NRT', depMs: DEP }

test('由航跡推算四個時間；到位時間補上停妥前的落差', () => {
  assert.deepEqual(timesFromTrack(base(), leg), { outTime: '01:03', offTime: '01:18', onTime: '03:55', inTime: '04:07' })
  assert.deepEqual(timesFromTrack(base().reverse(), leg)?.offTime, '01:18')
})

test('前後夾雜別班的地面訊號時，只取這一班', () => {
  const t = [pt('00:20:00', TPE), pt('00:25:00', TPE), ...base(), pt('04:40:00', NRT)]
  const r = timesFromTrack(t, leg)
  assert.equal(r.outTime, '01:03')
  assert.equal(r.inTime, '04:07')
})

test('航跡不完整就留空，不猜', () => {
  const noTaxiOut = base().slice(2)
  assert.deepEqual([timesFromTrack(noTaxiOut, leg).outTime, timesFromTrack(noTaxiOut, leg).offTime], ['', ''])
  const stillTaxiing = [...base().slice(0, 6), pt('04:00:00', NRT, 0, 18)]
  assert.deepEqual([timesFromTrack(stillTaxiing, leg).onTime, timesFromTrack(stillTaxiing, leg).inTime], ['03:55', ''])
  const airborneOnly = base().slice(0, 4)
  assert.deepEqual(timesFromTrack(airborneOnly, leg), { outTime: '01:03', offTime: '01:18', onTime: '', inTime: '' })
  assert.equal(timesFromTrack(base().slice(2, 5), leg), null)
})

test('別天的同班號、沒有表定時間、沒有空中點都不採用', () => {
  assert.equal(timesFromTrack(base(), { ...leg, depMs: DEP + 86400000 }), null)
  assert.equal(timesFromTrack(base(), { ...leg, depMs: DEP - 86400000 }), null)
  assert.ok(timesFromTrack(base(), { ...leg, depMs: DEP - 8 * 3600000 }))   // 延誤 8 小時仍算
  assert.equal(timesFromTrack(base(), { from: 'TPE', to: 'NRT' }), null)
  assert.equal(timesFromTrack(base().filter(p => !p.a), leg), null)
  assert.equal(timesFromTrack([], leg), null)
})

test('轉降時不帶落地時間，也不誤判成別班；別班航跡要擋下', () => {
  assert.deepEqual(timesFromTrack(base(), { ...leg, to: 'OKA' }), { outTime: '01:03', offTime: '01:18', onTime: '', inTime: '' })
  assert.equal(isWrongTrack(base(), 'TPE'), false)
  assert.equal(isWrongTrack(base(), 'NRT'), true)              // 地面起點在別的機場
  assert.equal(isWrongTrack(base().slice(3, 4), 'NRT'), false)  // 只有巡航段，不判定
  assert.equal(isWrongTrack(base(), 'ZZZ'), false)             // 沒有座標就不判定
  assert.equal(isWrongTrack(null, 'TPE'), false)
})

const L = (fn, dep, dest, std_local, std_utc, tripDate, blockTime = 180) =>
  ({ flightNumber: fn, dep, dest, std_local, std_utc, tripDate, blockTime, activityId: `A${fn}` })
const pairings = [
  { date: '20300109', legs: [L('JX800', 'TPE', 'NRT', '08:50', '00:50', '20300109'), L('JX801', 'NRT', 'TPE', '14:00', '05:00', '20300109')] },
  { date: '20300110', legs: [L('JX761', 'TPE', 'CGK', '09:00', '01:00', '20300110', 300)] },
  { date: '20291220', legs: [L('JX725', 'TPE', 'KUL', '09:00', '01:00', '20291220')] },
]
const flights = [{ date: '2030-01-09', rosterDate: '2030-01-09', outTime: '00:52', flightNumber: 'JX800', from: 'TPE', to: 'NRT', blockTime: 180 }]
const ids = o => pendingLegs({ flights, pairings, ...o }).map(l => l.flightNumber)

test('只列已過表定到達、未登錄、近 14 天的航段', () => {
  assert.deepEqual(ids({ nowMs: Date.parse('2030-01-10T05:59:00Z') }), ['JX801'])          // JX761 還在飛
  assert.deepEqual(ids({ nowMs: Date.parse('2030-01-10T06:00:00Z') }), ['JX761', 'JX801'])
  assert.deepEqual(ids({ nowMs: Date.parse('2030-01-10T06:00:00Z'), days: 30 }), ['JX761', 'JX801', 'JX725'])
  assert.deepEqual(ids({ nowMs: Date.parse('2030-01-10T06:00:00Z'), dismissed: ['2030-01-09_801_NRT_TPE'] }), ['JX761'])
  assert.deepEqual(pendingLegs({ flights, pairings: null }), [])
})

test('確認連結帶齊新增頁需要的資料', () => {
  const [l] = pendingLegs({ flights, pairings, nowMs: Date.parse('2030-01-10T06:00:00Z') })
  const q = new URLSearchParams(addFlightPath(l).split('?')[1])
  assert.deepEqual(Object.fromEntries(q), {
    fn: 'JX761', date: '2030-01-10', from: 'TPE', to: 'CGK', std: '0900', block: '300', act: 'AJX761', dep: String(DEP) })
})

test('出發地不符的航跡整份拒收', () => {
  assert.equal(timesFromTrack(base(), { ...leg, from: 'OKA' }), null)
})

test('實際 UTC 日期以表定離場為準，不假設出發地在 UTC+8', () => {
  const z = Date.parse('2030-01-10T00:10:00Z')
  assert.equal(utcDateNear(z, '23:55'), '2030-01-09')   // 提早跨過 00Z
  assert.equal(utcDateNear(z, '0020'), '2030-01-10')
  assert.equal(utcDateNear(Date.parse('2030-01-10T23:50:00Z'), '00:15'), '2030-01-11')  // 延後跨過 00Z
  assert.equal(utcDateNear(Date.parse('2030-01-11T07:00:00Z'), '07:20'), '2030-01-11')  // LAX 當地深夜
  assert.equal(utcDateNear(NaN, '07:20'), '')
  assert.equal(utcDateNear(z, ''), '')
  assert.equal(utcDateNear(z, '12:60'), '')
  assert.equal(utcDateNear(z, '2400'), '')
})

test('編輯航班：沒改時間就不動日期，改時間才取最近的一天', () => {
  const f = { date: '2030-01-11', rosterDate: '2030-01-10', outTime: '07:05', offTime: '07:20' }  // LAX 當地深夜
  assert.equal(dateAfterEdit(f, f), '2030-01-11')
  assert.equal(dateAfterEdit(f, { ...f, outTime: '07:25', offTime: '07:40' }), '2030-01-11')
  assert.equal(dateAfterEdit(f, { ...f, date: '2030-01-12' }), '2030-01-12')
  assert.equal(dateAfterEdit({ ...f, outTime: '00:05' }, { ...f, outTime: '23:50' }), '2030-01-10')
  assert.equal(dateAfterEdit({ ...f, outTime: '23:50' }, { ...f, outTime: '00:05' }), '2030-01-12')
  assert.equal(dateAfterEdit({ date: '2030-01-11', rosterDate: '2030-01-10' }, f), '2030-01-11')  // 補填時間
})

test('日期以 OUT 為準：午夜前後推、午夜後起飛，記在 OUT 那天，航跡查隔天', () => {
  const std = Date.parse('2030-01-10T00:00:00Z')
  assert.equal(utcDateNear(std, '23:58'), '2030-01-09')
  const f = { date: '2030-01-09', outTime: '23:58', offTime: '00:21' }
  assert.equal(offUtcDate(f), '2030-01-10')
  assert.equal(dateAfterEdit(f, { ...f, offTime: '00:25' }), '2030-01-09')                    // 只改起飛時間
  assert.equal(dateAfterEdit(f, { ...f, outTime: '00:02' }), '2030-01-10')                    // OUT 改到午夜後
  assert.equal(dateAfterEdit({ date: '2030-01-10', offTime: '00:21' }, f), '2030-01-09')      // 使用者自己改了日期就照用
  assert.equal(dateAfterEdit({ date: '2030-01-10', offTime: '00:21' }, { ...f, date: '2030-01-10' }), '2030-01-09')  // 補填 OUT
  for (const same of [{ outTime: '00:05', offTime: '00:21' }, { outTime: '23:20', offTime: '23:40' }, { offTime: '00:21' }, { outTime: '23:58' }, {}]) {
    assert.equal(offUtcDate({ date: '2030-01-09', ...same }), '2030-01-09')
  }
})

test('存檔日期的程式不可再改成以 OFF 優先', async () => {
  const { readFile } = await import('node:fs/promises')
  const add = await readFile(new URL('../js/pages/add.js', import.meta.url), 'utf8')
  assert.doesNotMatch(add, /form\.offTime \|\| form\.outTime/)
})
