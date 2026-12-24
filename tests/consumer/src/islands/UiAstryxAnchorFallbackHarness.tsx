import { useEffect, useState } from 'react'
import { Selector, installAnchorPositioningFallback } from '@openprim/ui-astryx'

// Regression fixture for the anchor-positioning fallback (Firefox < 147, Safari < 26). Each
// Selector opens a layer that Astryx positions with inline CSS anchor positioning. The page URL
// `?fallback=off` skips the installer, so the spec can prove the engine really misplaces the
// layers without it.
const OPTIONS = [
  { value: 'all', label: 'All statuses' },
  { value: 'ready', label: 'Ready to download' },
  { value: 'progress', label: 'In progress' },
  { value: 'failed', label: 'Failed' },
  { value: 'expired', label: 'Expired' },
]

function Filter({ id, label, placement, width = 320 }: { id: string; label: string; placement?: 'below' | 'above'; width?: number }) {
  const [value, setValue] = useState('all')
  return (
    <div data-testid={id} style={{ width }}>
      <Selector label={label} options={OPTIONS} value={value} onChange={setValue} placement={placement} />
    </div>
  )
}

export default function UiAstryxAnchorFallbackHarness() {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    setReady(true)
    if (new URLSearchParams(window.location.search).get('fallback') === 'off') return undefined
    return installAnchorPositioningFallback()
  }, [])
  return (
    <main data-testid="anchor-fallback" data-ready={ready ? 'true' : 'false'} style={{ padding: '200px 120px 1600px' }}>
      <h1>Astryx anchor positioning fallback</h1>
      <Filter id="overlay" label="Status (overlay)" />
      <div style={{ height: 48 }} />
      <Filter id="below" label="Status (below)" placement="below" />
      <div style={{ height: 48 }} />
      {/* Wide list: the scale-in transform of an opening layer moves its bounding box by a
          share of its width, so a placement that measures the transformed box drifts here. */}
      <Filter id="wide" label="Status (wide)" width={1000} />
      <div style={{ height: 48 }} />
      <div dir="rtl" style={{ display: 'flex', justifyContent: 'flex-start' }}>
        <Filter id="rtl" label="סטטוס" placement="below" />
      </div>
      <div style={{ position: 'fixed', insetInlineStart: 120, bottom: 8 }}>
        <Filter id="bottom" label="Status (near the bottom)" placement="below" />
      </div>
    </main>
  )
}
