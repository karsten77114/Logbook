import test from 'node:test'
import assert from 'node:assert/strict'
import { getTypeByReg } from '../js/data/fleet.js'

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
