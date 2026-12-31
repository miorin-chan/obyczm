/** What the user is working on, kept in the browser between visits. */

import { acceptSettings, type CompilerInfo, type Example } from '../kit/index.ts'
import type { SettingValues, Task } from './engine/subject.ts'
import { LOCALES, type Locale } from './labels.ts'
import { itemsOf, planOf, type PlanItem } from './model/plan.ts'

/** A program with everything that decides what becomes of it. */
export interface Draft {
  readonly source: string
  readonly input: string
  readonly settings: SettingValues
  /** The plans among the settings, with the passes that are switched off, so that they stay in place. */
  readonly plans: Readonly<Record<string, readonly PlanItem[]>>
  /** The file that was opened, and what it says there. */
  readonly file: { readonly path: string; readonly text: string } | null
  /** What was typed over files, by their paths. */
  readonly typed: ReadonlyMap<string, string>
}

export const taskOf = ({ source, settings, file }: Draft): Task => ({ source, settings, ...(file && { path: file.path }) })

export interface Preferences {
  readonly compiler: string | null
  readonly theme: 'system' | 'light' | 'dark'
  /** The language of the page. The one of the system is what the browser asks for. */
  readonly language: 'system' | Locale
  readonly showChanges: boolean
}

const plansOf = ({ controls }: CompilerInfo, settings: SettingValues): Draft['plans'] =>
  Object.fromEntries(Object.entries(controls).flatMap(([key, control]) =>
    (control.kind === 'plan' ? [[key, itemsOf(control, settings[key] as readonly string[])]] : [])))

export function startDraft(info: CompilerInfo, example: Example = info.examples[0], settings: SettingValues = acceptSettings(info.controls, {})): Draft {
  return { source: example.source, input: example.input ?? '', settings, plans: plansOf(info, settings), file: null, typed: new Map() }
}

/** What was typed over files, when another program takes the place of this one. A look at what a file says changes nothing. */
const keepTyped = ({ source, file, typed }: Draft): Draft['typed'] =>
  (!file || source === file.text ? typed : new Map([...typed, [file.path, source]]))

export const withExample = (info: CompilerInfo, draft: Draft, example: Example): Draft =>
  ({ ...startDraft(info, example, draft.settings), typed: keepTyped(draft) })

/** Opens a file as it was left. Opening it once more changes between what was typed and what the file says. */
export function withFile(draft: Draft, path: string, text: string): Draft {
  const showsTyped = draft.file?.path === path && draft.source !== draft.file.text
  const typed = keepTyped(draft)
  return { ...draft, source: showsTyped ? text : typed.get(path) ?? text, file: { path, text }, typed }
}

export const withPlan = (draft: Draft, key: string, items: readonly PlanItem[]): Draft => ({
  ...draft, plans: { ...draft.plans, [key]: items }, settings: { ...draft.settings, [key]: planOf(items) },
})

/** What outlasts the page. Only for the open file, that includes what was typed while the page shows what the file says. */
export const toSave = ({ source, input, settings, file, typed }: Draft) =>
  ({ source, input, settings, file, typed: file && typed.get(file.path) })

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null

const isFile = (value: unknown): value is NonNullable<Draft['file']> => isRecord(value) && typeof value.path === 'string' && typeof value.text === 'string'

/** Takes over what still makes sense. The compiler may have changed since it was saved. */
export function restoreDraft(info: CompilerInfo, saved: unknown): Draft {
  const start = startDraft(info)
  if (!isRecord(saved)) return start
  const settings = acceptSettings(info.controls, isRecord(saved.settings) ? saved.settings : {})
  const file = isFile(saved.file) ? saved.file : null
  return {
    source: typeof saved.source === 'string' ? saved.source : start.source,
    input: typeof saved.input === 'string' ? saved.input : start.input,
    settings, plans: plansOf(info, settings), file,
    typed: file && typeof saved.typed === 'string' ? new Map([[file.path, saved.typed]]) : start.typed,
  }
}

const KEY = 'obyczm'

function read(name: string): unknown {
  try { return JSON.parse(localStorage.getItem(`${KEY}/${name}`) ?? 'null') } catch { return null }
}

function write(name: string, value: unknown): void {
  try { localStorage.setItem(`${KEY}/${name}`, JSON.stringify(value)) } catch { /* A private window keeps nothing. */ }
}

export const loadDraft = (info: CompilerInfo): Draft => restoreDraft(info, read(`draft/${info.id}`))
export const saveDraft = (info: CompilerInfo, draft: Draft): void => write(`draft/${info.id}`, toSave(draft))

export function loadPreferences(): Preferences {
  const saved = read('preferences')
  const { compiler, theme, language, showChanges } = isRecord(saved) ? saved : {}
  return {
    compiler: typeof compiler === 'string' ? compiler : null,
    theme: theme === 'light' || theme === 'dark' ? theme : 'system',
    language: LOCALES.find((item) => item === language) ?? 'system',
    showChanges: showChanges !== false,
  }
}
export const savePreferences = (preferences: Preferences): void => write('preferences', preferences)
