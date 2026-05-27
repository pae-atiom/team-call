import { useEffect, useMemo, useRef, useState } from 'react'
import './App.css'

type Duty = {
  id: string
  name: string
  count: number
  startIndex: number
  color: string
  mention: boolean
}

type AppState = {
  people: string[]
  duties: Duty[]
  currentMeetingISO: string
  nextMeetingISO: string
  version: 2
}

const STORAGE_KEY = 'team-duty-rotation-v1'

const DUTY_COLORS = ['#aa3bff', '#0ea5e9', '#f97316', '#10b981', '#ef4444', '#eab308', '#ec4899']

const INITIAL_STATE: AppState = {
  version: 2,
  currentMeetingISO: '2026-05-25',
  nextMeetingISO: '2026-06-02',
  people: [
    'Devin', 'Ali', 'Matt', 'Yulia', 'Persie', 'Mickey', 'Anchalee', 'Pae',
    'Bird', 'Jan', 'Jessy', 'Fah', 'Boat', 'Will', 'Mint', 'Vasilii',
    'Mae', 'Ahmed', 'Jillian', 'Yam', 'Dan',
  ],
  duties: [
    { id: 'module', name: 'Module of the week', count: 1, startIndex: 8, color: DUTY_COLORS[0], mention: true },
    { id: 'answer-qotd', name: 'Answer question of the day', count: 4, startIndex: 12, color: DUTY_COLORS[1], mention: true },
    { id: 'qotd', name: 'Question of the day', count: 1, startIndex: 18, color: DUTY_COLORS[2], mention: true },
  ],
}

function loadState(): AppState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return INITIAL_STATE
    const parsed = JSON.parse(raw)
    return normalizeState(parsed) ?? INITIAL_STATE
  } catch {
    return INITIAL_STATE
  }
}

// Accept legacy v1 (weekStartISO only) and current v2 shapes.
function normalizeState(value: unknown): AppState | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  if (!Array.isArray(v.people) || !v.people.every((p) => typeof p === 'string')) return null
  if (!Array.isArray(v.duties)) return null
  const duties: Duty[] = []
  for (const d of v.duties as unknown[]) {
    if (!d || typeof d !== 'object') return null
    const dd = d as Record<string, unknown>
    if (typeof dd.id !== 'string' || typeof dd.name !== 'string') return null
    if (typeof dd.count !== 'number' || typeof dd.startIndex !== 'number') return null
    duties.push({
      id: dd.id,
      name: dd.name,
      count: dd.count,
      startIndex: dd.startIndex,
      color: typeof dd.color === 'string' ? dd.color : DUTY_COLORS[duties.length % DUTY_COLORS.length],
      mention: typeof dd.mention === 'boolean' ? dd.mention : dd.count === 1,
    })
  }
  let currentMeetingISO: string
  let nextMeetingISO: string
  if (typeof v.currentMeetingISO === 'string' && typeof v.nextMeetingISO === 'string') {
    currentMeetingISO = v.currentMeetingISO
    nextMeetingISO = v.nextMeetingISO
  } else if (typeof v.weekStartISO === 'string') {
    currentMeetingISO = v.weekStartISO
    nextMeetingISO = addDays(v.weekStartISO, 7)
  } else {
    return null
  }
  return {
    version: 2,
    people: v.people as string[],
    duties,
    currentMeetingISO,
    nextMeetingISO,
  }
}

function formatDate(iso: string): string {
  if (!iso) return '—'
  const d = new Date(iso + 'T00:00:00')
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
}

function formatShortDate(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso + 'T00:00:00')
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

function lowercaseFirst(s: string): string {
  return s.length > 0 ? s[0].toLowerCase() + s.slice(1) : s
}

function addDays(iso: string, days: number): string {
  const d = new Date(iso + 'T00:00:00')
  d.setDate(d.getDate() + days)
  return d.toISOString().slice(0, 10)
}

function daysBetween(aISO: string, bISO: string): number {
  const a = new Date(aISO + 'T00:00:00').getTime()
  const b = new Date(bISO + 'T00:00:00').getTime()
  return Math.round((b - a) / 86_400_000)
}

function modIndex(i: number, n: number): number {
  if (n === 0) return 0
  return ((i % n) + n) % n
}

function holderIndices(duty: Duty, peopleLen: number, weekOffset = 0): number[] {
  if (peopleLen === 0) return []
  return Array.from({ length: duty.count }, (_, i) =>
    modIndex(duty.startIndex + weekOffset * duty.count + i, peopleLen),
  )
}

// The question-of-the-day asker should never also be one of the answerers, so
// when resolving answerers we skip the asker and pull in the next person.
function resolveHolders(duty: Duty, duties: Duty[], peopleLen: number, weekOffset = 0): number[] {
  if (peopleLen === 0) return []
  if (duty.id !== 'answer-qotd') return holderIndices(duty, peopleLen, weekOffset)
  const asker = duties.find((d) => d.id === 'qotd')
  const excluded = asker ? new Set(holderIndices(asker, peopleLen, weekOffset)) : new Set<number>()
  const base = duty.startIndex + weekOffset * duty.count
  const result: number[] = []
  for (let step = 0; result.length < duty.count && step < peopleLen; step++) {
    const idx = modIndex(base + step, peopleLen)
    if (excluded.has(idx)) continue
    result.push(idx)
  }
  return result
}

function makeId(): string {
  return Math.random().toString(36).slice(2, 10)
}

function buildSlackText(state: AppState): string {
  const { people, duties, currentMeetingISO, nextMeetingISO } = state
  const peopleLen = people.length
  const currentLabel = formatShortDate(currentMeetingISO)
  const nextLabel = formatShortDate(nextMeetingISO)

  // Per-person buckets of labels
  const currentByPerson = new Map<number, { duty: Duty }[]>()
  const nextByPerson = new Map<number, { duty: Duty }[]>()
  for (let i = 0; i < peopleLen; i++) {
    currentByPerson.set(i, [])
    nextByPerson.set(i, [])
  }
  for (const duty of duties) {
    for (const idx of resolveHolders(duty, duties, peopleLen, 0)) {
      currentByPerson.get(idx)?.push({ duty })
    }
    if (duty.count === 1) {
      for (const idx of resolveHolders(duty, duties, peopleLen, 1)) {
        nextByPerson.get(idx)?.push({ duty })
      }
    }
  }

  const lines: string[] = []
  for (let i = 0; i < peopleLen; i++) {
    const name = people[i]
    const current = currentByPerson.get(i) ?? []
    const next = nextByPerson.get(i) ?? []
    const hasMentionCurrent = current.some(({ duty }) => duty.mention)
    const labels: string[] = []
    for (const { duty } of current) {
      labels.push(`${duty.name} (${currentLabel})`)
    }
    if (current.length === 0) {
      for (const { duty } of next) {
        labels.push(`Next ${lowercaseFirst(duty.name)} (${nextLabel})`)
      }
    }
    const displayName = hasMentionCurrent ? `@${name}` : name
    const suffix = labels.length > 0 ? ` - ${labels.join(', ')}` : ''
    lines.push(`${i + 1}. ${displayName}${suffix}`)
  }
  return lines.join('\n')
}

function App() {
  const [state, setState] = useState<AppState>(loadState)
  const [showManage, setShowManage] = useState(false)
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle')
  const fileInputRef = useRef<HTMLInputElement>(null)
  const copyTimer = useRef<number | null>(null)

  useEffect(() => () => {
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
  }, [])

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  }, [state])

  function advanceWeek() {
    setState((s) => {
      const cadence = Math.max(1, daysBetween(s.currentMeetingISO, s.nextMeetingISO))
      return {
        ...s,
        currentMeetingISO: s.nextMeetingISO,
        nextMeetingISO: addDays(s.nextMeetingISO, cadence),
        duties: s.duties.map((d) => ({ ...d, startIndex: modIndex(d.startIndex + d.count, s.people.length) })),
      }
    })
  }

  function rewindWeek() {
    setState((s) => {
      const cadence = Math.max(1, daysBetween(s.currentMeetingISO, s.nextMeetingISO))
      return {
        ...s,
        nextMeetingISO: s.currentMeetingISO,
        currentMeetingISO: addDays(s.currentMeetingISO, -cadence),
        duties: s.duties.map((d) => ({ ...d, startIndex: modIndex(d.startIndex - d.count, s.people.length) })),
      }
    })
  }

  async function copyToSlack() {
    const text = buildSlackText(state)
    let ok = false
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text)
        ok = true
      } else {
        const ta = document.createElement('textarea')
        ta.value = text
        ta.style.position = 'fixed'
        ta.style.left = '-9999px'
        document.body.appendChild(ta)
        ta.select()
        ok = document.execCommand('copy')
        document.body.removeChild(ta)
      }
    } catch {
      ok = false
    }
    setCopyStatus(ok ? 'copied' : 'failed')
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
    copyTimer.current = window.setTimeout(() => setCopyStatus('idle'), 1800)
  }

  function exportJson() {
    const data = JSON.stringify(state, null, 2)
    const blob = new Blob([data], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `team-duties-${state.currentMeetingISO}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  function onImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = (ev) => {
      try {
        const parsed = JSON.parse(String(ev.target?.result ?? ''))
        const normalized = normalizeState(parsed)
        if (normalized) {
          setState(normalized)
        } else {
          alert('That file does not look like a valid duty-rotation export.')
        }
      } catch {
        alert('Could not parse that file as JSON.')
      }
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  function resetAll() {
    if (window.confirm('Reset to the initial team data? Your local changes will be lost.')) {
      setState(INITIAL_STATE)
    }
  }

  function updatePerson(idx: number, name: string) {
    setState((s) => {
      const people = s.people.slice()
      people[idx] = name
      return { ...s, people }
    })
  }

  function addPerson() {
    setState((s) => ({ ...s, people: [...s.people, 'New person'] }))
  }

  function removePerson(idx: number) {
    setState((s) => {
      if (s.people.length <= 1) return s
      const people = s.people.filter((_, i) => i !== idx)
      const duties = s.duties.map((d) => ({
        ...d,
        startIndex: modIndex(d.startIndex > idx ? d.startIndex - 1 : d.startIndex, people.length),
      }))
      return { ...s, people, duties }
    })
  }

  function movePerson(idx: number, dir: -1 | 1) {
    setState((s) => {
      const target = idx + dir
      if (target < 0 || target >= s.people.length) return s
      const people = s.people.slice()
      ;[people[idx], people[target]] = [people[target], people[idx]]
      return { ...s, people }
    })
  }

  function updateDuty(id: string, patch: Partial<Duty>) {
    setState((s) => ({
      ...s,
      duties: s.duties.map((d) => (d.id === id ? { ...d, ...patch } : d)),
    }))
  }

  function addDuty() {
    setState((s) => ({
      ...s,
      duties: [
        ...s.duties,
        {
          id: makeId(),
          name: 'New duty',
          count: 1,
          startIndex: 0,
          color: DUTY_COLORS[s.duties.length % DUTY_COLORS.length],
          mention: true,
        },
      ],
    }))
  }

  function removeDuty(id: string) {
    setState((s) => ({ ...s, duties: s.duties.filter((d) => d.id !== id) }))
  }

  const peopleLen = state.people.length

  const dutyHoldersThisWeek = useMemo(
    () => state.duties.map((d) => ({ duty: d, indices: resolveHolders(d, state.duties, peopleLen, 0) })),
    [state.duties, peopleLen],
  )
  const dutyHoldersNextWeek = useMemo(
    () => state.duties.map((d) => ({ duty: d, indices: resolveHolders(d, state.duties, peopleLen, 1) })),
    [state.duties, peopleLen],
  )

  const personDuties = useMemo(() => {
    const map = new Map<number, { thisWeek: Duty[]; nextWeek: Duty[] }>()
    for (let i = 0; i < peopleLen; i++) map.set(i, { thisWeek: [], nextWeek: [] })
    for (const { duty, indices } of dutyHoldersThisWeek) {
      for (const idx of indices) map.get(idx)?.thisWeek.push(duty)
    }
    for (const { duty, indices } of dutyHoldersNextWeek) {
      for (const idx of indices) map.get(idx)?.nextWeek.push(duty)
    }
    return map
  }, [dutyHoldersThisWeek, dutyHoldersNextWeek, peopleLen])

  return (
    <div className="app">
      <header className="topbar">
        <div className="title">
          <h1>Team Duty Rotation</h1>
          <p className="subtitle">
            Rotates duties to the next person each meeting. Saved to your browser.
          </p>
        </div>
        <div className="meeting-dates">
          <label className="date-field">
            <span>This meeting</span>
            <input
              type="date"
              value={state.currentMeetingISO}
              onChange={(e) => setState((s) => ({ ...s, currentMeetingISO: e.target.value }))}
            />
          </label>
          <label className="date-field">
            <span>Next meeting</span>
            <input
              type="date"
              value={state.nextMeetingISO}
              onChange={(e) => setState((s) => ({ ...s, nextMeetingISO: e.target.value }))}
            />
          </label>
        </div>
        <div className="actions">
          <button className="ghost" onClick={rewindWeek} title="Roll back one rotation">← Previous</button>
          <button
            className="copy-slack"
            onClick={copyToSlack}
            aria-live="polite"
            title="Copy the rotation in Slack-friendly format"
          >
            {copyStatus === 'copied' ? '✓ Copied' : copyStatus === 'failed' ? 'Copy failed' : 'Copy for Slack'}
          </button>
          <button className="primary" onClick={advanceWeek}>Advance rotation →</button>
        </div>
      </header>

      <section className="card duties-summary">
        <div className="card-head">
          <h2>Duties</h2>
          <div className="card-head-dates">
            <span><strong>This meeting</strong> {formatDate(state.currentMeetingISO)}</span>
            <span className="muted">→ {formatDate(state.nextMeetingISO)}</span>
          </div>
        </div>
        <ul className="duty-list">
          {state.duties.map((duty) => {
            const thisWeek = resolveHolders(duty, state.duties, peopleLen, 0).map((i) => state.people[i])
            const nextWeek = resolveHolders(duty, state.duties, peopleLen, 1).map((i) => state.people[i])
            return (
              <li key={duty.id} className="duty-row">
                <div className="duty-name">
                  <span className="swatch" style={{ background: duty.color }} aria-hidden />
                  <span>{duty.name}</span>
                </div>
                <div className="duty-holders">
                  <div className="this-week">
                    {thisWeek.map((p, i) => (
                      <span key={i} className="chip" style={{ borderColor: duty.color, color: duty.color }}>
                        {p}
                      </span>
                    ))}
                  </div>
                  <div className="next-week" aria-label="Next meeting">
                    <span className="arrow" aria-hidden>→</span>
                    {nextWeek.map((p, i) => (
                      <span key={i} className="chip ghost-chip">
                        {p}
                      </span>
                    ))}
                  </div>
                </div>
              </li>
            )
          })}
          {state.duties.length === 0 && <li className="empty">No duties yet — add some below.</li>}
        </ul>
      </section>

      <section className="card rotation">
        <h2>Rotation order</h2>
        <ol className="people">
          {state.people.map((name, idx) => {
            const d = personDuties.get(idx)
            return (
              <li key={idx} className="person">
                <span className="num">{idx + 1}</span>
                <span className="name">{name}</span>
                <span className="person-chips">
                  {d?.thisWeek.map((duty) => (
                    <span
                      key={'tw' + duty.id}
                      className="chip"
                      style={{ borderColor: duty.color, color: duty.color }}
                      title={`This meeting (${formatDate(state.currentMeetingISO)})`}
                    >
                      {duty.name}
                    </span>
                  ))}
                  {d?.nextWeek.map((duty) => (
                    <span
                      key={'nw' + duty.id}
                      className="chip ghost-chip"
                      title={`Next meeting (${formatDate(state.nextMeetingISO)})`}
                    >
                      Next: {duty.name}
                    </span>
                  ))}
                </span>
              </li>
            )
          })}
        </ol>
      </section>

      <section className="card manage">
        <button className="disclosure" onClick={() => setShowManage((v) => !v)} aria-expanded={showManage}>
          <span className={`caret ${showManage ? 'open' : ''}`} aria-hidden>▸</span>
          Manage team, duties &amp; data
        </button>
        {showManage && (
          <div className="manage-body">
            <div className="manage-col">
              <h3>People</h3>
              <ul className="manage-people">
                {state.people.map((name, idx) => (
                  <li key={idx}>
                    <span className="num">{idx + 1}</span>
                    <input
                      value={name}
                      onChange={(e) => updatePerson(idx, e.target.value)}
                      aria-label={`Person ${idx + 1} name`}
                    />
                    <div className="row-actions">
                      <button onClick={() => movePerson(idx, -1)} disabled={idx === 0} title="Move up">↑</button>
                      <button onClick={() => movePerson(idx, 1)} disabled={idx === state.people.length - 1} title="Move down">↓</button>
                      <button onClick={() => removePerson(idx)} title="Remove" className="danger">×</button>
                    </div>
                  </li>
                ))}
              </ul>
              <button className="ghost add" onClick={addPerson}>+ Add person</button>
            </div>

            <div className="manage-col">
              <h3>Duties</h3>
              <ul className="manage-duties">
                {state.duties.map((duty) => (
                  <li key={duty.id}>
                    <div className="duty-edit-row">
                      <input
                        type="color"
                        value={duty.color}
                        onChange={(e) => updateDuty(duty.id, { color: e.target.value })}
                        aria-label="Duty color"
                      />
                      <input
                        className="duty-name-input"
                        value={duty.name}
                        onChange={(e) => updateDuty(duty.id, { name: e.target.value })}
                        aria-label="Duty name"
                      />
                      <button onClick={() => removeDuty(duty.id)} className="danger" title="Remove">×</button>
                    </div>
                    <div className="duty-edit-row sub">
                      <label>
                        Holders
                        <input
                          type="number"
                          min={1}
                          max={Math.max(1, peopleLen)}
                          value={duty.count}
                          onChange={(e) =>
                            updateDuty(duty.id, { count: Math.max(1, Math.min(peopleLen, Number(e.target.value) || 1)) })
                          }
                        />
                      </label>
                      <label>
                        Starts at
                        <select
                          value={duty.startIndex}
                          onChange={(e) => updateDuty(duty.id, { startIndex: Number(e.target.value) })}
                        >
                          {state.people.map((p, i) => (
                            <option key={i} value={i}>
                              {i + 1}. {p}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="mention-toggle">
                        <input
                          type="checkbox"
                          checked={duty.mention}
                          onChange={(e) => updateDuty(duty.id, { mention: e.target.checked })}
                        />
                        @mention in Slack
                      </label>
                    </div>
                  </li>
                ))}
              </ul>
              <button className="ghost add" onClick={addDuty}>+ Add duty</button>
            </div>

            <div className="manage-col">
              <h3>Data</h3>
              <p className="hint">Saved automatically to your browser's local storage.</p>
              <div className="data-actions">
                <button onClick={exportJson}>Export JSON</button>
                <button onClick={() => fileInputRef.current?.click()}>Import JSON</button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json,.json"
                  onChange={onImportFile}
                  style={{ display: 'none' }}
                />
                <button className="danger" onClick={resetAll}>Reset to defaults</button>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}

export default App
