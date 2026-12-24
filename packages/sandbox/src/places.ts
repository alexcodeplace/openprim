import { failed, sandboxFault } from './failure.js'
import { WAIT_MS, type RunText } from './text.js'

/** What runs the code of one place: an engine, or a thread with an engine in it. */
export interface Place {
  readonly run: RunText
  /** Ends it while nothing runs in it. Calls `forget`. */
  readonly close: () => void
}

interface Kept {
  readonly place: Place
  runs: number
}

interface Visitor {
  readonly name: string
  /** Null when it waited for too long. */
  readonly enter: (kept: Kept | null) => void
}

/** Each place takes memory of the server, so only so many are there at once, busy or idle. */
export const MAX_PLACES = 8

/**
 * Keeps at most `most` places. A new one takes the room of the one that was idle for the longest time. When all are busy, the
 * run waits a little and then gets `busy`. `forget` takes the place out, and its room is free once `gone` settles.
 */
export function limitPlaces(most: number, open: (forget: (gone: Promise<unknown>) => void) => Place): RunText {
  // The last one in the map is the one that was used last.
  const places = new Map<string, Kept>()
  const visitors = new Set<Visitor>()
  /** Out of the map, with memory that is not free yet. */
  let closing = 0

  const letIn = () => {
    for (const visitor of visitors) {
      const kept = take(visitor.name)
      if (kept) visitor.enter(kept)
    }
  }

  const openPlace = (name: string): Kept => {
    const kept: Kept = {
      place: open((gone) => {
        if (places.get(name) !== kept) return
        places.delete(name)
        closing += 1
        const free = () => {
          closing -= 1
          letIn()
        }
        void gone.then(free, free)
      }),
      runs: 0,
    }
    return kept
  }

  /** Nothing waits in here, so two runs at the same moment never open the same place twice. */
  function take(name: string): Kept | null {
    const known = places.get(name)
    if (!known && places.size + closing >= most) {
      // One at a time. The visitor comes in when its memory is free.
      if (closing === 0) [...places.values()].find(({ runs }) => runs === 0)?.place.close()
      return null
    }
    const kept = known ?? openPlace(name)
    places.delete(name)
    places.set(name, kept)
    kept.runs += 1
    return kept
  }

  const enter = (name: string) => new Promise<Kept | null>((resolve) => {
    const now = take(name)
    if (now) {
      resolve(now)
      return
    }
    const visitor: Visitor = {
      name,
      enter: (kept) => {
        clearTimeout(timer)
        visitors.delete(visitor)
        resolve(kept)
      },
    }
    const timer = setTimeout(() => visitor.enter(null), WAIT_MS)
    visitors.add(visitor)
  })

  return async (job, host) => {
    const kept = await enter(job.place)
    if (!kept) return failed(sandboxFault('busy', 'Too many places were busy at once.'))
    try {
      return await kept.place.run(job, host)
    } finally {
      kept.runs -= 1
      letIn()
    }
  }
}
