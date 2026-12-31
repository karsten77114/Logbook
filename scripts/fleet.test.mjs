import test from 'node:test'
import assert from 'node:assert/strict'
import { getTypeByReg, dedupeCustomAircraft, isExactType, getTrustedType } from '../js/data/fleet.js'

const custom = [{ reg: 'B-99999', type: 'A321-252NX' }, { reg: 'B-58201', type: 'Airbus A320' }]

test('自訂機號查得到機型，不會落到外部名稱', () => {
  assert.equal(getTypeByReg('B-99999', custom) || 'Airbus A320', 'A321-252NX')
})
test('內建機隊優先於自訂清單', () => {
  assert.equal(getTypeByReg('B-58201', custom), 'A321-252NX')
  assert.equal(getTypeByReg('B-58214'), 'A321-252NX')
})
test('兩邊都沒有就回空字串', () => {
  assert.equal(getTypeByReg('B-00000', custom), '')
  assert.equal(getTypeByReg('', custom), '')
  assert.equal(getTypeByReg(undefined), '')
})
test('自訂清單去掉內建已有與重複的機號，其餘保留', () => {
  const own = { reg: 'B-99999', type: 'A321-252NX' }
  assert.deepEqual(dedupeCustomAircraft([{ reg: 'B-58214', type: 'A321-252NX' }, own, { ...own, type: 'X' }]), [own])
  assert.deepEqual(dedupeCustomAircraft([]), [])
})
test('籠統或代碼式機型不算明確，要請使用者確認', () => {
  for (const t of ['Airbus A320', 'A21N', 'A321', '', null, undefined]) assert.equal(isExactType(t), false)
  assert.equal(isExactType('A321-252NX'), true)
})
test('舊版自動存入的籠統機型要再確認一次，確認過的直接沿用', () => {
  const vague = { reg: 'B-99998', type: 'Airbus A320' }
  assert.equal(getTrustedType('B-99998', [vague]), '')
  assert.equal(getTrustedType('B-99998', [{ ...vague, confirmed: true }]), 'Airbus A320')
  assert.equal(getTrustedType('B-99999', custom), 'A321-252NX')
  assert.equal(getTrustedType('B-58214', []), 'A321-252NX')
  assert.equal(getTrustedType('B-00000', []), '')
})
