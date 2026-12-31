/** One compiler at work: its stages as cards on a canvas, and the passes between them on a timeline. */

import { useCallback, useContext, useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { clampZoom, type CanvasEdge, type ViewportInsets } from '@miorin/spatial-canvas'
import { EdgesLayer, useSpatialCamera, type DrawEdges } from '@miorin/spatial-canvas/react'
import { nodesInside, type Fact, type TextView } from '../trace/index.ts'
import type { Subject } from './engine/subject.ts'
import { LabelsContext } from './labels.ts'
import type { Mark, Span } from './model/body.ts'
import { alignCards, LINE, CARD, pipelineEdges, placeCards, threadEdges, type Note } from './model/layout.ts'
import { cardsOf, type Card, type Picture } from './model/picture.ts'
import { anchorsOf, levelOf, lightsIn, NO_LIGHTS, NOTHING, relate, sameFocus, type Focus, type Lights, type Related } from './model/relate.ts'
import { makerOf, neighborStep, type Step, type StepKey } from './model/steps.ts'
import { reveal, useGliding, useGlidingCamera } from './motion.ts'
import { taskOf, type Draft } from './session.ts'
import type { Highlight, RegisterColors } from './ui/Body.tsx'
import { CardView, type CardActions, type EditorProps, type Place } from './ui/CardView.tsx'
import { ICONS } from './ui/icons.tsx'
import { Timeline } from './ui/Timeline.tsx'
import { useEvaluations, useObservation } from './use-observation.ts'

interface WorkspaceProps {
  readonly subject: Subject
  readonly draft: Draft
  readonly showChanges: boolean
  readonly columnWidth: number
  readonly onDraft: (draft: Draft) => void
  readonly children: (byName: boolean) => ReactNode
}

const MARGIN = 24
const NO_SHIFT: ReadonlyMap<string, number> = new Map()
const PLAY_MILLIS = 1100

/** Neither a folded card nor one of an earlier program takes part. */
const lightsOf = (card: Card, related: Related): Lights => (card.stale || card.collapsed ? NO_LIGHTS : lightsIn(card.body, related))

/** Something that was pointed at, in the compilation that it belongs to. */
interface Held {
  readonly focus: Focus
  readonly row: number
  readonly picture: Picture
}

/** A new compilation names its nodes anew. Only those of an unchanged source text get the same names again. */
const isCurrent = ({ focus, picture }: Held, now: Picture): boolean =>
  picture === now || (focus.card === now.stages[0]!.id && picture.source === now.source)

/** A place that stays lit, and that all cards line up with. */
interface Pin extends Held {
  /** Where the cards stood when it was set. */
  readonly shifts: ReadonlyMap<string, number>
}

export function Workspace({ subject, draft, showChanges, columnWidth, onDraft, children }: WorkspaceProps) {
  const labels = useContext(LabelsContext)
  const { info } = subject
  const { source, input } = draft
  const { observation, picture, good, busy, crash } = useObservation(subject, taskOf(draft))
  const evaluations = useEvaluations(observation, input)

  const [chosen, setChosen] = useState<Readonly<Record<string, StepKey>>>({})
  const [current, setCurrent] = useState<StepKey | null>(null)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const [heldHover, setHover] = useState<Held | null>(null)
  const [heldPin, setPin] = useState<Pin | null>(null)
  const hover = heldHover && isCurrent(heldHover, picture) ? heldHover : null
  const pin = heldPin && isCurrent(heldPin, picture) ? heldPin : null
  const [playing, setPlaying] = useState(false)

  // --- What is on the canvas -----------------------------------------------------------------------------------------

  const { steps } = picture
  /** The text in the editor, with everything the compiler found out about it as long as it is the same text. */
  const text = useMemo((): TextView => {
    const { view } = picture.trace.artifacts[0]!
    return picture.source === source && view.kind === 'text' ? view : { kind: 'text', lines: info.highlight(source), regions: [] }
  }, [info, picture, source])
  const cards = useMemo(
    () => cardsOf(picture, good, { chosen, collapsed, showChanges, columnWidth, evaluations, draft: text, asksInput: info.input !== undefined }),
    [picture, good, chosen, collapsed, showChanges, columnWidth, evaluations, text, info],
  )
  const shown = useMemo(() => new Set(cards.flatMap(({ step, stale }) => (step && !stale ? [step.key] : []))), [cards])
  const registers = useMemo((): RegisterColors => new Map(cards.flatMap(({ body }) => (body.kind === 'graph' ? body.rows : [])
    .flatMap((row) => (row.kind === 'node' && row.node.mark?.kind === 'color' ? [[row.node.mark.name, row.node.mark.index] as const] : [])))), [cards])

  // --- What belongs together -----------------------------------------------------------------------------------------

  const focus = (hover ?? pin)?.focus ?? null
  const related = useMemo(() => (focus ? relate(focus, picture.family) : NOTHING), [picture, focus])
  const lights = useMemo(() => cards.map((card) => lightsOf(card, related)), [cards, related])

  const target = useMemo(() => {
    if (!pin) return NO_SHIFT
    const pinned = relate(pin.focus, picture.family)
    const rows = new Map(cards.flatMap((card): [string, number][] => {
      const row = levelOf(lightsOf(card, pinned))
      return row === null ? [] : [[card.id, row]]
    }))
    return alignCards({ card: pin.focus.card, row: pin.row }, rows, pin.shifts)
  }, [pin, picture, cards])
  const shifts = useGliding(target)
  const boxes = useMemo(() => placeCards(cards.map(({ shape }) => shape), shifts), [cards, shifts])

  // --- The camera ----------------------------------------------------------------------------------------------------

  const drawEdges = useRef<DrawEdges | null>(null)
  const hud = useRef<HTMLDivElement | null>(null)
  const timeline = useRef<HTMLElement | null>(null)
  /** What the islands leave free. */
  const getInsets = useCallback((): Required<ViewportInsets> => ({
    left: MARGIN, right: MARGIN,
    top: (hud.current?.offsetTop ?? 0) + (hud.current?.offsetHeight ?? 0) + MARGIN,
    bottom: (timeline.current?.offsetHeight ?? 0) + MARGIN,
  }), [])
  const camera = useSpatialCamera({
    initialCamera: { x: MARGIN, y: 4 * MARGIN, zoom: 1 }, getInsets, onFrame: (next) => drawEdges.current?.(next),
  })
  const glide = useGlidingCamera(camera)
  const { viewportSize, cameraRef } = camera

  const homed = useRef(false)
  useEffect(() => {
    // The first look: as many cards as are still readable, from the left.
    if (homed.current || viewportSize.width === 0 || boxes.size < 2) return
    homed.current = true
    const third = [...boxes.values()][Math.min(2, boxes.size - 1)]!
    const { left, right, top } = getInsets()
    const zoom = clampZoom(Math.min(1, Math.max(0.7, (viewportSize.width - left - right) / (third.x + third.width))))
    camera.updateCamera({ x: left, y: top + MARGIN, zoom })
  }, [boxes, viewportSize, camera, getInsets])

  /** The step that was just chosen; the camera follows once its card is laid out. */
  const [wanted, setWanted] = useState<{ readonly stage: string } | null>(null)
  useEffect(() => {
    const box = wanted && boxes.get(wanted.stage)
    const card = cards.find(({ id }) => id === wanted?.stage)
    if (!box || !card) return
    setWanted(null)
    const row = Math.max(0, card.body.rows.findIndex((item) => item.kind === 'added' || item.kind === 'removed'))
    const top = row < 8 ? 0 : CARD.head + CARD.pad + (row - 2) * LINE
    glide(reveal({ ...box, y: box.y + top, height: Math.min(box.height - top, 10 * LINE) }, cameraRef.current, viewportSize, getInsets()))
  }, [wanted, boxes, cards, glide, cameraRef, viewportSize, getInsets])

  // --- Actions -------------------------------------------------------------------------------------------------------

  const showStep = useCallback((step: Step) => {
    setCurrent(step.key)
    if (!step.at) return
    const { stage } = step.at
    setChosen((last) => ({ ...last, [stage.id]: step.key }))
    setCollapsed((last) => last.difference(new Set([stage.id])))
    setWanted({ stage: stage.id })
  }, [])

  const actions = useMemo((): CardActions => {
    const focusOn = (card: Card, place: Place | Note): Focus => {
      if ('nodes' in place) return { card: card.id, nodes: place.nodes, symbol: null, inside: new Set() }
      const { body } = card
      const removed = body.kind === 'text' && body.rows[place.row]?.kind === 'removed'
      const view = body.kind === 'text' ? (removed ? body.before! : body.view) : null
      return {
        card: card.id, symbol: place.symbol, nodes: place.node ? [place.node] : [],
        inside: view && place.node ? nodesInside(view, place.node) : new Set(),
      }
    }
    return {
      point: (card, place) => {
        if (!place || card.stale) return setHover(null)
        const { picture: now } = latest.current
        const next = { focus: focusOn(card, place), row: place.row ?? 0, picture: now }
        setHover((last) => (last && last.picture === now && last.row === next.row && sameFocus(last.focus, next.focus) ? last : next))
      },
      pin: (card, place) => {
        if (!place || card.stale) return setPin(null)
        const { picture: now, shifts: from } = latest.current
        const next = focusOn(card, place)
        setPin((last) => (last && isCurrent(last, now) && sameFocus(last.focus, next) ? null
          : { focus: next, row: place.row ?? 0, picture: now, shifts: from }))
      },
      showVersion: (card, version) => {
        const step = makerOf(latest.current.picture.steps, card.stage, version)
        if (step) showStep(step)
      },
      collapse: (card, folded) => setCollapsed((last) => (folded ? last.union(new Set([card.id])) : last.difference(new Set([card.id])))),
    }
  }, [showStep])
  const latest = useRef({ picture, shifts })
  latest.current = { picture, shifts }

  useEffect(() => {
    if (!playing) return
    const next = neighborStep(steps, current, 1)
    if (!next) return setPlaying(false)
    const timer = setTimeout(() => showStep(next), current === null ? 0 : PLAY_MILLIS)
    return () => clearTimeout(timer)
  }, [playing, steps, current, showStep])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPin(null)
      const busyElsewhere = event.target instanceof HTMLElement && event.target.closest('input, textarea, select') !== null
      const direction = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : null
      if (busyElsewhere || direction === null || event.altKey || event.metaKey || event.ctrlKey) return
      const step = neighborStep(latest.current.picture.steps, current, direction)
      if (!step || (current === null && direction === -1)) return
      event.preventDefault()
      setPlaying(false)
      showStep(step)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [current, showStep])

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    // A finger pans wherever it lands. It has to move first, so a tap still clicks and a long press still selects.
    if (event.pointerType === 'touch') return camera.startPan(event)
    const over = event.target as HTMLElement
    if (event.button === 1 || (event.button === 0 && !over.closest('.code, button, input, textarea, select'))) {
      event.preventDefault()
      camera.startPan(event)
    }
  }

  // --- Drawing -------------------------------------------------------------------------------------------------------

  const edges = useMemo((): readonly CanvasEdge[] => {
    const threads = focus ? threadEdges(cards.map(({ id }, index) => ({ id, anchors: anchorsOf(lights[index]!, focus) })), boxes, picture.family) : []
    return [...pipelineEdges(cards.map(({ id, stage }) => ({ id, from: stage.from.filter((other) => boxes.has(other)) })), boxes, threads.length > 0), ...threads]
  }, [picture, cards, focus, lights, boxes])
  const listEdges = useCallback(() => edges, [edges])

  const editor = useMemo((): EditorProps => ({
    source, input: info.input ? { ...info.input, value: input } : null,
    onSource: (next) => { setPin(null); onDraft({ ...draft, source: next }) },
    onInput: (next) => onDraft({ ...draft, input: next }),
  }), [source, input, info, draft, onDraft])
  /** What all stages know about the thing under the pointer. */
  const facts = useMemo(() => {
    if (!hover) return null
    const keys = new Set([...hover.focus.nodes, ...related.strong, ...(related.symbol ? [related.symbol] : [])])
    const found = cards.filter(({ stale }) => !stale).flatMap(({ stage, version }): readonly Fact[] => {
      const known = stage.versions[version]!.artifact.facts
      return [...keys].flatMap((key) => known[key] ?? [])
    })
    return { row: hover.row, facts: [...new Map(found.map((fact) => [`${fact.label} ${fact.value}`, fact])).values()].slice(0, 4) }
  }, [hover, related, cards])
  const errors = useMemo((): readonly Span[] => (picture.source !== source ? [] : picture.diagnostics.flatMap(({ at }) => (at
    ? [{ row: at.from.line, from: at.from.column, to: at.to.line === at.from.line ? Math.max(at.to.column, at.from.column + 1) : Infinity }]
    : []))), [picture, source])
  const drawn = useMemo(() => cards.map((card, index) => {
    const { strong, soft, symbol } = lights[index]!
    const all = (list: readonly Mark[]) => list.flatMap(({ spans }) => spans)
    const highlights: readonly Highlight[] = [
      { kind: 'created', spans: card.created },
      { kind: 'soft', spans: all(soft) },
      { kind: 'strong', spans: all(strong) },
      { kind: 'symbol', spans: symbol },
      { kind: 'error', spans: card.step === null ? errors : [] },
    ]
    return { highlights, notes: new Set(card.notes.filter(({ nodes }) => nodes.some((node) => related.strong.has(node))).map(({ key }) => key)) }
  }), [cards, lights, related, errors])

  return (
    <>
      <div className="viewport" ref={camera.viewportRef} onPointerDown={onPointerDown}>
        <div className="grid" ref={camera.gridRef} style={camera.gridStyle()} />
        <div className="world" ref={camera.worldRef} style={camera.worldStyle()}>
          {cards.map((card, index) => {
            const { x, y } = boxes.get(card.id)!
            return (
              <div key={card.id} className="placed" style={{ transform: `translate(${x}px, ${y}px)`, width: card.shape.width, height: card.shape.height }}>
                <CardView
                  card={card} highlights={drawn[index]!.highlights} litNotes={drawn[index]!.notes} columnWidth={columnWidth}
                  actions={actions} registers={registers} editor={card.step === null ? editor : null}
                  facts={hover?.focus.card === card.id ? facts : null}
                />
              </div>
            )
          })}
        </div>
        <EdgesLayer className="edges" edges={listEdges} viewportWidth={viewportSize.width} viewportHeight={viewportSize.height} cameraRef={cameraRef} drawRef={drawEdges} />
      </div>
      <div className="hud" ref={hud}>{children(picture.trace.provenance === 'by-name')}</div>
      {crash && <p className="banner" role="alert"><b>{labels.crashed}</b> {crash}</p>}
      <Timeline
        ref={timeline} steps={steps} current={current} shown={shown} evaluations={evaluations} playing={playing} busy={busy}
        onStep={(step) => { setPlaying(false); showStep(step) }}
        onPlay={(next) => { if (next && !neighborStep(steps, current, 1)) setCurrent(null); setPlaying(next) }}
      />
      <div className="dock island">
        <button type="button" className="hud-button hud-icon" aria-label={labels.zoomOut} title={labels.zoomOut} onClick={() => camera.zoomBy(1 / 1.2)}>{ICONS.minus}</button>
        <button type="button" className="hud-button zoom" ref={camera.zoomReadoutRef} title={labels.zoomReset} onClick={() => camera.zoomBy('reset')}>{Math.round(camera.camera.zoom * 100)}%</button>
        <button type="button" className="hud-button hud-icon" aria-label={labels.zoomIn} title={labels.zoomIn} onClick={() => camera.zoomBy(1.2)}>{ICONS.plus}</button>
        <i className="separator" />
        <button type="button" className="hud-button hud-icon" aria-label={labels.fit} title={labels.fit} onClick={() => camera.fitBoxes([...boxes.values()])}>{ICONS.fit}</button>
      </div>
    </>
  )
}
