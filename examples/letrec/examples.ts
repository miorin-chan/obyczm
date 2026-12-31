import type { Example } from '@miorin/obyczm'

export const EXAMPLES: readonly [Example, ...Example[]] = [
  {
    title: 'Sum of an array',
    input: '3 1 4 1 5',
    source: `-- A loop written as a tail call becomes a block that jumps to itself.
let main xs =
  let n = length xs in
  let rec sum i total =
    if i == n then total else sum (i + 1) (total + xs.[i])
  in
  sum 0 0
`,
  },
  {
    title: 'Factorial',
    input: '10',
    source: `-- The multiplication waits for the result, so this call cannot be a jump.
let main args =
  let n = args.[0] in
  let rec fact k =
    if k <= 1 then 1 else k * fact (k - 1)
  in
  fact n
`,
  },
  {
    title: 'Repeated work',
    input: '7 12',
    source: `-- Constants, copies, and repeated checks: something for most optimizations.
let main args =
  let x = args.[0] in
  let y = args.[1] in
  let same = x in
  let seconds = 60 * 60 * 24 in
  let a = x * y + seconds in
  let b = same * y + seconds in
  if isInt a then a + b + 0 else false
`,
  },
  {
    title: 'Even and odd',
    input: '9',
    source: `-- Two functions that only call each other in tail position need no stack.
let main args =
  let rec even n =
    if n == 0 then true else odd (n - 1)
  and odd n =
    if n == 0 then false else even (n - 1)
  in
  even args.[0]
`,
  },
  {
    title: 'Captured variables',
    input: '4 3',
    source: `-- "scale" needs a function of its own, and has to take "factor" along.
let main args =
  let factor = args.[1] in
  let rec scale x =
    x * factor
  in
  let rec loop i total =
    if i == 0 then
      total
    else
      loop (i - 1) (total + scale i + scale (i + 1))
  in
  loop args.[0] 0
`,
  },
  {
    title: 'Map and compose',
    input: '3 1 4 1 5',
    source: `-- "map" does not know which function it calls, so a closure has to bring "n" along.
-- Inlining finds that out: after five rounds, no closure is left.
let main args =
  let n = args.[0] in
  let rec double x =
    2 * x
  and compose f g =
    fun x -> f (g x)
  and map f xs =
    let ys = zeros (length xs) in
    let rec fill i =
      if i == length xs then
        ys
      else
        let _ = ys.[i] <- f xs.[i] in
        fill (i + 1)
    in
    fill 0
  in
  map (compose double (fun x -> x + n)) args
`,
  },
  {
    title: 'Bubble sort',
    input: '5 2 9 1 7',
    source: `let main xs =
  let n = length xs in
  let rec pass i swapped =
    if i + 1 >= n then
      swapped
    else
      let a = xs.[i] in
      let b = xs.[i + 1] in
      if a > b then
        let _ = xs.[i] <- b in
        let _ = xs.[i + 1] <- a in
        pass (i + 1) true
      else
        pass (i + 1) swapped
  in
  let rec sort () =
    if pass 0 false then sort () else xs
  in
  sort ()
`,
  },
  {
    title: 'Register pressure',
    input: '1 2 3',
    source: `-- Try two or three registers: the values that are used least move to the stack.
let main args =
  let a = args.[0] in
  let b = args.[1] in
  let c = args.[2] in
  let d = a + b in
  let e = b + c in
  let f = c + a in
  let g = print (d * e) in
  (a + d) * (b + e) * (c + f) - g
`,
  },
]
