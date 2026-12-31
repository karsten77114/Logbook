// ══════════════════════════════════════════════
// 機隊資料：Registration → 機型對應
// ══════════════════════════════════════════════

export const FLEET = {
  // 華信航空 ATR72-600
  'B-16851': { type: 'ATR72-600', airline: 'Mandarin Airlines', icao24: null },
  'B-16852': { type: 'ATR72-600', airline: 'Mandarin Airlines', icao24: null },
  'B-16853': { type: 'ATR72-600', airline: 'Mandarin Airlines', icao24: null },
  'B-16855': { type: 'ATR72-600', airline: 'Mandarin Airlines', icao24: null },
  'B-16856': { type: 'ATR72-600', airline: 'Mandarin Airlines', icao24: null },
  'B-16857': { type: 'ATR72-600', airline: 'Mandarin Airlines', icao24: null },
  'B-16858': { type: 'ATR72-600', airline: 'Mandarin Airlines', icao24: null },
  'B-16859': { type: 'ATR72-600', airline: 'Mandarin Airlines', icao24: null },
  'B-16860': { type: 'ATR72-600', airline: 'Mandarin Airlines', icao24: null },

  // 星宇航空 A321-252NX
  'B-58201': { type: 'A321-252NX', airline: 'Starlux Airlines', icao24: null },
  'B-58202': { type: 'A321-252NX', airline: 'Starlux Airlines', icao24: null },
  'B-58203': { type: 'A321-252NX', airline: 'Starlux Airlines', icao24: null },
  'B-58204': { type: 'A321-252NX', airline: 'Starlux Airlines', icao24: null },
  'B-58205': { type: 'A321-252NX', airline: 'Starlux Airlines', icao24: null },
  'B-58206': { type: 'A321-252NX', airline: 'Starlux Airlines', icao24: null },
  'B-58207': { type: 'A321-252NX', airline: 'Starlux Airlines', icao24: null },
  'B-58208': { type: 'A321-252NX', airline: 'Starlux Airlines', icao24: null },
  'B-58209': { type: 'A321-252NX', airline: 'Starlux Airlines', icao24: null },
  'B-58210': { type: 'A321-252NX', airline: 'Starlux Airlines', icao24: null },
  'B-58211': { type: 'A321-252NX', airline: 'Starlux Airlines', icao24: null },
  'B-58212': { type: 'A321-252NX', airline: 'Starlux Airlines', icao24: null },
  'B-58213': { type: 'A321-252NX', airline: 'Starlux Airlines', icao24: null },
  'B-58214': { type: 'A321-252NX', airline: 'Starlux Airlines', icao24: null },

  // APEX 訓練中心 DA40-NG（單發）
  'B-88001': { type: 'DA40-NG', airline: 'APEX', icao24: null },
  'B-88002': { type: 'DA40-NG', airline: 'APEX', icao24: null },
  'B-88003': { type: 'DA40-NG', airline: 'APEX', icao24: null },
  'B-88005': { type: 'DA40-NG', airline: 'APEX', icao24: null },
  'B-88006': { type: 'DA40-NG', airline: 'APEX', icao24: null },
  'B-88123': { type: 'DA40-NG', airline: 'APEX', icao24: null },

  // APEX 訓練中心 DA42-NG（雙發）
  'B-89001': { type: 'DA42-NG', airline: 'APEX', icao24: null },

  // APEX 飛行模擬機
  'T12-FTD-01': { type: 'DA40-NG-FTD', airline: 'APEX', icao24: null },
  'T12-FTD-02': { type: 'DA42-NG-FTD', airline: 'APEX', icao24: null },
}

// 依機型取得所有 registration
export function getRegistrationsByType(type) {
  return Object.entries(FLEET)
    .filter(([, v]) => v.type === type)
    .map(([reg]) => reg)
    .sort()
}

// 依 registration 取得機型
/** 先查內建機隊，再查使用者自訂清單 [{ reg, type }] */
export function getTypeByReg(reg, custom = []) {
  return FLEET[reg]?.type || custom.find(a => a.reg === reg)?.type || ''
}

/** 自訂清單只留內建沒有的機號，每個機號一筆 */
export function dedupeCustomAircraft(list = []) {
  const seen = new Set()
  return list.filter(a => a?.reg && !FLEET[a.reg] && !seen.has(a.reg) && seen.add(a.reg))
}

/** 本 App 使用的完整型號（A321-252NX、ATR72-600…）。外部來源的「Airbus A320」「A21N」都不算 */
export const KNOWN_TYPES = [...new Set(Object.values(FLEET).map(a => a.type))].filter(t => !t.endsWith('-FTD'))
export function isExactType(type) {
  return KNOWN_TYPES.includes(type)
}

/** 可以直接拿來存的機型：內建、完整型號，或使用者親自確認過的；舊版自動存入的籠統機型回空字串 */
export function getTrustedType(reg, custom = []) {
  if (FLEET[reg]) return FLEET[reg].type
  const own = custom.find(a => a.reg === reg)
  return own && (own.confirmed || isExactType(own.type)) ? own.type : ''
}

// 所有 registrations 清單（排序）
export const ALL_REGISTRATIONS = Object.keys(FLEET).sort()

// Approach types
export const APPROACH_TYPES = [
  'ILS', 'RNP', 'LOC', 'LDA', 'VOR',
  'NDB', 'PAR', 'Visual', 'Contact', 'Circling',
]
