import assert from 'node:assert/strict'
import { test } from 'node:test'
import calc from '../examples/calculator/index.ts'
import type { Compiler, Controls } from '../src/kit/index.ts'
import letrec from '../examples/letrec/index.ts'
import { agreement, compile } from './support/compile.mts'

/** Compiles all examples. Every version of a program has to compute the same. */
const results = <C extends Controls>(compiler: Compiler<C>): readonly string[] =>
  compiler.examples.map(({ source, input = '' }) => {
    const { result } = agreement(compile(compiler, source), input)
    return result.kind === 'value' ? result.text : JSON.stringify(result)
  })

test('all examples compile, and what they compute survives every pass', () => {
  assert.deepEqual(results(calc), ['50'])
  assert.deepEqual(results(letrec), ['14', '3628800', '172968', 'false', '72', '[12, 8, 14, 8, 16]', '[1, 2, 5, 7, 9]', '181'])
})
