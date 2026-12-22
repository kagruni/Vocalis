#!/usr/bin/env node
// Draws the desktop app and tray icons from the Vocalis mark in brand/ and writes them as PNGs,
// so the artwork lives in code rather than in a design file. Run `npm run icons` from the repo
// root after changing anything in brand/.
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appIcon, macIcns, menuBarTemplate, smallIcon, windowsIco, writeBytes, writePng } from '../../../brand/icons.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const write = (path, size, shapes) => writePng(resolve(root, path), path, size, size, shapes)

// macOS menu bar: a black "template" image that the system recolours for light and dark.
write('resources/trayTemplate.png', 18, menuBarTemplate(18))
write('resources/trayTemplate@2x.png', 36, menuBarTemplate(36))
// Windows and Linux trays show the image as-is.
write('resources/tray.png', 32, smallIcon(32))

// App icon: the mark on a dark rounded square, inset the way macOS icons are. The .icns and
// .ico are written here too, rather than left to electron-builder, so their small sizes use the
// single line instead of a shrunken copy of the large icon. electron-builder picks them up from
// build/ by name; Linux uses the PNG.
write('build/icon.png', 1024, appIcon(1024))
writeBytes(resolve(root, 'build/icon.icns'), 'build/icon.icns (16–1024)', macIcns())
writeBytes(resolve(root, 'build/icon.ico'), 'build/icon.ico (16–256)', windowsIco())
