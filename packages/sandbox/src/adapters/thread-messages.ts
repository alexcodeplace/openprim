import type { TextJob, TextResult } from '../text.js'

export type ToThread =
  | { readonly type: 'run'; readonly run: number; readonly job: TextJob }
  /** Null as text: the app has no answer. */
  | { readonly type: 'answer'; readonly question: number; readonly text: string | null }
  | { readonly type: 'ping' }

export type FromThread =
  /** Null as request: it needs the source. */
  | { readonly type: 'ask'; readonly run: number; readonly question: number; readonly request: string | null }
  | { readonly type: 'done'; readonly run: number; readonly result: TextResult }
  | { readonly type: 'pong' }
