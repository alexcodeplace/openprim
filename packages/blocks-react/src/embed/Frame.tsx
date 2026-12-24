import { useEffect, useMemo, useRef, useState } from 'react'
import { parse } from '../document/parse'
import { pixels } from './address'

/* What other people wrote stands in a frame with `sandbox`: it cannot reach the page around the editor, open windows or lead away from it. */

interface Player {
  readonly src: string
  readonly width: number
  readonly height: number
}

/** The frame of a service, when its HTML is nothing else. */
function playerOf(html: string): Player | null {
  const page = parse(html)
  const [frame, ...others] = page.children
  if (frame?.localName !== 'iframe' || others.length > 0 || page.textContent?.trim()) return null
  const src = frame.getAttribute('src') ?? ''
  if (!/^(?:https?:)?\/\//i.test(src)) return null
  try {
    return { src: new URL(src, location.href).href, width: pixels(frame.getAttribute('width')), height: pixels(frame.getAttribute('height')) }
  } catch {
    return null
  }
}

/**
 * Players that do not start without an origin of their own. Any other address could lead on to a page of the app, which
 * would have the origin of the app and with it a way out of the sandbox. So these are paths of players only.
 */
const PLAYERS = /^https:\/\/(?:www\.youtube(?:-nocookie)?\.com\/embed\/|player\.vimeo\.com\/video\/|open\.spotify\.com\/embed\/)/

const sandboxFor = (src: string): string => (PLAYERS.test(src) ? 'allow-scripts allow-same-origin' : 'allow-scripts')

const LOOKS = '<meta charset="utf-8"><style>:root{color-scheme:light}body{display:flow-root;margin:0}</style>'
/** The frame has no origin, so only it can say how high it is. This stands before what others wrote, where nothing can take it in. */
const TELL_HEIGHT = '<script>new ResizeObserver(()=>parent.postMessage(document.documentElement.offsetHeight,"*")).observe(document.documentElement)</script>'
/** Nothing comes from an address, so nobody hears that the text was opened. It has to be the first in the frame. */
const LOAD_NOTHING = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:; base-uri \'none\'"><meta name="referrer" content="no-referrer">'

const MAX_HEIGHT = 768

/** What a frame says about its height can be anything, also more each time. */
const heightOf = (told: unknown): number => (typeof told === 'number' && told > 0 ? Math.min(told, MAX_HEIGHT) : 0)

export interface FrameProps {
  readonly title: string
  readonly html: string
  /** Without it a click selects the block. */
  readonly isUsable: boolean
}

/** What the service of an address gives to show, with its scripts. */
export function RunningFrame({ title, html, isUsable }: FrameProps) {
  const player = useMemo(() => playerOf(html), [html])
  const frame = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(0)
  useEffect(() => {
    const hear = ({ source, data }: MessageEvent) => {
      if (source && source === frame.current?.contentWindow) setHeight(heightOf(data))
    }
    window.addEventListener('message', hear)
    return () => window.removeEventListener('message', hear)
  }, [])
  return (
    <div ref={(box) => { box?.toggleAttribute('inert', !isUsable) }}>
      {player ? (
        <iframe
          key={player.src}
          title={title}
          className="blocks-frame"
          sandbox={sandboxFor(player.src)}
          referrerPolicy="strict-origin-when-cross-origin"
          src={player.src}
          style={player.width && player.height ? { aspectRatio: `${player.width} / ${player.height}` } : player.height ? { blockSize: player.height } : { aspectRatio: '16 / 9' }}
        />
      ) : (
        <iframe ref={frame} title={title} className="blocks-frame" sandbox="allow-scripts" srcDoc={LOOKS + TELL_HEIGHT + html} style={height ? { blockSize: height } : {}} />
      )}
    </div>
  )
}

/** HTML from the text itself. No script runs in it or in a frame in it, so it can have the origin of the page, which then sees how high it is. It is never usable: a link in it would load a page with the cookies of whoever clicks. */
export function StillFrame({ title, html }: Omit<FrameProps, 'isUsable'>) {
  const [height, setHeight] = useState(0)
  return (
    <div ref={(box) => { box?.toggleAttribute('inert', true) }}>
      <iframe
        title={title}
        className="blocks-frame"
        sandbox="allow-same-origin"
        srcDoc={LOAD_NOTHING + LOOKS + html}
        style={height ? { blockSize: height } : {}}
        onLoad={({ currentTarget }) => setHeight(heightOf(currentTarget.contentDocument?.documentElement?.offsetHeight))}
      />
    </div>
  )
}
