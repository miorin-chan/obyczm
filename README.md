# Obyczm

Obyczm is an observatory for compilers.
It shows every stage of a compilation on one canvas, from the source to the final code,
and connects each piece of code with what it came from and what became of it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/page-dark.png">
  <img alt="The body of an anonymous function is marked in the source, in its closure, and in the SSA form, where it is now part of a loop and the function itself is struck out" src="docs/assets/page-light.png">
</picture>

A printout after every pass shows what changed, but neither why nor where a line came from.
A compiler knows both while it runs, so Obyczm lets it tell:
pointing at code marks everything related to it in all stages,
and notes say why a pass changed something, or why it could not.
Passes can be stepped through, switched off, and reordered.
Where a stage can run, all its versions run on the same input, so a pass that changes the result stands out.

All this reaches down to the machine code.
Here `n` of the same program is needed after a call, so it gets a register that calls preserve:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/registers-dark.png">
  <img alt="The variable n is marked in the code and the live sets, in the interference graph, where a note says why it gets the register r12, and where the x86-64 code uses r12 for it" src="docs/assets/registers-light.png">
</picture>

## Try it

The pictures show [Letrec](examples/letrec), a small functional language that comes with Obyczm as an example.
Its compiler runs right in the page, so pnpm and Node.js 22.18+ or 24.11+ are enough:

```sh
git clone https://github.com/miorin-chan/obyczm
cd obyczm
pnpm install
npm run dev -- examples/letrec
```

The page is then at <http://127.0.0.1:4783>.
For the program in the pictures, choose "Map and compose" under "Examples", and set "Rounds" to 5.

## Bring a compiler

Obyczm itself knows no language.
A small module next to each compiler describes it, and `npm run dev` takes any number of such modules.
Obyczm is still a prototype, so their form may change.

- A compiler can be written in TypeScript with the kit of Obyczm, and then runs in the page.
  [Calculator](examples/calculator/index.ts) is a complete one in one short file, and a good place to start.
  [Letrec](examples/letrec) shows a realistic shape, from closures through SSA and register allocation to x86-64.
- A compiler can also be [a program of its own](docs/guide.md#a-program-of-its-own), in any language.
  Its module says how to call it, and how to read what it writes about its passes.

The [guide](docs/guide.md) explains how to read the page and how to write such a module.
The [design](DESIGN.md) explains how code is followed through the passes, and which questions are open.
