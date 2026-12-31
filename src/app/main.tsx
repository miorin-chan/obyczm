import { createRoot } from 'react-dom/client'
import { compilersOf, isExternal } from '../adapters/index.ts'
import { nonEmpty } from '../kit/index.ts'
import { App } from './App.tsx'
import { machineSubject } from './engine/machine.ts'
import { PageEngine, type WorkerLike } from './engine/page.ts'

/** The bundled worker, put here by the build so that the page is one file. */
declare const WORKER_SOURCE: string
/** Whether a server comes with the page. Without one, it only has the compilers that run in it. */
declare const HAS_SERVER: boolean

/** Shows the compilers of these modules, which are given by their default exports. */
export function start(modules: readonly unknown[]): void {
  const worker = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }))
  const engine = new PageEngine(() => new Worker(worker) as WorkerLike)
  const subjects = modules.flatMap(compilersOf).flatMap((compiler) =>
    (!isExternal(compiler) ? [engine.subject(compiler)] : HAS_SERVER ? [machineSubject(compiler)] : []))
  createRoot(document.getElementById('root')!).render(<App subjects={nonEmpty(subjects)} />)
}
