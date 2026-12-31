import { memo, useContext, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import type { Evaluation, Fact } from '../../trace/index.ts'
import { hitTest, rowEnd, type Hit } from '../model/body.ts'
import { LINE, originOf, type Note, type Problem } from '../model/layout.ts'
import type { Card, Outcome } from '../model/picture.ts'
import { LabelsContext } from '../labels.ts'
import { BodyView, Notes, type Highlight, type RegisterColors } from './Body.tsx'
import { ICONS } from './icons.tsx'

/** A place in a card: a row, and what stands there. */
export interface Place extends Hit {
  readonly row: number
}

export interface CardActions {
  readonly point: (card: Card, place: Place | Note | null) => void
  readonly pin: (card: Card, place: Place | Note | null) => void
  readonly showVersion: (card: Card, version: number) => void
  readonly collapse: (card: Card, collapsed: boolean) => void
}

export interface EditorProps {
  readonly source: string
  readonly input: { readonly title: string; readonly hint: string; readonly value: string } | null
  readonly onSource: (source: string) => void
  readonly onInput: (input: string) => void
}

interface CardViewProps {
  readonly card: Card
  readonly highlights: readonly Highlight[]
  readonly litNotes: ReadonlySet<string>
  readonly columnWidth: number
  readonly registers: RegisterColors | null
  readonly actions: CardActions
  /** Only the source text can be edited. */
  readonly editor: EditorProps | null
  /** What is known about the thing the pointer is on, behind the end of its line. */
  readonly facts: { readonly row: number; readonly facts: readonly Fact[] } | null
}

export const CardView = memo(function CardView(props: CardViewProps) {
  const { card, highlights, litNotes, columnWidth, registers, actions, editor, facts } = props
  const labels = useContext(LabelsContext)
  const { stage, body, notes, shape } = card
  const { title } = stage.language
  const pressed = useRef<{ readonly x: number; readonly y: number; readonly touch: boolean } | null>(null)

  if (card.collapsed) {
    return (
      <button type="button" className="spine" aria-label={labels.expand(title)} title={labels.expand(title)} onClick={() => actions.collapse(card, false)}>
        <span>{title}</span>
      </button>
    )
  }

  const placeAt = (event: Pick<MouseEvent<HTMLElement>, 'currentTarget' | 'clientX' | 'clientY'>): Place | null => {
    const element = event.currentTarget
    const rect = element.getBoundingClientRect()
    const zoom = rect.width / element.offsetWidth
    const row = Math.floor((event.clientY - rect.top) / zoom / LINE)
    const hit = hitTest(body, row, Math.floor(((event.clientX - rect.left) / zoom - originOf(body.kind)) / columnWidth))
    return hit && { ...hit, row }
  }
  const press = ({ button, clientX: x, clientY: y, pointerType, target }: PointerEvent<HTMLElement>) => {
    // A note answers for itself.
    pressed.current = button === 0 && !(target as Element).closest('button') ? { x, y, touch: pointerType === 'touch' } : null
  }
  const pin = (event: MouseEvent<HTMLElement>) => {
    const start = pressed.current
    // With a mouse, a drag selects text. A finger that has dragged or selected something does not click.
    // The keyboard clicks without a press, and without any `detail`.
    if (event.detail > 0 && start && (start.touch || Math.hypot(event.clientX - start.x, event.clientY - start.y) < 4)) {
      // A click only knows whole pixels, and could miss what is lit by a fraction of one.
      actions.pin(card, placeAt({ currentTarget: event.currentTarget, clientX: start.x, clientY: start.y }))
    }
  }

  return (
    <article className="card" data-lane={editor ? 'source' : stage.lane} data-stale={card.stale} aria-label={title}>
      <CardHead card={card} actions={actions} />
      <div
        className="code" style={{ height: shape.bodyHeight }}
        onPointerMove={(event) => { if (event.buttons === 0) actions.point(card, placeAt(event)) }}
        onPointerLeave={() => actions.point(card, null)}
        onPointerDown={press} onClick={pin}
      >
        <BodyView body={body} highlights={highlights} columnWidth={columnWidth} width={shape.codeWidth} registers={registers}>
          {editor && <Editor {...editor} onPin={(row, column) => { const hit = hitTest(body, row, column); actions.pin(card, hit && { ...hit, row }) }} />}
        </BodyView>
        {facts && facts.facts.length > 0 && (
          <dl className="facts" style={{ top: facts.row * LINE, left: originOf(body.kind) + (rowEnd(body, facts.row) + 2) * columnWidth }}>
            {facts.facts.map(({ label, value }) => <div key={`${label} ${value}`}><dt>{label}</dt><dd>{value}</dd></div>)}
          </dl>
        )}
        {notes.length > 0 && (
          <Notes
            notes={notes} body={body} columnWidth={columnWidth} left={shape.codeWidth} lit={litNotes}
            onPoint={(note) => actions.point(card, note)} onPin={(note) => actions.pin(card, note)}
          />
        )}
      </div>
      {editor && <SourceFoot editor={editor} problems={card.problems} />}
      {card.outcome && <OutcomeFoot outcome={card.outcome} />}
    </article>
  )
})

function CardHead({ card, actions }: { readonly card: Card; readonly actions: CardActions }) {
  const labels = useContext(LabelsContext)
  const { stage, step, version } = card
  const { title } = stage.language
  const count = stage.versions.length
  return (
    <header className="card-head">
      <span className="badge">{title}</span>
      {step === null ? <span className="badge badge-you">{labels.you}</span> : (
        <span className="badge badge-pass" data-idle={step.run.result.kind === 'unchanged'} title={step.run.pass.summary}>
          {step.run.pass.title}{step.run.occurrence > 1 && ` ${step.run.occurrence}`}
        </span>
      )}
      <span className="spring" />
      {step && <span className="card-size" title={labels.size}>{labels.size} {stage.versions[version]!.artifact.size}</span>}
      {count > 1 && (
        <span className="stepper">
          <button type="button" aria-label={labels.previousVersion} disabled={version === 0} onClick={() => actions.showVersion(card, version - 1)}>{ICONS.left}</button>
          <span>v{version + 1}/{count}</span>
          <button type="button" aria-label={labels.nextVersion} disabled={version === count - 1} onClick={() => actions.showVersion(card, version + 1)}>{ICONS.right}</button>
        </span>
      )}
      {step && (
        <button type="button" className="icon-button" aria-label={labels.collapse(title)} title={labels.collapse(title)} onClick={() => actions.collapse(card, true)}>
          {ICONS.fold}
        </button>
      )}
    </header>
  )
}

/** Changes text the way typing does, so that undo knows about it. */
const insert = (text: string) => { document.execCommand('insertText', false, text) }

function Editor({ source, onSource, onPin }: EditorProps & { readonly onPin: (row: number, column: number) => void }) {
  const labels = useContext(LabelsContext)
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const { currentTarget: area, key } = event
    if (event.nativeEvent.isComposing) return
    if (key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      const above = source.slice(0, area.selectionStart).split('\n')
      onPin(above.length - 1, above.at(-1)!.length)
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return
    if (key === 'Escape') area.blur()
    if (key === 'Tab' && !event.shiftKey) {
      event.preventDefault()
      insert('  ')
    }
    if (key === 'Enter') {
      event.preventDefault()
      const line = source.slice(source.lastIndexOf('\n', area.selectionStart - 1) + 1, area.selectionStart)
      insert(`\n${/^\s*/.exec(line)![0]}`)
    }
  }
  return (
    <textarea
      className="editor" aria-label={labels.source} value={source} wrap="off" spellCheck={false} autoCapitalize="off" autoCorrect="off"
      onChange={(event) => onSource(event.target.value)} onKeyDown={onKeyDown}
    />
  )
}

function SourceFoot({ editor: { input, onInput }, problems }: { readonly editor: EditorProps; readonly problems: readonly Problem[] }) {
  const labels = useContext(LabelsContext)
  return (
    <footer className="foot-source">
      {problems.map(({ diagnostic: { message, at }, height }) => (
        <p key={`${message} ${at?.from.line}`} className="diagnostic" role="alert" style={{ height }}>
          {at && <b>{labels.line(at.from.line + 1)}</b>} {message}
        </p>
      ))}
      {input && (
        <label className="foot">
          <span>{input.title}</span>
          <input value={input.value} placeholder={input.hint} spellCheck={false} onChange={(event) => onInput(event.target.value)} />
        </label>
      )}
    </footer>
  )
}

const Figure = ({ label, children }: { readonly label: string; readonly children: ReactNode }) => <span className="figure">{label} <b>{children}</b></span>

/** More than fits next to the result, so what is missing would not be seen anyway. */
const PRINTED_SHOWN = 400

function OutcomeFoot({ outcome: { evaluation, differsFrom } }: { readonly outcome: Outcome }) {
  const labels = useContext(LabelsContext)
  const { result, printed, steps, cells } = evaluation
  return (
    <footer className="foot" data-kind={differsFrom ? 'differs' : result.kind}>
      {printed !== '' && <Figure label={labels.printed}>{printed.slice(0, PRINTED_SHOWN)}</Figure>}
      <ResultText result={result} />
      {differsFrom && <strong>{labels.differs(differsFrom)}</strong>}
      <span className="spring" />
      <Figure label={labels.steps}>{steps.toLocaleString('en')}</Figure>
      {cells > 0 && <Figure label={labels.cells}>{cells.toLocaleString('en')}</Figure>}
    </footer>
  )
}

function ResultText({ result }: { readonly result: Evaluation['result'] }) {
  const labels = useContext(LabelsContext)
  switch (result.kind) {
    case 'value': return <Figure label={labels.result}>{result.text}</Figure>
    case 'error': return <Figure label={labels.error}>{result.text}</Figure>
    case 'refused': return <span className="figure">{labels.outOfReach(result.text)}</span>
    case 'exhausted': return <span className="figure">{{ steps: labels.outOfSteps, memory: labels.outOfMemory }[result.resource]}</span>
  }
}
