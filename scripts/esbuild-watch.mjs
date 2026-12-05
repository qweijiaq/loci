import esbuild from 'esbuild'

import { options } from './esbuild-options.mjs'

const context = await esbuild.context(options)
await context.watch()
process.stdout.write('[esbuild] watching main + preload\n')
