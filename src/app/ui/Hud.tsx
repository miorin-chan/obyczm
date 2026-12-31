/** Islands above the canvas: which compiler, which program, and what it may do. */

import { TOUCH_SLOP } from '@miorin/spatial-canvas/react'
import { useContext, useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import type { CompilerInfo, Control, Example } from '../../kit/index.ts'
import type { Files, Subject } from '../engine/subject.ts'
import { LABELS, LabelsContext, LOCALES } from '../labels.ts'
import { appendItem, itemsOf, moveItem, toggleItem, type PlanControl, type PlanItem } from '../model/plan.ts'
import type { Draft, Preferences } from '../session.ts'
import { ICONS } from './icons.tsx'

interface MenuProps {
  readonly label: ReactNode
  readonly title?: string
  /** Whether the label is an icon. Then the title is the name of the button, and the panel ends where the button does. */
  readonly icon?: boolean
  readonly children: (close: () => void) => ReactNode
}

/** A button that opens a panel. Anything outside of the panel closes it, and what is in it can do so as well. */
export function Menu({ label, title, icon = false, children }: MenuProps) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (event: globalThis.PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false) }
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])
  return (
    <div className={icon ? 'menu menu-end' : 'menu'} ref={root}>
      <button type="button" className={icon ? 'hud-button hud-icon' : 'hud-button'} aria-expanded={open} aria-label={icon ? title : undefined} title={title} onClick={() => setOpen(!open)}>
        {label}{!icon && ICONS.down}
      </button>
      {open && <div className="menu-panel">{children(() => setOpen(false))}</div>}
    </div>
  )
}

export const MenuItem = ({ title, detail, chosen, onChoose }: {
  readonly title: string; readonly detail?: string; readonly chosen?: boolean; readonly onChoose: () => void
}) => (
  <button type="button" className="menu-item" aria-current={chosen || undefined} onClick={onChoose}>
    <b>{title}</b>{chosen && ICONS.check}
    {detail && <span>{detail}</span>}
  </button>
)

/** A few values, all of them in sight, of which one is chosen. */
function Choice<Value extends string>({ title, options, chosen, onChoose }: {
  readonly title: string
  readonly options: readonly (readonly [value: Value, name: string])[]
  readonly chosen: Value
  readonly onChoose: (value: Value) => void
}) {
  const group = useId()
  return (
    <div className="choice" role="radiogroup" aria-label={title}>
      <span>{title}</span>
      <div className="segments">
        {options.map(([value, name]) => (
          <label key={value}>
            <input type="radio" name={group} checked={value === chosen} onChange={() => onChoose(value)} />
            <span>{name}</span>
          </label>
        ))}
      </div>
    </div>
  )
}

/** How the page looks and which language it speaks. Both are rarely changed, so they are out of the way. */
export function SettingsMenu({ preferences: { theme, language }, onChange }: {
  readonly preferences: Preferences; readonly onChange: (change: Partial<Preferences>) => void
}) {
  const labels = useContext(LabelsContext)
  return (
    <Menu label={ICONS.settings} title={labels.settings} icon>
      {() => (
        <>
          <Choice
            title={labels.appearance} options={[['system', labels.system], ['light', labels.light], ['dark', labels.dark]]}
            chosen={theme} onChoose={(chosen) => onChange({ theme: chosen })}
          />
          <Choice
            title={labels.language} options={[['system', labels.system], ...LOCALES.map((locale) => [locale, LABELS[locale].ownName] as const)]}
            chosen={language} onChoose={(chosen) => onChange({ language: chosen })}
          />
        </>
      )}
    </Menu>
  )
}

const MOST_FILES = 50

/** The files whose path has every one of these words, wherever it is. */
export function findFiles(paths: readonly string[], words: string): readonly string[] {
  // macOS can write an accent as a character of its own.
  const plain = (text: string) => text.normalize('NFC').toLowerCase()
  const wanted = plain(words).split(/\s+/)
  return paths.filter((path) => wanted.every((word) => plain(path).includes(word)))
}

type Listing =
  | { readonly kind: 'asked' }
  | { readonly kind: 'found'; readonly paths: readonly string[] }
  | { readonly kind: 'refused'; readonly message: string }

export function FileList({ files, chosen, onFile }: {
  readonly files: Files; readonly chosen: string | undefined; readonly onFile: (path: string, text: string) => void
}) {
  const labels = useContext(LabelsContext)
  const [listing, setListing] = useState<Listing>({ kind: 'asked' })
  const [words, setWords] = useState('')
  const last = useRef<AbortController | null>(null)
  /** Only the last request counts, and none does after the menu has closed. */
  const ask = <Answer,>(request: (signal: AbortSignal) => Promise<Answer>, onAnswer: (answer: Answer) => void) => {
    last.current?.abort()
    const { signal } = last.current = new AbortController()
    request(signal).then((answer) => { if (!signal.aborted) onAnswer(answer) }, (error: unknown) => {
      if (!signal.aborted) setListing({ kind: 'refused', message: error instanceof Error ? error.message : String(error) })
    })
  }
  useEffect(() => {
    ask(files.list, (paths) => setListing({ kind: 'found', paths }))
    return () => last.current?.abort()
  }, [files])
  if (listing.kind === 'asked') return null
  if (listing.kind === 'refused') return <p role="alert"><b>{labels.notOpened}</b> {listing.message}</p>
  const found = findFiles(listing.paths, words)
  const open = (path: string) => ask((signal) => files.read(path, signal), (text) => onFile(path, text))
  return (
    <>
      <input
        className="menu-field" autoFocus value={words} placeholder={labels.findFile} aria-label={labels.findFile} spellCheck={false}
        onChange={(event) => setWords(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing && found[0] !== undefined) open(found[0]) }}
      />
      {found.slice(0, MOST_FILES).map((path) => {
        const name = path.lastIndexOf('/') + 1
        return <MenuItem key={path} title={path.slice(name)} detail={path.slice(0, name)} chosen={path === chosen} onChoose={() => open(path)} />
      })}
      {found.length === 0 && <p>{labels.noFile}</p>}
      {found.length > MOST_FILES && <p>{labels.moreFiles(found.length - MOST_FILES)}</p>}
    </>
  )
}

export function SubjectIsland({ subjects, subject, path, byName, onSubject, onExample, onFile }: {
  readonly subjects: readonly Subject[]
  readonly subject: Subject
  /** The file that is open. */
  readonly path: string | undefined
  readonly byName: boolean
  readonly onSubject: (subject: Subject) => void
  readonly onExample: (example: Example) => void
  readonly onFile: (path: string, text: string) => void
}) {
  const labels = useContext(LabelsContext)
  const groups = [[labels.inPage, 'page'], [labels.onMachine, 'machine']] as const
  return (
    <div className="island">
      <Menu label={subject.info.title} title={labels.compiler}>
        {(close) => groups.map(([title, place]) => {
          const found = subjects.filter((item) => item.place === place)
          return found.length > 0 && (
            <section key={place}>
              <h2>{title}</h2>
              {found.map((item) => (
                <MenuItem key={item.info.id} title={item.info.title} detail={item.info.summary} chosen={item === subject} onChoose={() => { close(); onSubject(item) }} />
              ))}
            </section>
          )
        })}
      </Menu>
      <i className="separator" />
      <Menu label={labels.examples}>
        {(close) => subject.info.examples.map((example) => (
          <MenuItem key={example.title} title={example.title} onChoose={() => { close(); onExample(example) }} />
        ))}
      </Menu>
      {subject.files && (
        <Menu label={path?.slice(path.lastIndexOf('/') + 1) ?? labels.files} title={path ?? labels.filesHint}>
          {(close) => <FileList files={subject.files!} chosen={path} onFile={(...file) => { close(); onFile(...file) }} />}
        </Menu>
      )}
      {byName && <span className="tag" title={labels.byNameHint}>{labels.byName}</span>}
    </div>
  )
}

export function ControlIsland({ info, draft, onPlan, onSetting }: {
  readonly info: CompilerInfo
  readonly draft: Draft
  readonly onPlan: (key: string, items: readonly PlanItem[]) => void
  readonly onSetting: (key: string, value: unknown) => void
}) {
  const controls = Object.entries(info.controls)
  if (controls.length === 0) return null
  return (
    <div className="island island-controls">
      {controls.map(([key, control]) => (
        <div key={key} className="control">
          {control.kind === 'plan'
            ? <Plan control={control} title={control.title} items={draft.plans[key] ?? []} onItems={(items) => onPlan(key, items)} />
            : <Setting control={control} value={draft.settings[key]} onValue={(value) => onSetting(key, value)} />}
        </div>
      ))}
    </div>
  )
}

function Setting({ control, value, onValue }: { readonly control: Control<unknown>; readonly value: unknown; readonly onValue: (value: unknown) => void }) {
  const labels = useContext(LabelsContext)
  switch (control.kind) {
    case 'plan': return null
    case 'range': {
      const number = value as number
      return (
        <span className="setting">
          {control.title}
          <span className="stepper">
            <button type="button" aria-label={`${labels.less}: ${control.title}`} disabled={number <= control.min} onClick={() => onValue(number - 1)}>{ICONS.minus}</button>
            <span>{number}</span>
            <button type="button" aria-label={`${labels.more}: ${control.title}`} disabled={number >= control.max} onClick={() => onValue(number + 1)}>{ICONS.plus}</button>
          </span>
        </span>
      )
    }
    case 'choice':
      return (
        <label className="setting">
          {control.title}
          <select value={value as string} onChange={(event) => onValue(event.target.value)}>
            {control.options.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
          </select>
        </label>
      )
  }
}

/** Passes in the order they run. */
export function Plan({ control, title, items, onItems }: {
  readonly control: PlanControl; readonly title: string; readonly items: readonly PlanItem[]; readonly onItems: (items: readonly PlanItem[]) => void
}) {
  const labels = useContext(LabelsContext)
  const free = control.order === 'free'
  const [dragged, setDragged] = useState<number | null>(null)
  const start = useRef<{ readonly x: number; readonly y: number; readonly touch: boolean } | null>(null)
  const infoOf = (id: string) => control.passes.find((item) => item.id === id)!

  useEffect(() => {
    // The handlers below do not tell fingers apart, so a second one lets go of the pass.
    const drop = (event: globalThis.PointerEvent) => {
      if (event.isPrimary || !start.current?.touch) return
      start.current = null
      setDragged(null)
    }
    window.addEventListener('pointerdown', drop, true)
    return () => window.removeEventListener('pointerdown', drop, true)
  }, [])

  const onPointerMove = (event: PointerEvent<HTMLElement>, index: number) => {
    if (!free || !start.current) return
    if (dragged === null && Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) < (start.current.touch ? TOUCH_SLOP : 5)) return
    const over = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-plan-index]')
    const target = over ? Number(over.dataset.planIndex) : index
    if (target !== index) onItems(moveItem(items, index, target))
    setDragged(target)
  }
  const onPointerUp = (index: number) => {
    if (dragged === null && start.current) onItems(toggleItem(items, index))
    start.current = null
    setDragged(null)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLElement>, index: number) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key]
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onItems(toggleItem(items, index))
    } else if (free && event.altKey && step) {
      event.preventDefault()
      event.stopPropagation()
      const target = Math.max(0, Math.min(items.length - 1, index + step))
      const chips = event.currentTarget.parentElement
      onItems(moveItem(items, index, target))
      requestAnimationFrame(() => chips?.querySelector<HTMLElement>(`[data-plan-index="${target}"]`)?.focus())
    }
  }
  return (
    <div className="plan">
      <Menu label={title}>
        {(close) => (
          <>
            <section>
              <h2>{labels.presets}</h2>
              {control.presets.map((preset) => (
                <MenuItem key={preset.title} title={preset.title} onChoose={() => { close(); onItems(itemsOf(control, preset.plan)) }} />
              ))}
            </section>
            {free && (
              <section>
                <h2>{labels.addPass}</h2>
                {control.passes.map((pass) => (
                  <MenuItem key={pass.id} title={pass.title} detail={pass.summary} onChoose={() => { close(); onItems(appendItem(items, pass.id)) }} />
                ))}
              </section>
            )}
          </>
        )}
      </Menu>
      <div className="chips" title={free ? labels.passHint : labels.fixedPassHint}>
        {items.map(({ id, on }, index) => (
          <button
            key={index} type="button" className="chip" aria-pressed={on} data-plan-index={index} data-dragged={dragged === index}
            onPointerDown={(event) => { if (event.button === 0 && event.isPrimary) { start.current = { x: event.clientX, y: event.clientY, touch: event.pointerType === 'touch' }; event.currentTarget.setPointerCapture(event.pointerId) } }}
            onPointerMove={(event) => onPointerMove(event, dragged ?? index)}
            onPointerUp={() => onPointerUp(index)} onPointerCancel={() => { start.current = null; setDragged(null) }}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {infoOf(id).title}
          </button>
        ))}
      </div>
    </div>
  )
}
