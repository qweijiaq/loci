import esbuild from 'esbuild'

import { options } from './scripts/esbuild-options.mjs'

await esbuild.build(options)
process.stdout.write('build:main done\n')
