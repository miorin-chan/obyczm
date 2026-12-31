# AGENTS

Guidance for automated assistants working in this repository.
`Prefer` and `consider` mark defaults that allow task-specific judgment; other directives are requirements
within their stated scope.

Obyczm shows every stage of a compilation on a canvas.
[README.md](README.md) introduces it, [docs/guide.md](docs/guide.md) explains how to use it,
and [DESIGN.md](DESIGN.md) records how it works and what is still open.
Changing a decision recorded there needs the user's approval.

## Language

Write identifiers, comments, documentation, and compiler messages in English.
Texts of the interface live in [`src/app/labels.ts`](src/app/labels.ts), in English and Chinese.

## Layers

The table in [DESIGN.md](DESIGN.md#layers) says what each folder is for.

- Keep `src/trace`, `src/kit`, `src/adapters`, `src/app/model`, and the examples free of the DOM, React, and Node.
  They run in a worker, on the page, and in tests alike.
- Only `src/bridge` and `src/cli` use Node, and only `src/app` knows about the page.
- Keep every language out of `src`.
  One that has a repository of its own is described there, and `examples` has small ones that show how to do it.
  They import only `@miorin/obyczm`, like any module from outside.
- Node runs every file except those that end in `.tsx` as it is, by stripping its types.
  Write `.ts` in imports, and use no syntax that has to be compiled, such as `enum` or parameter properties.
- What both this page and Resonance need, and what says nothing about compilers,
  belongs to [`@miorin/spatial-canvas`](https://github.com/miorin-chan/spatial-canvas).

## Passes

- Give a node that a pass creates an id from `context.fresh(...)`, with the nodes it was made from.
  Keep the id of a node that means what it meant before.
- Return the input itself where nothing changes.
- Report a rewrite with `applied`, and one that was possible but not allowed with `missed`.
  Write remarks as sentences about the program, with code in backticks.
- Keep a pass correct on its own, in any order with the others.
  The tests run random programs through random orders and compare the results of all versions.

## External compilers

- Never run the machine code that an external compiler produces.
  The interpreter of that compiler may run a program if it grants no files and no foreign code, and stops after a limit.
- Never build a command line from what the page sends.
  The path of an opened file is the one exception, and it has to be absolute so that it is never an option.
- Test them with short scripts and output written for the test, so that tests need no compiler from elsewhere.
- Changing `src/index.ts`, or what it exports, changes the interface of modules in other repositories.
  Check the modules that you know of against it.

## Verification

- `npm run check` runs the type checker, the tests, and the build.
  Run it before you report a change as complete.
- After changing a pass of Letrec, also try more random programs:
  `SEEDS=1000-11000 node --conditions=@miorin/source --test examples/letrec/test/letrec.test.mts`.
  The condition makes `@miorin/obyczm` mean `src/index.ts` instead of the last build.
- After changing `src/app`, look at the page in a browser, in light and dark, and check that the console stays empty.
- Keep each test about one behavior that types cannot express, at the lowest layer that shows it.

## Commit Messages

Use `prefix: lowercase description` on one line with no trailing period, describing what changed.

| Prefix | When to use |
| --- | --- |
| `feat` | A capability users did not have before. |
| `incr` | Incremental progress: fixes, polish, tuning, or extensions of an existing capability. |
| `sisy` | Mechanical changes or internal restructuring with no behavior change. |
| `vibe` | Exploratory or prototype work that may be revised or replaced. |
| `repo` | Repository housekeeping, dependencies, migrations, or file reorganization. |
| `docs` | Documentation-only changes, including code comments. |
| `test` | Test changes without production code changes. |
