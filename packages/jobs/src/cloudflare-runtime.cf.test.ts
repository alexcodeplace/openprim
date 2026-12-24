import { describe, expect, it } from 'vitest'

import { consume } from './cf-queues.js'
import { JobRunnerDO } from './do-runner.js'
import { createJobs } from './index.js'

describe('Cloudflare runtime compatibility', () => {
  it('loads the jobs, the queue and the Durable Object runner inside workerd', () => {
    expect(typeof createJobs).toBe('function')
    expect(typeof consume).toBe('function')
    expect(typeof JobRunnerDO).toBe('function')
    expect(typeof crypto.subtle.digest).toBe('function')
  })
})
