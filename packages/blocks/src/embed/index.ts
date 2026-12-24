import type { BlockType } from '../types.js'
import { embed } from './embed.js'
import { html } from './html.js'
import { shortcode } from './shortcode.js'

export { embedServices } from './services.js'
export { embed, html, shortcode }

export const embedTypes: readonly BlockType[] = [embed, html, shortcode]
