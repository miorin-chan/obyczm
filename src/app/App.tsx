import { useCallback, useEffect, useMemo, useState } from 'react'
import type { NonEmpty } from '../kit/index.ts'
import type { Subject } from './engine/subject.ts'
import { LABELS, LabelsContext } from './labels.ts'
import { cardVariables } from './model/layout.ts'
import { loadDraft, loadPreferences, saveDraft, savePreferences, withExample, withFile, withPlan, type Draft } from './session.ts'
import { ControlIsland, SettingsMenu, SubjectIsland } from './ui/Hud.tsx'
import { ICONS } from './ui/icons.tsx'
import { Workspace } from './Workspace.tsx'

/** How wide one character of code is, in pixels. */
function measureColumn(): number {
  const probe = document.createElement('span')
  probe.className = 'probe'
  probe.textContent = '0'.repeat(200)
  document.body.append(probe)
  const { width } = probe.getBoundingClientRect()
  probe.remove()
  return width / 200
}

export function App({ subjects }: { readonly subjects: NonEmpty<Subject> }) {
  const [preferences, setPreferences] = useState(loadPreferences)
  const [columnWidth] = useState(measureColumn)
  const subject = subjects.find(({ info }) => info.id === preferences.compiler) ?? subjects[0]
  const { info } = subject

  const [drafts, setDrafts] = useState<Readonly<Record<string, Draft>>>({})
  const draft = useMemo(() => drafts[info.id] ?? loadDraft(info), [drafts, info])
  const onDraft = useCallback((next: Draft) => setDrafts((last) => ({ ...last, [info.id]: next })), [info])
  /** Goes up whenever a program is replaced as a whole, which starts the canvas afresh. */
  const [opened, setOpened] = useState(0)
  /** Files take a while to arrive, so this starts from the draft as it is by then. */
  const open = (change: (last: Draft) => Draft) => {
    setDrafts((last) => ({ ...last, [info.id]: change(last[info.id] ?? draft) }))
    setOpened((count) => count + 1)
  }

  useEffect(() => {
    const changed = drafts[info.id]
    if (changed) saveDraft(info, changed)
  }, [drafts, info])
  useEffect(() => savePreferences(preferences), [preferences])

  const { theme, language, showChanges } = preferences
  const locale = language !== 'system' ? language : navigator.language.startsWith('zh') ? 'zh' : 'en'
  const labels = LABELS[locale]
  useEffect(() => {
    document.documentElement.lang = locale
    if (theme === 'system') delete document.documentElement.dataset.theme
    else document.documentElement.dataset.theme = theme
  }, [locale, theme])

  return (
    <LabelsContext value={labels}>
      <div className="app" style={cardVariables}>
        <Workspace key={`${info.id} ${opened}`} subject={subject} draft={draft} showChanges={showChanges} columnWidth={columnWidth} onDraft={onDraft}>
          {(byName) => (
            <>
              <SubjectIsland
                subjects={subjects} subject={subject} path={draft.file?.path} byName={byName}
                onSubject={(next) => setPreferences((last) => ({ ...last, compiler: next.info.id }))}
                onExample={(example) => open((last) => withExample(info, last, example))}
                onFile={(path, text) => open((last) => withFile(last, path, text))}
              />
              <ControlIsland
                info={info} draft={draft}
                onPlan={(key, items) => onDraft(withPlan(draft, key, items))}
                onSetting={(key, value) => onDraft({ ...draft, settings: { ...draft.settings, [key]: value } })}
              />
              <div className="island">
                <button type="button" className="hud-button" aria-pressed={showChanges} aria-label={labels.changes} title={labels.changesHint} onClick={() => setPreferences({ ...preferences, showChanges: !showChanges })}>
                  {ICONS.changes}<span>{labels.changes}</span>
                </button>
                <i className="separator" />
                <SettingsMenu preferences={preferences} onChange={(change) => setPreferences({ ...preferences, ...change })} />
              </div>
            </>
          )}
        </Workspace>
      </div>
    </LabelsContext>
  )
}
