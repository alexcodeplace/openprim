import {
  Button, Calendar, Checkbox, CheckboxGroup, Cluster, Combobox, ConfirmButton, Container, DataTable, Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger,
  Divider, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Field, Form, Grid, Input, RadioGroup, Select, Stack, Switch, Tabs,
  TabsList, TabsTrigger, ToastProvider,
  QueryBoundary, type ComboboxRequest, type DateRange,
} from '@openprim/ui-primitives'
import { useState } from 'react'

const COUNTRIES = [{ value: 'fr', label: 'France' }, { value: 'it', label: 'Italy' }]
const PLANS = [{ value: 'free', label: 'Free' }, { value: 'pro', label: 'Pro', description: 'With support by email.' }]
const NEWS = [{ value: 'offers', label: 'Offers' }, { value: 'tips', label: 'Tips' }, { value: 'press', label: 'Press', disabled: true }]

const cards = (count: number) => Array.from({ length: count }, (_, index) => <p key={index} className="border border-border p-3">Card {index + 1}</p>)

const AUTHORS = ['Ada Lovelace', 'Alan Turing', 'Grace Hopper', 'Katherine Johnson', 'Radia Perlman'].map((label) => ({ value: label.split(' ')[0]!.toLowerCase(), label }))
async function authors({ query, cursor }: ComboboxRequest) {
  await new Promise((resolve) => setTimeout(resolve, 50))
  const found = AUTHORS.filter(({ label }) => label.toLowerCase().includes(query.toLowerCase()))
  const from = Number(cursor ?? 0)
  return { items: found.slice(from, from + 3), nextCursor: found.length > from + 3 ? String(from + 3) : null }
}

const ORDERS = [{ number: 'A-103', total: 40 }, { number: 'A-101', total: 120 }, { number: 'A-102', total: 7 }]

function Trip() {
  const [trip, setTrip] = useState<DateRange>()
  const day = (date?: Date) => date?.toLocaleDateString('en-US') ?? '…'
  return (
    <div id="trip">
      <Calendar mode="range" month={new Date(2026, 2, 1)} value={trip} onValueChange={setTrip} />
      <p>Trip: {trip ? `${day(trip.from)} to ${day(trip.to)}` : 'none'}</p>
    </div>
  )
}

const soon = () => new Promise((resolve) => setTimeout(resolve, 300))

function Newsletter() {
  async function send(data: FormData) {
    await soon()
    if (!String(data.get('subject'))) throw Object.assign(new Error('Please check the form.'), { fields: [{ field: 'subject', message: 'Please enter a subject.' }] })
  }
  return (
    <Form aria-label="Newsletter" done="Newsletter sent" onSubmit={send}>
      <Field label="Subject" name="subject"><Input /></Field>
      <Button type="submit" tone="accent">Send newsletter</Button>
    </Form>
  )
}

function Messages() {
  const [state, setState] = useState<{ items: string[]; error: Error | null }>({ items: [], error: new Error('There was no answer.') })
  const more = state.items.length === 1
  return (
    <QueryBoundary
      title="Messages"
      query={{
        ...state,
        loading: false,
        reload: () => setState({ items: ['Hello'], error: null }),
        hasMore: more,
        loadMore: () => setState({ items: ['Hello', 'Good morning'], error: null }),
      }}
    >
      {(items) => <ul>{items.map((item) => <li key={item}>{item}</li>)}</ul>}
    </QueryBoundary>
  )
}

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
        <Combobox label="Authors" multiple load={authors} defaultValue={[{ value: 'ada', label: 'Ada Lovelace' }]} hint="Type a name." />
        <Checkbox label="I accept the terms" error="Please accept the terms." required />
        <Switch label="Maintenance" hint="Visitors see a notice." defaultChecked />
        {/* This month has no days of another month around it. */}
        <div id="calendar"><Calendar month={new Date(2026, 1, 1)} defaultValue={new Date(2026, 1, 10)} /></div>
        <Trip />
        <DataTable
          caption="Orders"
          columns={[{ id: 'number', header: 'Number' }, { id: 'total', header: 'Total', cell: ({ total }) => `${total} €` }]}
          rows={ORDERS}
          rowId="number"
          sortable
          search="Search orders"
          pageSize={2}
          selection={{}}
        />
        <Messages />
        <ToastProvider>
          <Newsletter />
          <ConfirmButton question="Delete the newsletter?" description="You can't get it back." done="Newsletter deleted" onConfirm={soon}>Delete</ConfirmButton>
        </ToastProvider>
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
