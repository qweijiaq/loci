import { expect, it } from 'vitest'
import { ffmpegExecutable } from '../src/core/ingest/media.js'

it('uses unpacked ffmpeg for Electron spawn, preserving development and already unpacked paths', () => {
  const binary = '/node_modules/ffmpeg-static/ffmpeg'
  const app = '/Applications/Loci.app/Contents/Resources/app.asar'
  expect(ffmpegExecutable(app + binary)).toBe(app + '.unpacked' + binary)
  expect(ffmpegExecutable(app + '.unpacked' + binary)).toBe(app + '.unpacked' + binary)
  expect(ffmpegExecutable('/dev' + binary)).toBe('/dev' + binary)
  expect(ffmpegExecutable(String.raw`C:\app.asar\node_modules\ffmpeg-static\ffmpeg.exe`))
    .toBe(String.raw`C:\app.asar.unpacked\node_modules\ffmpeg-static\ffmpeg.exe`)
})
