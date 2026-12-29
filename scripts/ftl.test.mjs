import test from 'node:test'
import assert from 'node:assert/strict'
import { FTL_LIMITS, windowStart, flightEntry, rosterEntries, unloggedLegs, projectFtl, levelOf, addDays }
  from '../js/utils/ftl.js'
import { buildExperience, experienceCsv, isMultiPilotType } from '../js/utils/experience.js'

const lim = id => FTL_LIMITS.find(l => l.id === id)
const NOW = Date.parse('2026-12-29T04:00:00Z')   // 台灣 12:00
const flight = (date, outTime, blockTime, o = {}) =>
  ({ date, outTime, blockTime, flightNumber: 'JX801', from: 'TPE', to: 'NRT', aircraftType: 'A321-252NX', ...o })
const pairing = (ymd, legs) => ({ date: ymd, legs: legs.map(l => ({
  flightNumber: 'JX801', dep: 'TPE', dest: 'NRT', std_local: '08:00', std_utc: '00:00', tripDate: ymd, blockTime: 180, ...l })) })

test('上限與 FOM 4.7.5 一致', () => {
  assert.deepEqual(FTL_LIMITS.map(l => [l.days ?? `${l.months}m`, l.capMin / 60]),
    [[7, 32], [30, 120], [90, 300], ['12m', 1000]])
})

test('視窗含當天，剛好 N 天；12 個月處理月底與閏年', () => {
  assert.equal(windowStart(lim('d7'), '2026-12-29'), '2026-12-23')
  assert.equal(windowStart(lim('d30'), '2026-12-30'), '2026-12-01')
  assert.equal(windowStart(lim('m12'), '2026-12-29'), '2025-12-30')
  assert.equal(windowStart(lim('m12'), '2028-02-29'), '2027-03-01')
  assert.equal(windowStart(lim('m12'), '2027-03-31'), '2026-04-01')
})

test('UTC 紀錄換成台灣離場日', () => {
  assert.equal(flightEntry(flight('2026-12-28', '16:30', 1)).day, '2026-12-29')
  assert.equal(flightEntry(flight('2026-12-28', '15:59', 1)).day, '2026-12-28')
  assert.equal(flightEntry({ date: '2026-12-28', rosterDate: '2026-12-29', blockTime: 1 }).day, '2026-12-29')
})

test('提早或延後跨過 00Z 時，以班表日期校正', () => {
  const day = (date, out, rosterDate, from = 'TPE') => flightEntry(flight(date, out, 1, { rosterDate, from })).day
  assert.equal(day('2030-01-10', '23:55', '2030-01-10'), '2030-01-10')  // 表定 08:00L，提早推出
  assert.equal(day('2030-01-09', '00:10', '2030-01-10'), '2030-01-10')  // 表定 07:50L，延後推出
  assert.equal(day('2030-01-10', '17:00', '2030-01-10'), '2030-01-11')  // 真正的跨夜回程
  assert.equal(day('2030-01-09', '23:30', '2030-01-10'), '2030-01-10')
  assert.equal(day('2030-01-10', '23:30', '2030-01-10', 'LAX'), '2030-01-11')  // 美西下午離場，台灣已是隔天
  assert.equal(day('2030-01-10', '00:10', '2030-01-10', 'LAX'), '2030-01-10')  // 勤務日記成台灣日期也不多推一天
})

test('昨天已登錄的同班號，不會消掉今天已飛未登錄的班', () => {
  const r = projectFtl({ flights: [flight('2026-12-28', '00:00', 180)], pairings: [pairing('20261229', [{}])], nowMs: NOW })
  assert.equal(r.counts.unlogged, 1)
  assert.equal(r.days[0].sums.d7, 360)
})

test('模擬機兩邊規則一致；ICAO 機型代碼算兩人制', () => {
  const r = projectFtl({ flights: [flight('2026-12-29', '00:00', 180, { aircraftType: 'A320-FFS', registration: 'SIM-01' })], nowMs: NOW })
  assert.equal(r.days[0].sums.d7, 0)
  for (const t of ['B738', 'B77W', 'B737', '787-9', 'A359', 'A321-252NX', 'A20N']) assert.equal(isMultiPilotType(t), true, t)
  assert.equal(isMultiPilotType('B-MODEL'), false)
})

test('班表：外站時區、跨日、去重，排除高鐵與他航', () => {
  const e = rosterEntries([
    pairing('20270101', [
      {}, {},
      { flightNumber: 'HR829' }, { flightNumber: 'CI100' },
      { flightNumber: 'JX802', dep: 'NRT', dest: 'TPE', std_local: '00:30', std_utc: '15:30', tripDate: '20270102' },
      { flightNumber: 'JX713', std_local: '07:00', std_utc: '23:00' },
    ]),
  ])
  assert.deepEqual(e.map(x => [x.flightNumber, x.day]),
    [['JX801', '2027-01-01'], ['JX802', '2027-01-01'], ['JX713', '2027-01-01']])
  assert.equal(new Date(e[2].depMs).toISOString(), '2026-12-31T23:00:00.000Z')
  assert.deepEqual(rosterEntries(null), [])
  assert.deepEqual(rosterEntries({ _debug: true }), [])
})

test('已登錄的班不重複計；明天的同班號不會被今天的紀錄消掉', () => {
  const logged = [flight('2026-12-29', '00:05', 190)].map(flightEntry)
  const legs = rosterEntries([pairing('20261228', [{}]), pairing('20261229', [{}]), pairing('20261230', [{}])])
  assert.deepEqual(unloggedLegs(logged, legs, NOW).map(l => [l.day, l.departed]),
    [['2026-12-28', true], ['2026-12-30', false]])
})

test('轉降仍能配對；日期差一天的不配對，寧可高估', () => {
  const legs = rosterEntries([pairing('20261227', [{}])])
  assert.equal(unloggedLegs([flightEntry(flight('2026-12-27', '00:00', 1, { to: 'HND' }))], legs, NOW).length, 0)
  assert.equal(unloggedLegs([flightEntry({ date: '2026-12-26', flightNumber: '801', from: 'TPE', to: 'NRT', blockTime: 1 })], legs, NOW).length, 1)
})

test('逐日累計、接近與超過的第一天', () => {
  const legs = n => pairing(n, [{ blockTime: 300 }, { flightNumber: 'JX802', dep: 'NRT', dest: 'TPE', std_local: '13:00', std_utc: '04:00', blockTime: 300 }])
  const r = projectFtl({
    flights: [flight('2026-12-28', '01:00', 600), flight('2026-12-28', '05:00', 999, { registration: 'T12-FTD-01' })],
    pairings: ['20261230', '20261231', '20270106'].map(legs), nowMs: NOW,
  })
  assert.equal(r.today, '2026-12-29')
  assert.equal(r.lastDay, '2027-01-06')
  assert.equal(r.days.length, 9)
  assert.deepEqual(r.days.map(d => d.sums.d7), [600, 1200, 1800, 1800, 1800, 1800, 1200, 1200, 1200])
  assert.equal(r.earliest.limit.id, 'd7')
  assert.equal(r.earliest.day, '2026-12-31')
  assert.equal(r.earliest.level, 'near')
  assert.equal(r.earliest.overDay, null)
  assert.deepEqual(r.counts, { planned: 6, unlogged: 0, noBlock: 0 })
})

test('剛好等於上限不算超過，多一分鐘才算', () => {
  assert.equal(levelOf(1920, lim('d7')), 'near')
  assert.equal(levelOf(1921, lim('d7')), 'over')
  assert.equal(levelOf(1727, lim('d7')), 'ok')
  assert.equal(levelOf(1728, lim('d7')), 'near')
})

test('登錄到班表起點之間空白超過一週，標示可能漏計', () => {
  const gap = (last, roster) => projectFtl({ flights: [flight(last, '01:00', 1)], pairings: [pairing(roster, [{}])], nowMs: NOW }).logGap
  assert.equal(gap('2026-11-22', '20261226'), true)
  assert.equal(gap('2026-11-22', '20261125'), false)
  assert.equal(gap('2026-12-28', '20270105'), false)
})

test('沒有班表時只給今天，且標明沒有班表', () => {
  const r = projectFtl({ flights: [], pairings: null, nowMs: NOW })
  assert.equal(r.days.length, 1)
  assert.equal(r.hasRoster, false)
  assert.equal(r.earliest, null)
})

test('時數表：PIC／SIC／受訓分開，模擬機不計，近 12 個月切點正確', () => {
  const x = buildExperience([
    flight('2025-12-29', '00:00', 100, { nightTime: 101, offTime: '00:10', onTime: '01:30' }),
    flight('2025-12-30', '00:00', 200, { nightTime: 50, offTime: '00:10', onTime: '01:30' }),
    flight('2016-01-01', '00:00', 60, { aircraftType: 'DA40-NG' }),
    flight('2016-01-02', '00:00', 70, { aircraftType: 'DA40-NG', pic: true }),
    flight('2016-01-03', '00:00', 90, { aircraftType: 'DA40-NG-FTD', registration: 'T12-FTD-01' }),
  ], NOW)
  assert.equal(x.from, '2025-12-30')
  assert.deepEqual(x.types.map(t => t.type), ['A321-252NX', 'DA40-NG'])
  assert.deepEqual(x.total.all, { sectors: 4, total: 430, pic: 70, sic: 300, other: 60, night: 150 })
  assert.deepEqual(x.total.m12, { sectors: 1, total: 200, pic: 0, sic: 200, other: 0, night: 50 })
  assert.deepEqual(x.sim, { sectors: 1, total: 90 })
  for (const p of ['all', 'm12']) assert.equal(x.total[p].pic + x.total[p].sic + x.total[p].other, x.total[p].total)
  assert.ok(isMultiPilotType('ATR72-600') && !isMultiPilotType('DA42-NG'))
})

test('CSV：BOM、欄位逸出、防公式', () => {
  const x = buildExperience([flight('2026-12-01', '00:00', 61, { aircraftType: '=HYPERLINK("x")' })], NOW)
  const csv = experienceCsv(x, 'Chang, Karsten')
  assert.ok(csv.startsWith('\uFEFF'))
  assert.match(csv, /"Chang, Karsten"/)
  assert.match(csv, /"'=HYPERLINK\(""x""\)"/)
  assert.match(csv, /Career,TOTAL,1:01,/)
  assert.equal(addDays('2026-12-31', 1), '2027-01-01')
})
