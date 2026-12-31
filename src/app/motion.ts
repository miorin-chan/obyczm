import { useCallback, useEffect, useRef, useState } from 'react'
import type { Box, Camera, ViewportInsets } from '@miorin/spatial-canvas'
import type { SpatialCamera } from '@miorin/spatial-canvas/react'

const still = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches
const MILLIS = 280
const between = (from: number, to: number, part: number): number => from + (to - from) * part

/** Calls `frame` with a part from 0 to 1 until it is done. The result stops it. */
function animate(frame: (part: number) => void): () => void {
  if (still()) { frame(1); return () => {} }
  const start = performance.now()
  let id = requestAnimationFrame(function tick(now) {
    const time = Math.min(1, Math.max(0, now - start) / MILLIS)
    if (time < 1) id = requestAnimationFrame(tick)
    frame(1 - (1 - time) ** 3)
  })
  return () => cancelAnimationFrame(id)
}

/** Follows a table of numbers smoothly. Entries that are new start where they belong. */
export function useGliding(target: ReadonlyMap<string, number>): ReadonlyMap<string, number> {
  const [current, setCurrent] = useState(target)
  const latest = useRef(current)
  latest.current = current
  useEffect(() => {
    const start = latest.current
    if (start === target) return
    return animate((part) => setCurrent(part === 1 ? target
      : new Map([...target].map(([key, to]) => [key, between(start.get(key) ?? 0, to, part)]))))
  }, [target])
  return current
}

/** The smallest pan that brings a box into view. Of a box that does not fit, it shows the beginning. */
export function reveal(box: Box, camera: Camera, viewport: { readonly width: number; readonly height: number }, insets: ViewportInsets): Camera {
  const shift = (start: number, length: number, low: number, high: number): number => {
    const end = start + length
    if (start >= low && end <= high) return 0
    return start < low || length > high - low ? low - start : high - end
  }
  const { zoom } = camera
  return {
    zoom,
    x: camera.x + shift(box.x * zoom + camera.x, box.width * zoom, insets.left ?? 0, viewport.width - (insets.right ?? 0)),
    y: camera.y + shift(box.y * zoom + camera.y, box.height * zoom, insets.top ?? 0, viewport.height - (insets.bottom ?? 0)),
  }
}

/** Moves the camera along instead of jumping. A gesture of the user ends the ride. */
export function useGlidingCamera(camera: SpatialCamera): (target: Camera) => void {
  const { updateCamera, cameraRef, viewportRef, isPanning } = camera
  const stop = useRef(() => {})
  useEffect(() => {
    const viewport = viewportRef.current
    const halt = () => stop.current()
    viewport?.addEventListener('wheel', halt, { passive: true })
    viewport?.addEventListener('pointerdown', halt)
    return () => {
      halt()
      viewport?.removeEventListener('wheel', halt)
      viewport?.removeEventListener('pointerdown', halt)
    }
  }, [viewportRef])
  return useCallback((target) => {
    stop.current()
    // Nor does one start while a pointer holds the canvas.
    if (isPanning()) return
    const start = cameraRef.current
    stop.current = animate((part) => updateCamera({
      x: between(start.x, target.x, part), y: between(start.y, target.y, part), zoom: between(start.zoom, target.zoom, part),
    }, part === 1 ? 'immediate' : 'interactive'))
  }, [cameraRef, isPanning, updateCamera])
}
