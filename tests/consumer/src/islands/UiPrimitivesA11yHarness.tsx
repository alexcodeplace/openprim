import { useState } from 'react'
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
  DirectionProvider,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
  Field,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@openprim/ui-primitives'

export type HarnessMode = 'clean' | 'bad'

export interface UiPrimitivesA11yHarnessProps {
  mode?: HarnessMode
  dir?: 'ltr' | 'rtl'
}

export default function UiPrimitivesA11yHarness({
  mode = 'clean',
  dir = 'ltr',
}: UiPrimitivesA11yHarnessProps) {
  const [currentMode] = useState(mode)
  const [checked, setChecked] = useState(false)

  const content = (
    <main
      dir={dir}
      data-testid="ui-primitives-a11y"
      style={{
        minHeight: '100vh',
        padding: 'var(--openprim-space-6)',
        background: 'var(--openprim-color-bg)',
        color: 'var(--openprim-color-fg)',
      }}
    >
      <section
        aria-labelledby="ui-primitives-a11y-title"
        style={{
          display: 'grid',
          gap: 'var(--openprim-space-6)',
          maxWidth: '56rem',
        }}
      >
        <div style={{ display: 'grid', gap: 'var(--openprim-space-2)' }}>
          <p style={{ margin: 0 }}>Accessibility harness</p>
          <h1 id="ui-primitives-a11y-title" style={{ margin: 0 }}>
            UI primitives gate fixture
          </h1>
        </div>

        <div style={{ display: 'flex', gap: 'var(--openprim-space-3)', flexWrap: 'wrap' }}>
          <Button>Primary action</Button>
          <Dialog>
            <DialogTrigger asChild>
              <Button tone="surface">Open dialog</Button>
            </DialogTrigger>
            <DialogContent>
              <DialogTitle>Harness dialog</DialogTitle>
              <DialogDescription>Dialog content used by the accessibility gate.</DialogDescription>
              <p>Everything here is keyboard reachable.</p>
            </DialogContent>
          </Dialog>
        </div>

        <Field label="Project name" hint="Used in screenshot assertions.">
          <Input defaultValue="UI kit" />
        </Field>

        <Field label="Email updates">
          <Checkbox checked={checked} onCheckedChange={(value) => setChecked(value === true)} />
        </Field>

        <Tabs defaultValue="overview">
          <TabsList aria-label="Harness sections">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="details">Details</TabsTrigger>
            {dir === 'rtl' ? <TabsTrigger value="activity">Activity</TabsTrigger> : null}
          </TabsList>
          <TabsContent value="overview">Overview content</TabsContent>
          <TabsContent value="details">Details content</TabsContent>
          {dir === 'rtl' ? <TabsContent value="activity">Activity content</TabsContent> : null}
        </Tabs>

        {dir === 'rtl' ? (
          <div className="flex flex-wrap items-center gap-3">
            <Select defaultValue="ready">
              <SelectTrigger aria-label="Status"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="ready">Ready</SelectItem>
                <SelectItem value="draft">Draft</SelectItem>
              </SelectContent>
            </Select>
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button tone="surface">View options</Button></DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuCheckboxItem checked>Show updates</DropdownMenuCheckboxItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ) : null}

        {currentMode === 'bad' ? (
          <div
            data-testid="bad-click-target"
            onClick={() => {}}
            onKeyDown={() => {}}
            tabIndex={0}
          >
            Broken action
          </div>
        ) : null}
      </section>
    </main>
  )
  return <DirectionProvider dir={dir}>{content}</DirectionProvider>
}
