# Design

This document explains how Obyczm shows the work of a compiler, and why it does so in this way.
It describes a prototype: the sections up to [Limits](#limits) say what is built,
and [Open questions](#open-questions) lists what has not been decided.

## The question

Whoever writes a compiler asks the same questions again and again.
What did this pass do to my program, and why did it not do the same over there?
Where does this instruction come from?
Does the program still mean what it meant?

The usual answer is a flag that prints the program after every pass, and a person who compares the printouts.
Yet the compiler knew the answers while it ran.
A pass knows which node it replaces, and it knows the reason when it gives up; a printout forgets both.
Obyczm keeps them, and shows them where the code is.

Two kinds of compilers set the requirements.
One is a program of its own that elaborates a typed language, lowers it to stack-passing style, and optimizes there.
The other is written for the page, like [Letrec](examples/letrec): it lowers a small functional language to SSA,
runs analyses that decide about optimizations and registers, and ends in x86-64.
One needs types, continuations, and joins; the other needs graphs, machine registers, and facts about variables.

## What comes from Resonance

[Resonance](https://github.com/miorin-chan/resonance) is a canvas for reading and annotating material,
and its look and feel carry over: a camera with smooth gestures, a grid of dots, connections drawn on a canvas,
floating islands of controls, a stepper for versions, and related things that light up together.

Its data model does not carry over.
Resonance stores what people bring, write, and undo, so every card is precious and has a history of its own.
A compiler's cards are derived: each keystroke replaces all of them, and nobody edits them.
What they need instead is an identity that survives being computed again.

The part below the cards therefore became a package,
[`spatial-canvas`](https://github.com/miorin-chan/spatial-canvas/blob/main/DESIGN.md),
that knows nothing about either domain, and both applications can build on it.
The cards, the timeline, and everything about compilers are new here, in the same visual language.

## Layers

Each layer uses only those above it.

| Folder | Question it answers |
| --- | --- |
| [`src/trace`](src/trace/model.ts) | What happened during one compilation? Plain data, and functions that look things up in it. |
| [`src/kit`](src/kit/compiler.ts) | How do I write a compiler that leaves such a trace? |
| [`src/adapters`](src/adapters/external.ts) | How do I get a trace out of a compiler that is a program of its own? |
| [`src/bridge`](src/bridge/bridge.ts) | How does the page run such a compiler safely? |
| [`src/app`](src/app/Workspace.tsx) | What does a person see? `model` computes it, `engine` runs compilers, and `ui` draws. |
| [`src/cli`](src/cli/load.ts) | Which compilers are there? Loads their modules, and builds or serves the page for them. |

The first three are what the package `@miorin/obyczm` offers to the module of a compiler.

## The trace

An *artifact* is the program in one language at one moment.
A *pass run* leads from one or more artifacts to the next, and also records failure, remarks, and time.
A trace is the list of both, and it is plain JSON.

Nobody declares the pipeline.
A compiler is ordinary code that calls its passes through a recorder, so a loop that stops early,
an option that skips a pass, and a program that is rejected halfway appear just as they happened.
*Stages* are derived from this: as long as passes stay within one language, they add versions to one stage,
and the first artifact in another language opens the next.
That is the difference between optimizing and lowering, and it decides what shares a card.

### Identity carries the history

Every node of a program has an id.
A pass that leaves a node alone passes its id on, and a pass that makes a node says from which others:

```ts
const id = context.fresh(call.id, body.id)
```

This is all that a pass owes, and it answers most of the questions above.
An id that is new marks what the pass wrote, and following the parents
in both directions connects an instruction to the expression it came from.
Up and down are followed separately, so two copies of a block belong to their original but not to each other.

A name works the same way.
Every occurrence of a variable shares one *symbol* in all artifacts that still have the variable,
which is why pointing at a parameter in the source also finds its register.

### Reasons

A pass reports what it did and what it could not do.
The second kind is often worth more: "`t.2` may be anything here, so the check stays" tells the author
of an analysis where it loses precision, and tells its user what to change.
Remarks name the nodes they are about, so the page can put them next to the code.

Analyses attach *facts* to nodes and symbols, such as a type, the kind of a value, or a register.
They follow the thing they describe through the whole pipeline.

### Checking by running

A language can come with an interpreter. Then every version of the program runs on the same input,
within a budget of steps and memory, and the first stage that can run says what is right.
This does not prove a pass correct, but it shows at once which pass broke this program.
The steps and the allocated cells show in the same place whether an optimization was worth it.
The tests use this too: random programs go through random orders of passes, and all versions have to agree.

## The page

The page has to show a lot without becoming restless, so it follows a few rules.

- **Position means order.** Cards stand in one row, in the order of the pipeline.
  Versions of a stage replace each other in place, so that a change is seen as a change.
- **Lines keep their identity.** When a version changes, lines that stay move to their new place,
  lines that go are struck out, and lines that come are marked.
- **Two colors carry meaning.** Amber belongs to the reader: it marks what is related to the code under the pointer.
  Indigo belongs to the compiler: it marks what the last pass wrote and said.
  Registers have colors of their own, and always their names as well.
- **Pointing is free, and clicking commits.** Pointing lights up relations and moves nothing.
  Clicking slides the cards until related lines stand level, which makes a pipeline readable from left to right.
- **An error clears nothing.** Stages that the program no longer reaches keep their last good version, dimmed.
- **A pin belongs to one compilation.** Ids are counted anew each time,
  so the same id may name something else after an edit.
  Typing therefore releases a pin, while a change of the passes keeps a pin on the source text.

Compilers of the page run in a worker, one request at a time.
Typing never waits for them, and one that does not answer is stopped and replaced.

## Compilers come from outside

Obyczm contains no compiler, because a description of one has to change together with it, and only its authors can do that.
A compiler is described by a module in its own repository, and the command `obyczm` takes such modules as arguments.
The compilers in [`examples`](examples) are loaded in the same way, and import nothing but `@miorin/obyczm`.

A module is needed in three places: the server has to know which program to run, the page how to read what it writes,
and a compiler written with the kit runs in a worker of the page.
The command therefore bundles the modules into the page and its worker, and reads them itself as well.
For this, it puts its own kit in place of the one that a module imports.
A module then runs without being installed, and the versions of the trace that it writes and the page reads always match.

What a module says about places starts from its own folder, such as `../target/release/mine`.
The command line can name other places, because builds and programs to look at are not always where the module expects them.

### Two ways to watch a program

A compiler that is a program of its own is watched through what it writes about its steps.
How much a trace can say then depends on how much the compiler tells.

**It can record its history.**
Such a compiler can write a line of JSON for the source and one for every pass:
the program as the compiler prints it, the place of each node in that text, its type,
and the node of the version before that it was made from.
Remarks about single nodes say why a pass changed something or why it could not.
The format belongs to the compiler, and only the module next to it has to know it.

Such a trace says what a node was made from, but not which nodes a pass left alone.
The module can find that out by comparing each node with the one that it was made from.
If both say the same, the node keeps its id.
What happened to its children does not count, because they are nodes of their own,
and neither do line breaks or a number that the compiler prints behind a name.
The name itself does count, because a call can now go to a copy of the procedure that has another one.
If a pass copied a node, the first copy counts as the original.

**It can merely print.**
Such a compiler says nothing about origins, but good ones print a unique name for every variable.
Lines that say the same are then taken to be the same node, and equal names to be the same variable.
[`listing.ts`](src/adapters/listing.ts) does this for any language.
The trace calls this provenance `by-name` instead of `recorded`, and the page shows it,
because such a link is a guess and can be wrong.

### What such a program may do

Whoever starts `obyczm` with a module trusts it, like any program.
The page is another matter: it must not become a way for others to run commands,
so it only names a compiler and sends a text, settings, and perhaps the path of a file.
The command line itself comes from the module, and settings that it does not know are dropped before it sees them.
The path becomes an absolute one, so that no compiler can take it for an option.
The server listens on this machine only and does no work for other sites.
It stops a compiler after 10 seconds or 16 MB of output, or as soon as the page no longer wants the answer.
Everything that the compiler started ends with it, unless it left the process group of the compiler.

Nothing should start the machine code that a compiler produces.
The compiler can interpret the versions of a program instead, for a limited number of steps
and without files, raw memory, or foreign code.

Programs often import their neighbors, so the page can open the source files below one folder, and no other files.
It sends the text back together with the path of the file.
The compiler then finds the neighbors, although it reads the text from its input and the file does not change.
What was typed over a file is still there after a look at another one, but only the open one survives a reload.

## Limits

- A compiler that merely prints cannot show reasons and origins, and its programs do not run here.
- Nothing limits the memory of a compiler.
  A short program can make some compilers fill gigabytes,
  so a program from someone else can slow this machine down before the 10 seconds are over.
- The page draws whole programs, also what is off screen.
  Two hundred lines are comfortable; with six hundred, every key takes about a fifth of a second.
- Pointing assumes that all characters are equally wide.
  On a line with Chinese, Japanese, or Korean text it can miss what stands behind that text.
- The interface speaks English and Chinese, but what compilers and the local server say is English only.
- Cards cannot be moved by hand.
- Lining up can slide a card under the controls at the top; scrolling brings it back.

## Open questions

**More kinds of views.** An artifact is text or a graph so far.
Elaboration asks for derivations, SSA asks for its control flow and dominators,
and closures ask for a picture of memory.

**Comparing two compilations.** Side by side, two orders of passes, or the compiler
before and after a change to itself, would show what an optimization is worth.
It needs ids that mean the same in both, and counters do not provide them.

**Stepping through a run.** The interpreters already execute nodes with known origins,
so one step in the source could be shown together with the steps that it became.

**Keeping what was found.** A missed optimization is a finding that someone wants
to annotate and discuss, which is exactly what Resonance is for.
A card could become material there, together with the program and the settings that produce it.

**A promise to other repositories.** The modules of compilers depend on the kit, the adapters, and the form of a trace,
and all of these still change.
What stays the same from one version to the next has to be decided before the package is published,
and so has its license.
