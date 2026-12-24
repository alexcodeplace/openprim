import { readdirSync } from 'node:fs'
import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

// One file for each part, so that an app gets only the parts it imports. `package.json` offers the main path alone.
const parts = readdirSync('src').filter((name) => /\.tsx?$/.test(name) && !/\.test\.|\.d\.ts$|test-setup|test-utils/.test(name))

export default defineConfig(tsdownBase({ entry: parts.map((name) => `src/${name}`) }))
