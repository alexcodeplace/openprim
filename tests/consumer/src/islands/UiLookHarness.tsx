import {
  Button, Calendar, Checkbox, CheckboxGroup, Cluster, Container, Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger,
  Divider, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Field, Grid, Input, RadioGroup, Select, Stack, Switch, Tabs,
  TabsList, TabsTrigger,
} from '@openprim/ui-primitives'
import { useState } from 'react'

const COUNTRIES = [{ value: 'fr', label: 'France' }, { value: 'it', label: 'Italy' }]
const PLANS = [{ value: 'free', label: 'Free' }, { value: 'pro', label: 'Pro', description: 'With support by email.' }]
const NEWS = [{ value: 'offers', label: 'Offers' }, { value: 'tips', label: 'Tips' }, { value: 'press', label: 'Press', disabled: true }]

const cards = (count: number) => Array.from({ length: count }, (_, index) => <p key={index} className="border border-border p-3">Card {index + 1}</p>)

export default function UiLookHarness() {
  const [picked, setPicked] = useState('nothing')
  return (
    <Container data-testid="page" className="bg-bg text-fg">
      <Stack data-testid="stack" gap="6">
        <Cluster>
          <Button tone="accent">Save</Button>
          <Button>Cancel</Button>
          <Dialog>
            <DialogTrigger asChild><Button>Open dialog</Button></DialogTrigger>
            <DialogContent>
              <Stack>
                <DialogTitle>Invite a colleague</DialogTitle>
                <DialogDescription>They get an email with a link.</DialogDescription>
                <Field label="Email"><Input type="email" /></Field>
                <Select label="Country" options={COUNTRIES} placeholder="Choose" />
                <Cluster>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button>More</Button></DropdownMenuTrigger>
                    <DropdownMenuContent>
                      <DropdownMenuItem onSelect={() => setPicked('copy')}>Copy the link</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <DialogClose asChild><Button tone="accent">Send</Button></DialogClose>
                </Cluster>
              </Stack>
            </DialogContent>
          </Dialog>
          <Dialog>
            <DialogTrigger asChild><Button>Open side panel</Button></DialogTrigger>
            <DialogContent asChild>
              <div className="fixed inset-y-0 start-auto end-0 w-64 max-h-none translate-none p-2"><DialogTitle>Filters</DialogTitle></div>
            </DialogContent>
          </Dialog>
          <output>Picked: {picked}</output>
        </Cluster>
        <Tabs defaultValue="all">
          <TabsList><TabsTrigger value="all">All</TabsTrigger><TabsTrigger value="open">Open</TabsTrigger></TabsList>
        </Tabs>
        <Divider gap="2" />
        <Select label="Shipping country" hint="Where the parcel goes." error="Choose a country." required options={COUNTRIES} placeholder="Choose" />
        <RadioGroup label="Plan" hint="You can change it later." options={PLANS} defaultValue="pro" />
        <CheckboxGroup label="News" options={NEWS} defaultValue={['tips']} />
        <Checkbox label="I accept the terms" error="Please accept the terms." required />
        <Switch label="Maintenance" hint="Visitors see a notice." defaultChecked />
        {/* This month has no days of another month around it. */}
        <div id="calendar"><Calendar month={new Date(2026, 1, 1)} selected={new Date(2026, 1, 10)} /></div>
      </Stack>
    </Container>
  )
}

/** Not in another layout component, so nothing around them is a container. */
export function Grids() {
  return (
    <div id="grids" className="bg-bg text-fg">
      <Grid data-testid="three">{cards(5)}</Grid>
      <Grid data-testid="two" columns={2} gap="2">{cards(3)}</Grid>
      <Grid data-testid="own" className="grid-cols-4">{cards(4)}</Grid>
    </div>
  )
}
