import { compilersOf, isExternal } from '../../adapters/index.ts'
import { createResponder, type Request } from './responder.ts'

/** Compiles with the compilers of these modules for the page that started this worker. */
export function start(modules: readonly unknown[]): void {
  const respond = createResponder(modules.flatMap(compilersOf).flatMap((compiler) => (isExternal(compiler) ? [] : [compiler])))
  self.onmessage = ({ data }: MessageEvent<Request>) => { self.postMessage(respond(data)) }
}
