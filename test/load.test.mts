import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { load, type Elsewhere } from '../src/cli/load.ts'
import { buildPage } from '../src/cli/page.ts'

const folder = await realpath(await mkdtemp(join(tmpdir(), 'obyczm-load-')))
after(() => rm(folder, { recursive: true }))

/** A module of a compiler that is a program of its own. The types in it are gone before it runs. */
const external = (id: string) => `
  import { defineExternal, range, type Output } from '@miorin/obyczm'
  export default defineExternal({
    id: '${id}', title: '${id}', summary: '', controls: { level: range('', 0, 3, 1) }, examples: [{ title: '', source: '' }], highlight: () => [],
    program: '../bin/a', takes: { kind: 'stdin', name: 'main', files: { folder: '..', endings: ['.a'] } },
    command: (file, { level }) => [String(level)], read: (source: string, output: Output) => { throw new Error('not used') },
  })`
const files = {
  'one/index.ts': external('one'),
  'two.ts': `import one from './one/index.ts'\nexport default [${"{ ...one, id: 'two', program: 'two', takes: { kind: 'file', name: 'main' } }, { ...one, id: 'three', program: '~/three' }"}]`,
  'nothing.ts': 'export const compiler = 1',
  'wrong.ts': 'export default { id: 1 }',
  'broken.ts': 'export default {\n  a b\n}',
  'bare.ts': `import one from './one/index.ts'\nexport default { ...one, examples: [] }`,
  'throws.ts': "const base = new URL('.', import.meta.url)\nexport default base",
  'page.ts': `import { choice } from '@miorin/obyczm'\nexport default ['</script>', choice]`,
  'node_modules/installed/package.json': '{ "type": "module", "exports": "./main.ts" }',
  'node_modules/installed/main.ts': external('installed'),
}
await Promise.all(Object.entries(files).map(async ([path, text]) => {
  await mkdir(join(folder, path, '..'), { recursive: true })
  await writeFile(join(folder, path), text)
}))

const NOWHERE_ELSE: Elsewhere = { programs: new Map(), folders: new Map() }
const loaded = (names: readonly string[], elsewhere: Partial<Elsewhere> = {}) => load(names, { ...NOWHERE_ELSE, ...elsewhere }, folder)
const places = async (names: readonly string[], elsewhere?: Partial<Elsewhere>) =>
  [...(await loaded(names, elsewhere)).installations].map(([id, { program, files }]) => [id, program, files?.folder ?? null])

test('compilers come from files, folders and packages, and their paths start from the file that exports them', async () => {
  assert.deepEqual(await places(['./one', 'two.ts', 'installed']), [
    ['one', join(folder, 'bin/a'), folder], ['two', 'two', null], ['three', join(homedir(), 'three'), dirname(folder)],
    ['installed', join(folder, 'node_modules/bin/a'), join(folder, 'node_modules')],
  ])
  assert.deepEqual((await loaded(['./one', 'installed'])).paths, [join(folder, 'one/index.ts'), join(folder, 'node_modules/installed/main.ts')])
})

test('a compiler never sees a setting that it does not know', async () => {
  const { compiler } = (await loaded(['one'])).installations.get('one')!
  assert.deepEqual([{ level: 3 }, { level: '--help' }].map((settings) => compiler.command('main', settings)), [['3'], ['1']])
})

test('a program or a folder can be somewhere else', async () => {
  const elsewhere = { programs: new Map([['one', 'bin/b']]), folders: new Map([['one', '~/lib']]) }
  assert.deepEqual(await places(['one'], elsewhere), [['one', join(folder, 'bin/b'), join(homedir(), 'lib')]])
  await assert.rejects(loaded(['two.ts'], { programs: new Map([['one', 'b']]) }), /No compiler with the id "one" is a program of its own/)
  await assert.rejects(loaded(['two.ts'], { folders: new Map([['two', 'b']]) }), /"two" opens no source files/)
})

test('what is wrong with a module is said together with its name', async () => {
  const wrong: readonly (readonly [readonly string[], RegExp])[] = [
    [['nothing.ts'], /^nothing\.ts: No matching export in "nothing.ts" for import "default"/],
    [['wrong.ts'], /^wrong\.ts: Its default export has to be what defineCompiler or defineExternal returns/],
    [['bare.ts'], /^bare\.ts: The compiler "one" needs an example/],
    [['broken.ts'], /^broken\.ts: broken\.ts:2:5: /],
    // Without the second line, nobody could guess the reason.
    [['one', 'throws.ts'], /^throws\.ts: Invalid URL\nthrows\.ts:1:27: "import\.meta" is not available/],
    [['absent'], /^absent: Could not resolve "absent"/],
    [['one', './one/index.ts'], /Two compilers have the id "one"/],
  ]
  for (const [names, message] of wrong) await assert.rejects(loaded(names), ({ message: said }: Error) => message.test(said) || assert.fail(said))
})

test('a page takes the text of a compiler for text, and knows whether a server comes with it', async () => {
  const [alone, served] = await Promise.all([false, true].map((hasServer) => buildPage([join(folder, 'page.ts')], { minify: true, hasServer })))
  assert.equal(alone!.match(/<\/script/g)!.length, 2)
  assert.notEqual(alone, served)
})
