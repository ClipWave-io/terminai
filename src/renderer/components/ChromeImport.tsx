import { useEffect, useState, type JSX } from 'react'

/**
 * Import from Chrome into TerminAI Browser (Settings › General and the onboarding): Chrome's logins and saved passwords,
 * from every Chrome profile (or the one picked); after that new ones follow by themselves. macOS keeps other apps' data private, so the first time it needs Full Disk Access for TerminAI: then the
 * message says so plainly, with a button to the right page of System Settings, and Import works once it is on.
 */
export function ChromeImport({ big = false }: { big?: boolean }): JSX.Element {
  const [state, setState] = useState<'' | 'busy' | 'fda' | string>('')
    const go = () => {
    setState('busy')
    void window.term.browser.importChrome()
      .then(r => setState(`Imported from ${r.profile}: ${(r.sites ?? r.cookies).toLocaleString()} signed-in sites, ${r.passwords.toLocaleString()} passwords. New logins in Chrome follow by themselves.`))
      .catch(e => { const m = String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); setState(/NEEDS_FULL_DISK_ACCESS|EPERM|EACCES/.test(m) ? 'fda' : `Could not import: ${m}`) })
  }
  return <span className={`chrome-import${big ? ' big' : ''}`}>
    {state === 'fda' && <small className="hint chrome-import-msg">macOS keeps Chrome's data private. Turn on <b>TerminAI</b> in Privacy &amp; Security › Full Disk Access, then click Import again.
      <button className="todo-link" onClick={() => void window.term.browser.openFullDiskAccess()}>Open Full Disk Access</button></small>}
    {state && state !== 'busy' && state !== 'fda' && <small className="hint chrome-import-msg">{state}</small>}
    <span className="chrome-import-row">
      <button className={big ? 'onb-primary' : 'btn'} disabled={state === 'busy'} onClick={go}>{state === 'busy' ? 'Importing…' : 'Import from Chrome'}</button>
    </span>
  </span>
}

/** Settings › TerminAI Browser profile: one per Chrome profile, by the names Chrome shows, or all of them mixed. */
export function BrowserProfilePicker({ value, onChange }: { value: string; onChange: (key: string) => void }): JSX.Element {
  const [profiles, setProfiles] = useState<{ dir: string; name: string }[]>([])
  useEffect(() => void window.term.browser.chromeProfiles().then(setProfiles).catch(() => {}), [])
  const key = (dir: string) => dir.split('/').pop() ?? dir
  return <select value={value} onChange={e => onChange(e.target.value)} aria-label="TerminAI Browser profile">
    {profiles.map(p => <option key={p.dir} value={key(p.dir)}>{p.name}</option>)}
    <option value="">All Chrome profiles, mixed</option>
    {value && !profiles.some(p => key(p.dir) === value) && <option value={value}>{value}</option>}
  </select>
}
