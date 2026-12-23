import {
  Button, Calendar, Cluster, Container, Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger, Divider, DropdownMenu,
  DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Field, Grid, Input, Radio, RadioGroup, Select, SelectContent, SelectItem,
  SelectTrigger, SelectValue, Stack, Tabs, TabsList, TabsTrigger,
} from '@openprim/ui-primitives/radix'
import { useState } from 'react'

function Country() {
  return (
    <Select>
      <SelectTrigger><SelectValue placeholder="Choose" /></SelectTrigger>
      <SelectContent>
        <SelectItem value="fr">France</SelectItem>
        <SelectItem value="it">Italy</SelectItem>
      </SelectContent>
    </Select>
  )
}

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
                <Field label="Country"><Country /></Field>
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
        <Field label="Shipping country" hint="Where the parcel goes." error="Choose a country." required><Country /></Field>
        <Field label="Plan" hint="You can change it later.">
          <RadioGroup>
            {['Free', 'Pro'].map((plan) => <label key={plan} className="flex items-center gap-2"><Radio value={plan} />{plan}</label>)}
          </RadioGroup>
        </Field>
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
