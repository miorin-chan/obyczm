# Letrec

Letrec is a small functional language, and this folder is its whole compiler, from source text to x86-64.
It shows how a compiler of realistic shape is written with Obyczm.
Its values are integers of 63 bits, booleans, arrays, and functions, and operations check their operands at run time.

```
-- Reverses an array in place. `main` receives the input as an array.
let main xs =
  let rec swap i j =
    if i >= j then
      xs
    else
      let x = xs.[i] in
      let _ = xs.[i] <- xs.[j] in
      let _ = xs.[j] <- x in
      swap (i + 1) (j - 1)
  in
  swap 0 (length xs - 1)
```

Functions that call each other are joined by `and`, and `()` stands for no parameters or arguments.
`[1, 2]` and `zeros 5` create arrays. A negative argument needs parentheses, as in `f (-1)`.

`fun x -> x + 1` is a function without a name.
Functions can be arguments, results, and items of arrays, and every expression can be called, as in `(compose f g) x`.
A call passes all arguments at once, so `f x y` is not the same as `(f x) y`.

| Stage | What happens | Code |
| --- | --- | --- |
| Syntax | The text is parsed, every variable gets a name of its own, and functions that are values get closures. | [syntax](syntax.ts), [resolve](resolve.ts), [closures](closures.ts) |
| SSA | Expressions become blocks with explicit checks, and optimizations rewrite them. | [lower](lower.ts), [optimize](optimize) |
| Liveness, Interference | Variables that are needed at the same time get different registers. | [liveness](liveness.ts), [registers](registers.ts) |
| x86-64 | Each operation becomes instructions on tagged words. | [select](select.ts) |

Syntax, SSA, and x86-64 have interpreters, so all versions of a program can be compared on the same input.

## Closures

A function that is only called by its name needs no closure,
because every call can pass along what the function uses from around its definition.
Whoever calls a value does not know what that is, so a closure keeps it.
In SSA form, a closure is a call that still waits for some arguments, which are written as `_`:

```
add = closure lambda(n, _)
t = apply add(5)
```

`apply` calls the function that a closure belongs to.
As soon as the optimizer knows which one that is, the call becomes `call lambda(n, 5)`,
and a closure that nothing else uses goes away.
To leave the compiler free to copy, share, and drop closures, functions cannot be compared with `==`.

## Try it

This command, run from the root of the repository, opens the compiler in Obyczm:

```sh
npm run dev -- examples/letrec
```

[`index.ts`](index.ts) is the file to read first. It lists the stages and passes, and then runs them in order.
