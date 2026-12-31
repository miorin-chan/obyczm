/** The rows of a card and everything drawn on top of them, on the character grid that the model computes with. */

import { memo, type CSSProperties, type ReactNode } from 'react'
import type { Token } from '../../trace/index.ts'
import { rowEnd, type Body, type GraphRow, type Span, type TextRow } from '../model/body.ts'
import { CARD, LINE, originOf, type Note } from '../model/layout.ts'

/** What color a register has, by its name. */
export type RegisterColors = ReadonlyMap<string, number>

/** Colors that can be told apart run out after eight; the registers beyond are gray, and all are named. */
export const colorClass = (index: number | undefined): string => (index !== undefined && index < 8 ? `hue-${index}` : 'hue-none')

const Tokens = ({ tokens, registers }: { readonly tokens: readonly Token[]; readonly registers: RegisterColors | null }) =>
  tokens.map(({ text, role }, index) => (
    <span key={index} className={role === 'register' && registers?.has(text) ? `t-register ${colorClass(registers.get(text))}` : `t-${role}`}>{text}</span>
  ))

const Line = memo(
  ({ row, y, registers }: { readonly row: TextRow; readonly y: number; readonly registers: RegisterColors | null }) => (
    <div className="line" data-kind={row.kind} style={{ transform: `translateY(${y}px)` }}>
      <Tokens tokens={row.tokens} registers={registers} />
    </div>
  ),
  (a, b) => a.row.tokens === b.row.tokens && a.row.kind === b.row.kind && a.y === b.y && a.registers === b.registers,
)

const Name = ({ row, y }: { readonly row: GraphRow; readonly y: number }) => (
  <div className="line" data-kind={row.kind} style={{ transform: `translateY(${y}px)` }}>
    {row.kind === 'title' ? row.text : (
      <>
        {row.node.label}
        {row.node.mark && <>{'  '}<span className="home" data-kind={row.node.mark.kind}>{row.node.mark.name}</span></>}
      </>
    )}
  </div>
)

const middle = (row: number): number => (row + 0.5) * LINE

/** Edges as arches at the side of the list. The further apart two names are, the wider the arch. */
function Arches({ body, lit }: { readonly body: Extract<Body, { kind: 'graph' }>; readonly lit: ReadonlySet<number> }) {
  const start = CARD.arches - 14
  const reach = (distance: number) => Math.min(start - 6, 7 + 17 * Math.sqrt(distance))
  return (
    <svg className="arches" width={CARD.arches} height={body.rows.length * LINE}>
      {body.arcs.map(([from, to]) => {
        const x = start - 4 - reach(to - from) * 1.25
        return (
          <path
            key={`${from} ${to}`} data-lit={lit.has(from) || lit.has(to)}
            d={`M ${start - 4} ${middle(from)} C ${x} ${middle(from)}, ${x} ${middle(to)}, ${start - 4} ${middle(to)}`}
          />
        )
      })}
      {body.rows.map((row, index) => row.kind === 'node' && (
        <circle
          key={row.key} cx={start} cy={middle(index)} r="4.5"
          className={row.node.mark?.kind === 'color' ? colorClass(row.node.mark.index) : row.node.mark ? 'spilled' : 'undecided'}
        />
      ))}
    </svg>
  )
}

export interface Highlight {
  /** Decides how it looks. */
  readonly kind: 'created' | 'soft' | 'strong' | 'symbol' | 'error'
  readonly spans: readonly Span[]
}

interface BodyViewProps {
  readonly body: Body
  readonly highlights: readonly Highlight[]
  readonly columnWidth: number
  /** Width of the card without its notes. */
  readonly width: number
  readonly registers: RegisterColors | null
  readonly children?: ReactNode
}

export function BodyView({ body, highlights, columnWidth, width, registers, children }: BodyViewProps) {
  const origin = originOf(body.kind)
  const lit = new Set(highlights.flatMap(({ kind, spans }) => (kind === 'strong' || kind === 'symbol' ? spans.map(({ row }) => row) : [])))
  return (
    <>
      <div className="highlights">
        {highlights.flatMap(({ kind, spans }, group) => spans.map(({ row, from, to }, index) => {
          const left = origin + from * columnWidth
          return (
            <i
              key={`${group} ${index}`} className={`h-${kind}`}
              style={{ left: left - 2, top: row * LINE, width: Math.min(origin + to * columnWidth, width - 8) - left + 4 }}
            />
          )
        }))}
      </div>
      {body.kind === 'graph' && <Arches body={body} lit={lit} />}
      <div className="lines" style={{ '--origin': `${origin}px` } as CSSProperties}>
        {body.kind === 'text'
          ? body.rows.map((row, index) => <Line key={row.key} row={row} y={index * LINE} registers={registers} />)
          : body.rows.map((row, index) => <Name key={row.key} row={row} y={index * LINE} />)}
      </div>
      {children}
    </>
  )
}

/** Compiler messages quote code in backticks. */
const inline = (message: string): ReactNode =>
  message.split('`').map((part, index) => (index % 2 === 1 ? <code key={index}>{part}</code> : part))

interface NotesProps {
  readonly notes: readonly Note[]
  readonly body: Body
  readonly columnWidth: number
  readonly left: number
  /** The notes that belong to what is pointed at. */
  readonly lit: ReadonlySet<string>
  readonly onPoint: (note: Note | null) => void
  readonly onPin: (note: Note) => void
}

/** What a pass has to say, next to the lines it says it about. */
export const Notes = memo(({ notes, body, columnWidth, left, lit, onPoint, onPin }: NotesProps) => {
  const height = Math.max(0, ...notes.map((note) => note.y + note.height), body.rows.length * LINE)
  return (
    <>
      <svg className="tethers" width={left} height={height}>
        {notes.map(({ key, row, y, tone }) => {
          if (row === null) return null
          const [x, from, to] = [Math.min(originOf(body.kind) + rowEnd(body, row) * columnWidth + 8, left - 24), middle(row), y + 10]
          return <path key={key} data-tone={tone} data-lit={lit.has(key)} d={`M ${x} ${from} H ${left - 26} C ${left - 14} ${from}, ${left - 18} ${to}, ${left - 4} ${to}`} />
        })}
      </svg>
      <ul className="notes" style={{ left }}>
        {notes.map((note) => (
          <li key={note.key} style={{ top: note.y, minHeight: note.height }}>
            <button
              type="button" data-tone={note.tone} data-lit={lit.has(note.key)}
              onPointerEnter={({ pointerType }) => { if (pointerType !== 'touch') onPoint(note) }}
              onPointerLeave={() => onPoint(null)} onClick={() => onPin(note)}
            >
              {inline(note.message)}{note.count > 1 && <b> ×{note.count}</b>}
            </button>
          </li>
        ))}
      </ul>
    </>
  )
})
