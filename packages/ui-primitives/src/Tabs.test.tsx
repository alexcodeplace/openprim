import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { axe } from 'vitest-axe'
import { tabBadgeTone, Tabs, TabsContent, TabsList, TabsTrigger, TabsTriggerWithBadge } from './Tabs'

describe('the panel of a tab', () => {
  const filter = (panel: boolean) => (
    <Tabs defaultValue="all">
      <TabsList>
        <TabsTrigger value="all">All</TabsTrigger>
        <TabsTrigger value="open">Open</TabsTrigger>
      </TabsList>
      {panel && <TabsContent value="open">Open orders</TabsContent>}
    </Tabs>
  )
  const panelOf = (name: string) => {
    const id = screen.getByRole('tab', { name }).getAttribute('aria-controls')
    return id ? document.getElementById(id) : null
  }

  it('is only named when it is there', async () => {
    const { container, rerender } = render(filter(false))
    expect(panelOf('All')).toBeNull()
    expect(panelOf('Open')).toBeNull()
    for (const tab of screen.getAllByRole('tab')) expect(tab.hasAttribute('aria-controls')).toBe(false)
    expect((await axe(container)).violations).toEqual([])

    rerender(filter(true))
    expect(screen.getByRole('tab', { name: 'All' }).hasAttribute('aria-controls')).toBe(false)
    expect(panelOf('Open')?.getAttribute('role')).toBe('tabpanel')

    rerender(filter(false))
    expect(screen.getByRole('tab', { name: 'Open' }).hasAttribute('aria-controls')).toBe(false)
  })
})

describe('tabBadgeTone', () => {
  const warnAt = 5
  const dangerAt = 10

  it('returns neutral below the warning threshold', () => {
    expect(tabBadgeTone(0, warnAt, dangerAt)).toBe('neutral')
    expect(tabBadgeTone(4, warnAt, dangerAt)).toBe('neutral')
  })

  it('returns warning at and above warnAt but below dangerAt', () => {
    expect(tabBadgeTone(5, warnAt, dangerAt)).toBe('warning')
    expect(tabBadgeTone(9, warnAt, dangerAt)).toBe('warning')
  })

  it('returns danger at and above dangerAt (edge: danger wins over warning)', () => {
    expect(tabBadgeTone(10, warnAt, dangerAt)).toBe('danger')
    expect(tabBadgeTone(15, warnAt, dangerAt)).toBe('danger')
  })
})

describe('TabsTriggerWithBadge', () => {
  it('renders a badge when count is greater than zero', () => {
    render(
      <Tabs defaultValue="tab">
        <TabsList>
          <TabsTriggerWithBadge value="tab" count={3} warnAt={5} dangerAt={10}>
            Orders
          </TabsTriggerWithBadge>
        </TabsList>
      </Tabs>,
    )
    expect(screen.getByRole('tab', { name: /Orders/i })).toBeTruthy()
    expect(screen.getByText('3').tagName).toBe('SPAN')
  })

  it('does not render a badge when count is zero or undefined', () => {
    const { rerender } = render(
      <Tabs defaultValue="tab">
        <TabsList>
          <TabsTriggerWithBadge value="tab" count={0}>
            Orders
          </TabsTriggerWithBadge>
        </TabsList>
      </Tabs>,
    )
    expect(screen.queryByText('0')).toBeNull()

    rerender(
      <Tabs defaultValue="tab">
        <TabsList>
          <TabsTriggerWithBadge value="tab">Orders</TabsTriggerWithBadge>
        </TabsList>
      </Tabs>,
    )
    expect(screen.getByRole('tab', { name: 'Orders' })).toBeTruthy()
    expect(screen.getByRole('tab').textContent).toBe('Orders')
  })

  it('applies warning and danger badge tones at thresholds', () => {
    const { rerender } = render(
      <Tabs defaultValue="tab">
        <TabsList>
          <TabsTriggerWithBadge value="tab" count={5} warnAt={5} dangerAt={10}>
            Orders
          </TabsTriggerWithBadge>
        </TabsList>
      </Tabs>,
    )
    expect(screen.getByText('5').className).toContain('bg-warning')

    rerender(
      <Tabs defaultValue="tab">
        <TabsList>
          <TabsTriggerWithBadge value="tab" count={10} warnAt={5} dangerAt={10}>
            Orders
          </TabsTriggerWithBadge>
        </TabsList>
      </Tabs>,
    )
    expect(screen.getByText('10').className).toContain('bg-danger')
  })

  it('uses token-backed selected and focus state classes and stays axe-clean', async () => {
    const { container } = render(
      <Tabs defaultValue="tab">
        <TabsList>
          <TabsTriggerWithBadge value="tab">Orders</TabsTriggerWithBadge>
        </TabsList>
        <TabsContent value="tab">Orders panel</TabsContent>
      </Tabs>,
    )
    const tab = screen.getByRole('tab', { name: 'Orders' })
    expect(tab.className).toContain('data-[state=active]:bg-[var(--openprim-accent-9)]')
    expect(tab.className).toContain('focus-visible:outline-[color:var(--openprim-focus-ring-color)]')
    await expect(axe(container)).resolves.toHaveNoViolations()
  })
})
