import { Button, TextInput } from '@openprim/ui-astryx'

export default function UiAstryxCapabilityHarness() {
  return (
    <section aria-labelledby="astryx-capability-title" data-testid="astryx-capability">
      <h1 id="astryx-capability-title">Astryx capability</h1>
      <TextInput label="Astryx project name" value="Platform" isReadOnly />
      <Button label="Astryx action" />
    </section>
  )
}
