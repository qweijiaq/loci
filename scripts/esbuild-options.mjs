import path from 'node:path'
import { builtinModules } from 'node:module'

const external = [
  'electron',
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
  // 可选/体积大的依赖，运行时按需解析
  'jsdom',
  '@mozilla/readability',
  'unpdf',
  'mammoth',
  'exceljs',
  'jszip',
  'cheerio',
  'mailparser',
  'word-extractor',
  'tesseract.js',
  'ffmpeg-static',
  'qiniu',
]

export const options = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external,
  sourcemap: process.env.KG_SOURCEMAP === '1',
  logLevel: 'info',
  define: { 'process.env.NODE_ENV': '"production"' },
  entryPoints: {
    index: 'src/main/index.ts',
    preload: 'src/preload/index.ts',
  },
  outdir: 'dist/main',
  outExtension: { '.js': '.cjs' },
  absWorkingDir: path.resolve(import.meta.dirname, '..'),
}
