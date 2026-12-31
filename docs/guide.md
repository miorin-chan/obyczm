# Guide

This guide explains how to start the page, how to read it, and how to describe a compiler to it.
[DESIGN.md](../DESIGN.md) explains the ideas behind all three.

## Start the page

Obyczm shows the compilers that it is given:

```sh
npm run dev -- examples/letrec examples/calculator
```

Each argument is a module: a file, a folder with an `index.ts`, or an installed package.
The page is at <http://127.0.0.1:4783>, and a reload takes in what has changed in a module.

| Option | Effect |
| --- | --- |
| `--port 4000` | Serves the page on another port. |
| `--program example=PATH` | Runs another build of the compiler with the id `example`. |
| `--folder example=PATH` | Takes its source files from another folder. |
| `--out page.html` | Writes the page into one file that needs no server, with the compilers that run in the page. |

## Read the page

Each card is a stage of the compiler, and the cards stand in the order of the pipeline.
A stage that an optimizer rewrites has several versions, which take turns on the same card.
The timeline at the bottom has a bar for every pass that ran.
Its height is the size of the program afterwards, compared with the other versions of the same stage.

| To | Do this |
| --- | --- |
| see what belongs together | Point at code in any card. |
| line it up across all cards | Click or tap it, or press ⌘ or Ctrl with Enter in the editor. Click again or press Esc to let go. |
| select code | Drag over it. With a finger, press and hold. |
| follow the passes one by one | Press ← and →, or click a bar in the timeline. |
| switch a pass off or on | Click its name at the top. |
| move a pass | Drag its name, or press Alt with ← or →. |
| see code without its changes | Switch off "Changes" at the top right. |
| choose colors or a language | Open the settings next to it. Both follow the system until then. |
| move around | Scroll, or drag the background. With ⌘ or Ctrl, scrolling zooms. On a touch screen, drag anywhere on the canvas with one finger, and pinch with two. |

Amber marks what belongs to the code under the pointer.
Indigo marks the work of the compiler: the code that the last pass wrote, and its remarks
on why it did something or why it could not.

If the programs of a stage can run, every version runs on the same input, and its card shows the result.
A version that gives another result than the first one says so.

Some compilers let the page open source files, which "Files" at the top left lists.
Hidden folders, build results, and links are left out.
A file that is open can import its neighbors.
What is typed stays in the page, and the file itself does not change.
Choosing the open file again shows what the file says, and choosing it once more brings back what was typed.

## Describe a compiler

A module describes a compiler with its default export, or several with a list of them.
There are two kinds, and both need little more than a title, a few examples, and the colors of the language.
A module runs in the page as well as on the server, so it cannot use Node or look at the environment.

### A program of its own

`defineExternal` describes a compiler that is a program: how to call it, and how to read what it writes.
The module belongs next to the compiler, so that both change together.
This one is for a compiler that prints its program under a heading after every pass:

```ts
import { defineExternal, highlight, Listing, readLines, readNodes, Variables, type Lexicon } from '@miorin/obyczm'

const LEXICON: Lexicon = {
  rules: [[/#.*/, 'comment'], [/[a-z]\w*(\.\d+)?/, 'name'], [/\d+/, 'constant']],
  words: { let: 'keyword', return: 'keyword' },
}

export default defineExternal({
  id: 'example',
  title: 'Example',
  summary: 'A compiler that prints every step.',
  program: '../target/release/example',
  takes: { kind: 'stdin', name: 'main.ex' },
  controls: {},
  examples: [{ title: 'One', source: 'return 1' }],
  highlight: (text) => highlight(text, LEXICON),
  command: () => ['--print-after-all'],
  read: (source, { stdout }) => {
    const variables = new Variables({ pattern: /[a-z]\w*\.\d+/, base: (name) => name.replace(/\.\d+$/, '') })
    const listing = new Listing('example', highlight(source, LEXICON))
    let last = listing.source
    for (const [, title = '', text = ''] of stdout.matchAll(/^== (.*) ==\n((?:(?!==).*\n)*)/gm)) {
      const lines = readLines(text.trimEnd(), LEXICON, variables.next(text))
      const next = listing.add({ id: 'ir', title: 'IR' }, readNodes(lines), lines.length)
      listing.run({ id: title, title, role: 'optimize', summary: '' }, [last], { kind: 'done', output: next })
      last = next
    }
    return { trace: listing.trace }
  },
})
```

`program` starts from the folder of the module; a name without a slash is a command such as `clang`.
It can also be a script next to the module that calls the compiler in turn.
`takes` says whether the source text arrives on standard input or as a file.
With `files: { folder, endings }` in it, the page can open the source files of that folder, and the compiler runs there.
`controls` become the settings in the page, and `command` turns their values into arguments.

If the compiler fails, the page quotes what it wrote to standard error.
A module can do better by ending the trace with a step that has `failed`, whose diagnostics mark their place in the source.
A step can also be `unchanged`, for a pass that had nothing to do.

A printout only shows what belongs together if the compiler gives every variable a unique name.
A compiler that records where each node came from can show much more, without any guessing:
the nodes of a view then carry ids, and `parents` says which of them a node was made from.
[`model.ts`](../src/trace/model.ts) describes all parts of such a trace.

### A compiler in the page

`defineCompiler` describes a compiler that is written in TypeScript with the kit of Obyczm.
[Calculator](../examples/calculator/index.ts) is the place to start:
a complete compiler with two languages and three passes.
A pass is an ordinary function on syntax trees.
All it does beyond that is to name the nodes that it creates, and to say why if there is something to say:

```ts
const id = context.fresh(item.id, left.id, right.id)
context.applied('product', `${left.value} times ${right.value} is ${left.value * right.value}.`, item.id, id)
return { id, kind: 'number', value: left.value * right.value }
```

`fresh` takes the nodes that the new one was made from.
Everything that the page shows about origins follows from this one call.

### Types and tests

A module that imports nothing else runs without being installed,
because Obyczm provides its own kit to every module that it loads.
The package is only needed for an editor, a type checker, and tests.
It is not on npm yet, so a checkout next to the other repository stands in for it:

```json
{
  "type": "module",
  "scripts": { "start": "obyczm .", "check": "tsc && node --test" },
  "devDependencies": { "@miorin/obyczm": "link:../../obyczm", "@types/node": "^26.4.0", "typescript": "^7.0.2" }
}
```

The type checker needs a `tsconfig.json`, such as this one:

```json
{
  "compilerOptions": {
    "target": "ES2024",
    "module": "NodeNext",
    "lib": ["ESNext"],
    "types": ["node"],
    "strict": true,
    "noEmit": true,
    "allowImportingTsExtensions": true,
    "verbatimModuleSyntax": true,
    "erasableSyntaxOnly": true,
    "skipLibCheck": true
  },
  "include": ["index.ts", "src", "test"]
}
```

`read` is a function from text to data, so short output written for a test is enough to check it.
