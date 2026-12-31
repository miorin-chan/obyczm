import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agreement, compile, textOf, watched } from '../../../test/support/compile.mts'
import { randomFrom, seeds } from '../../../test/support/random.mts'
import { faultsOf } from '../flow.ts'
import letrec from '../index.ts'
import { OPTIMIZATIONS, type OptimizationId } from '../optimize/index.ts'
import type { Ssa } from '../ssa.ts'
import { INT_MAX, INT_MIN } from '../syntax.ts'
import { randomProgram } from './random-program.mts'

const main = (body: string) => `let main a = ${body}`
/** Settings with these optimizations. A compiler ignores a plan with an unknown one, so the type has to notice it. */
const only = (...plan: readonly OptimizationId[]) => ({ plan })
const NONE = only()

/** Letrec, with a look at every program in SSA form that it makes on the way: each has to be well formed. */
const inspected = watched(letrec, (pass, output) => {
  if (pass === 'lower' || Object.hasOwn(OPTIMIZATIONS, pass)) assert.deepEqual(faultsOf(output as Ssa), [], pass)
})

/** What a program does, given that every stage agrees on it. */
const outcome = (body: string, input = '', settings: Readonly<Record<string, unknown>> = {}) => {
  const { result, printed } = agreement(compile(inspected, main(body), settings), input)
  return `${printed}${result.kind === 'exhausted' ? result.resource : result.text}`.replaceAll('\n', ' ')
}

/** The tree that the parser makes of a program, and how the printer writes it. Equal trees have equal ids. */
const parsed = (source: string) => {
  const outputs: object[] = []
  const { trace } = compile(watched(letrec, (_, output) => { outputs.push(output) }), source, NONE)
  const [tree] = outputs
  assert.ok(tree, `${source}\n${JSON.stringify(trace.runs[0]!.result)}`)
  return { tree, text: textOf(trace.artifacts[1]!.view) }
}

test('a program that is wrong is rejected with a message that says why', () => {
  const messages = (source: string) => compile(letrec, source, NONE).diagnostics.map(({ message }) => message)
  const cases: readonly (readonly [accepted: string, rejected: string, message: string])[] = [
    ['let x = 1 in x', 'let x = 1 in y', 'There is no variable "y" here.'],
    ["let x = 1 in let x' = x in x'", 'let x = x in x', 'There is no variable "x" here.'],
    ['let rec f x = x and g x = x in f 1', 'let rec f x = x and f x = x in f 1', '"f" is defined twice.'],
    ['let rec f _ _ = 1 in f 1 1', 'let rec f x x = 1 in f 1 1', '"x" is defined twice.'],
    ['fun _ _ -> 1', 'fun x x -> 1', '"x" is defined twice.'],
    ['fun () -> 1', 'fun -> 1', 'Expected a parameter name, but found "->".'],
    ['fun x -> x', 'fun x = x', 'Expected "->", but found "=".'],
    ['a (fun x -> x)', 'a fun x -> x', 'Expected the end of the program, but found "fun".'],
    ['let rec f x = g x and g x = x in f 1', 'let rec f x = g x in let rec g x = x in f 1', 'There is no function "g" here.'],
    ['let rec main x = x in main 1', 'main a', 'There is no function "main" here.'],
    ['let rec f x = x in f 1', 'let f x = x in f 1', '"f" has parameters. Functions are defined with "let rec".'],
    ['a.[0] <- 1', 'a <- 1', 'Only an element such as "xs.[i]" can stand before "<-".'],
    ['print (length a)', 'print length a', 'Expected an argument, but found "length".'],
    ['-1', '-true', 'Expected a number, but found "true".'],
    [String(INT_MIN), String(INT_MIN - 1n), `${INT_MIN - 1n} does not fit in 63 bits.`],
    ['(1) -- one', '(1 -- )', 'Expected ")", but the program ends here.'],
  ]
  for (const [accepted, rejected, message] of cases) {
    assert.deepEqual(messages(main(accepted)), [], accepted)
    assert.deepEqual(messages(main(rejected)), [message], rejected)
  }
  for (const source of ['', '1', 'let x = 1 in x', 'let rec main a = a', 'let main () = 1', 'let main a b = a']) {
    assert.deepEqual(messages(source), ['A program starts with "let main xs =", where xs is the array of inputs.'], source)
  }
})

test('an expression is written with only the parentheses that it needs', () => {
  const cases: readonly (readonly [explicit: string, written: string])[] = [
    ['(a && b) || ((c && d) || e)', 'a && b || c && d || e'],
    ['((((a || b) || c) && d) && e)', '(((a || b) || c) && d) && e'],
    ['((a - b) - (c - d)) + ((e + f) * g)', 'a - b - (c - d) + (e + f) * g'],
    ['((((a + b) < c) == d) && (e == (f < g)))', 'a + b < c == d && e == (f < g)'],
    ['(-1) - (-2)', '-1 - -2'],
    ['(f (a) (b.[(0)]) (-1) ([c, (d + e)]) (f (g ())))', 'f a b.[0] (-1) [c, d + e] (f (g ()))'],
    ['((f a) * (not (b.[0]))) - (length (f b))', 'f a * not b.[0] - length (f b)'],
    ['((((f a).[(b + 1)]).[(-1)]) + ((-1).[0]))', '(f a).[b + 1].[-1] + (-1).[0]'],
    ['(((f a) (b)) + ((a.[0]) b))', '(f a) b + a.[0] b'],
    ['(fun x y -> ((x + y) + (g ())))', 'fun x y -> x + y + g ()'],
    ['(((fun () -> (fun x -> (x))) ()) (fun x -> (a.[0] <- x)))', '((fun () -> fun x -> x) ()) (fun x -> a.[0] <- x)'],
    ['(a.[0] <- (b.[1] <- (c + d)))', 'a.[0] <- b.[1] <- c + d'],
    ['((a.[0] <- 1) + (b.[0] <- 2))', '(a.[0] <- 1) + (b.[0] <- 2)'],
    ['(if (a || b) then (c <= d) else (if e then f else g))', 'if a || b then c <= d else if e then f else g'],
    ['((if a then b else c) || (if d then e else f))', '(if a then b else c) || (if d then e else f)'],
  ]
  for (const [explicit, written] of cases) {
    const [long, short] = [parsed(main(explicit)), parsed(main(written))]
    assert.deepEqual(short.tree, long.tree, written)
    assert.equal(long.text, `let main a =\n  ${written}`)
  }
})

test('the examples are printed the way they are written, without their comments', () => {
  for (const { source } of letrec.examples) assert.equal(`${parsed(source).text}\n`, source.replaceAll(/^--.*\n/gm, ''))
})

test('every stage gives programs the same meaning', () => {
  const cases: readonly (readonly [body: string, input: string, expected: string])[] = [
    // Operands are evaluated from left to right, and all of them before the first check.
    ['print 1 + print true', '', '1 true Expected an integer.'],
    // The logical operators need both sides.
    ['false && print true', '', 'true false'],
    ['true || 1', '', 'Expected a boolean.'],
    [`${INT_MAX} + 1`, '', String(INT_MIN)],
    ['let b = [1] in let c = b in [b == c, b == [1]]', '', '[true, false]'],
    ['let b = [1, 2] in let c = b.[0] <- 7 in [b.[0], b.[1], c]', '', '[7, 2, 7]'],
    ['let b = zeros 2 in let _ = b.[1] <- b in b', '', '[0, <loop>]'],
    ['a.[length a]', '1 2', 'The index is out of bounds.'],
    ['a.[0 - 1]', '1 2', 'The index is out of bounds.'],
    ['zeros (0 - 1)', '', 'An array cannot have a negative length.'],
    ['zeros true', '', 'Expected an integer.'],
    ['length 1', '', 'Expected an array.'],
    ['not 1', '', 'Expected a boolean.'],
    ['[isInt 1, isBool 1, isArray a]', '', '[true, false, true]'],
    ['if 1 then 2 else 3', '', 'Expected a boolean.'],
    ['let rec f n = f (n + 1) in f 0', '', 'steps'],
    // Functions are values like all others, and an inner definition hides an outer one, whatever they define.
    ['[fun x -> x, isFunction (print (fun () -> 1)), isFunction 1, isInt (fun () -> 1)]', '', '<function> [<function>, true, false, false]'],
    ['let f = 1 in let rec f x = x in let g = f in g 5', '', '5'],
    ['let rec f x = x in let f = 1 in f 5', '', 'Expected a function.'],
    ['(print 1) (print 2)', '', '1 2 Expected a function.'],
    ['let rec f x = x in f (print 1) 2', '', '1 The number of arguments is wrong.'],
    ['let f = fun () -> 1 in f f', '', 'The number of arguments is wrong.'],
    ['let f = fun x -> x in f == f', '', 'Functions cannot be compared.'],
    ['1 != (fun x -> x)', '', 'Functions cannot be compared.'],
    // Every closure keeps the values from when it was made.
    [`let fs = zeros 3 in
      let rec fill i = if i == 3 then fs else let _ = fs.[i] <- (fun x -> x + i) in fill (i + 1) in
      let _ = fill 0 in fs.[0] 10 * fs.[2] 10`, '', '120'],
    // Functions of one group can be values for each other, and for themselves.
    [`let rec even n = if n == 0 then true else (choose 1) (n - 1)
      and odd n = if n == 0 then false else (choose 0) (n - 1)
      and choose i = [even, odd].[i] in [even 5, (choose 1) 5]`, '', '[false, true]'],
    ['let rec f g n = if n == 0 then a.[0] else g g (n - 1) in f f 3', '7', '7'],
    // More arguments than registers, before and after what the closure keeps goes in front of them.
    ['let k = a.[0] in let fs = [fun b c d e f g h -> k + b * h - g] in fs.[0] 2 3 4 5 6 7 8', '1', '10'],
    ['let k = a.[0] in let fs = [fun b c d e f g -> k + b * g - f] in fs.[0] 2 3 4 5 6 7', '1', '9'],
    ['let rec twice f x = f (f x) in 1 + twice [fun x -> x * a.[0]].[0] 5', '3', '46'],
  ]
  for (const [body, input, expected] of cases) {
    assert.equal(outcome(body, input, NONE), expected, body)
    assert.equal(outcome(body, input), expected, `optimized: ${body}`)
  }
})

test('algebraic laws hold for every constant on either side', () => {
  const constants = ['0', '1', '2', 'true', 'false', 'x']
  for (const operator of ['+', '-', '*', '&&', '||', '==', '!=', '<', '<=', '>', '>=']) {
    for (const constant of constants) {
      for (const [left, right] of [['x', constant], [constant, 'x']]) {
        const body = `let x = a.[0] in ${left} ${operator} ${right}`
        const compiled = compile(inspected, main(body), { ...only('copies', 'fold'), rounds: 1 })
        for (const input of ['0', '3', 'true', 'false']) agreement(compiled, input)
      }
    }
  }
})

test('chains of steps fold into one, also across the ends of the integers', () => {
  const steps = [1n, 5n, INT_MAX, INT_MAX - 1n].flatMap((by) => [`+ ${by}`, `- ${by}`])
  for (const first of steps) for (const second of steps) {
    const body = `let x = a.[0] in let y = x ${first} in y ${second}`
    const compiled = compile(inspected, main(body), { ...only('fold'), rounds: 1 })
    for (const input of ['0', String(INT_MIN), String(INT_MAX)]) agreement(compiled, input)
  }
})

test('a check goes away only if every value that can arrive passes it', () => {
  const checks = (body: string) =>
    compile(letrec, main(body), only('copies', 'checks')).text('ssa').match(/check .* is int/g)?.length ?? 0
  assert.equal(checks('let x = a.[0] + 1 in x + 1'), 1)
  // Arrays hold anything, also when they were made from integers.
  assert.equal(checks('let b = [1] in let _ = b.[0] <- true in b.[0] + 1'), 1)
  assert.equal(checks('let rec f i x = if i == 0 then x else f (i - 1) (x + 1) in f 3 0'), 0)
  assert.equal(checks('let rec f i x = if i == 0 then x + 0 else f (i - 1) true in f 3 0'), 1)
  assert.equal(checks('let x = a.[0] in if isInt x then x + 1 else 0'), 1)
  // Calls through closures count as well, both for what goes in and for what comes out.
  assert.equal(checks('let rec f x = x + 1 in let fs = [f] in let _ = f 1 in fs.[0] 2'), 0)
  assert.equal(checks('let rec f x = x + 1 in let fs = [f] in let _ = f 1 in fs.[0] true'), 1)
  assert.equal(checks('let fs = [fun () -> 1, fun () -> 2] in (if isInt a.[0] then fs.[0] () else 3) + 1'), 0)
  assert.equal(checks('let fs = [fun () -> 1, fun () -> true] in (if isInt a.[0] then fs.[0] () else 3) + 1'), 1)
})

test('only functions that are values get a closure, and it keeps what they need', () => {
  const lift = (body: string) => {
    const compiled = compile(letrec, main(body), NONE)
    return [compiled.remarks('closures').map(({ rule }) => rule).join(' '), ...compiled.text('ssa').match(/closure .*/g) ?? []]
  }
  assert.deepEqual(lift('let rec f x = if x == 0 then a else f (x - 1) in f 3'), ['block'])
  assert.deepEqual(lift('let rec f x = if x == 0 then a else [f (x - 1)] in f 3'), ['lift'])
  assert.deepEqual(lift('let rec f x = x in [f]'), ['closure', 'closure f(_)'])
  assert.deepEqual(
    lift('let n = 1 in let rec h x = g x and g x = f x and f x = x + n in [fun y z -> h y + z]'),
    ['lift lift lift closure', 'closure lambda(n, _, _)'],
  )
  // A call that cannot succeed needs the function as a value, and says so already.
  assert.deepEqual(lift('let rec f () = 1 in f 1'), ['arity closure', 'closure f()'])
})

test('a call through a known closure goes straight to the function, and nothing is left of the closure', () => {
  const optimized = (body: string) => compile(letrec, main(body), only('copies', 'fold', 'dead')).text('ssa')
  const known = optimized('let n = a.[0] in let f = fun x -> x + n in f 1 + f 2')
  assert.match(known, /call lambda\(n, 1\)/)
  assert.doesNotMatch(known, /closure|apply|function|takes/)
  assert.match(optimized('a.[0] 1'), /return apply t\(1\)/)
})

test('values that do not fit in the registers move to the stack', () => {
  const body = `let b = a.[0] in let c = a.[1] in let d = a.[2] in let e = b + c in let f = c + d in
    (b + e) * (c + f) - (d + e) * f`
  const spilled = (registers: number) => compile(letrec, main(body), { registers }).trace.runs
    .find((run) => run.pass.id === 'color')!.remarks.filter((remark) => remark.rule === 'spill').length
  assert.equal(spilled(12), 0)
  assert.ok(spilled(2) > 0)
  for (const registers of [2, 3, 5, 12]) assert.equal(outcome(body, '2 3 5', { registers }), outcome(body, '2 3 5', NONE))
})

test('random programs stay the same when they are printed and read again', () => {
  for (const seed of seeds(150)) {
    const source = randomProgram(randomFrom(seed))
    const { tree, text } = parsed(source)
    // Equal text would say less: without its parentheses, `(a + b) * c` is printed the same way again.
    assert.deepEqual(parsed(text).tree, tree, `seed ${seed}\n${source}\n${text}`)
  }
})

test('random programs keep their meaning and their form through every pass', () => {
  const passes = Object.keys(OPTIMIZATIONS)
  for (const seed of seeds(150)) {
    const random = randomFrom(seed)
    const source = randomProgram(random)
    const settings = {
      plan: Array.from({ length: 1 + random.below(8) }, () => random.pick(passes)), rounds: 1, registers: 2 + random.below(11),
    }
    try {
      agreement(compile(inspected, source, settings), '1 2 3', 40_000)
    } catch (error) {
      throw new Error(`seed ${seed}, ${JSON.stringify(settings)}\n${source}`, { cause: error })
    }
  }
})
