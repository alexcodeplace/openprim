import type { Attributes, BlockType, Colored, Json, Size, Support } from '@openprim/blocks'
import { Select, Switch } from '@openprim/ui-primitives'
import { useShell } from '../editor/shell'
import { ColorSetting, PresetSetting, SettingsGroup, TextSetting, type PresetValue } from '../parts/settings'
import type { BlockEditorTexts } from '../texts'
import type { BlockPartProps } from '../types'
import { changeAt, presetSlug, presetValue, textAt, valueAt } from './values'

type Group = Pick<BlockPartProps, 'values' | 'setValues'> & { readonly has: (support: Support) => boolean }
type Path = readonly [string, ...string[]]

/** Several changes as one, where some of them are in the same object. */
function changesAt(values: Attributes, ...changes: readonly (readonly [Path, Json | undefined])[]): Record<string, Json | undefined> {
  let now: Record<string, Json | undefined> = { ...values }
  const result: Record<string, Json | undefined> = {}
  for (const [path, value] of changes) {
    const change = changeAt(now as Attributes, path, value)
    Object.assign(result, change)
    now = Object.fromEntries(Object.entries({ ...now, ...change }).filter(([, one]) => one !== undefined))
  }
  return result
}

/** A setting that has a name of its own for a choice of the theme, such as `textColor`, and a place in `style` for an own value. */
const named = ({ values, setValues }: Group, name: string, own: Path) => ({
  value: { slug: textAt(values, name), own: textAt(values, ...own) },
  onChange: ({ slug, own: next }: PresetValue) => setValues(changesAt(values, [[name], slug || undefined], [own, next || undefined])),
})

/** A setting that has both in the same place, as in `var:preset|spacing|50`. */
const inPlace = ({ values, setValues }: Group, kind: string, path: Path) => {
  const saved = textAt(values, ...path)
  const slug = presetSlug(saved, kind) ?? ''
  return {
    value: { slug, own: slug ? '' : saved },
    onChange: (next: PresetValue) => setValues(changeAt(values, path, next.slug ? presetValue(kind, next.slug) : next.own || undefined)),
  }
}

const written = ({ values, setValues }: Group, path: Path) => ({
  value: textAt(values, ...path),
  onChange: (next: string) => setValues(changeAt(values, path, next || undefined)),
})

function ChoiceSetting({ label, options, value, onChange }: { label: string; options: Readonly<Record<string, string>>; value: string; onChange(value: string): void }) {
  const { words } = useShell()
  const known = { '': words.standard, ...options, ...(value in options || !value ? {} : { [value]: value }) }
  return <Select label={label} value={value} options={Object.entries(known).map(([key, title]) => ({ value: key, label: title }))} onValueChange={onChange} />
}

function Colors({ colors, ...props }: Group & { readonly colors: readonly Colored[] | undefined }) {
  const { words, presets } = useShell()
  const has = (part: Colored) => !colors || colors.includes(part)
  return (
    <SettingsGroup title={words.colors} isOpen>
      {has('text') ? <ColorSetting label={words.textColor} presets={presets.colors} {...named(props, 'textColor', ['style', 'color', 'text'])} /> : null}
      {has('background') ? <ColorSetting label={words.background} presets={presets.colors} {...named(props, 'backgroundColor', ['style', 'color', 'background'])} /> : null}
      {has('gradient') && presets.gradients.length > 0 ? <PresetSetting label={words.gradient} presets={presets.gradients} {...named(props, 'gradient', ['style', 'color', 'gradient'])} /> : null}
      {has('link') ? <ColorSetting label={words.linkColor} presets={presets.colors} {...inPlace(props, 'color', ['style', 'elements', 'link', 'color', 'text'])} /> : null}
    </SettingsGroup>
  )
}

const WEIGHTS = Object.fromEntries(['100', '200', '300', '400', '500', '600', '700', '800', '900'].map((weight) => [weight, weight]))

function Typography(props: Group) {
  const { words, presets } = useShell()
  const at = (name: string): Path => ['style', 'typography', name]
  return (
    <SettingsGroup title={words.typography}>
      <PresetSetting label={words.fontSize} presets={presets.fontSizes} {...named(props, 'fontSize', at('fontSize'))} />
      {presets.fontFamilies.length > 0 ? <PresetSetting label={words.fontFamily} presets={presets.fontFamilies} {...named(props, 'fontFamily', at('fontFamily'))} /> : null}
      <ChoiceSetting label={words.fontWeight} options={WEIGHTS} {...written(props, at('fontWeight'))} />
      <ChoiceSetting label={words.fontStyle} options={{ normal: words.upright, italic: words.slanted }} {...written(props, at('fontStyle'))} />
      <TextSetting label={words.lineHeight} inputMode="decimal" {...written(props, at('lineHeight'))} />
      <TextSetting label={words.letterSpacing} hint={words.sizeHint} {...written(props, at('letterSpacing'))} />
      <ChoiceSetting label={words.decoration} options={{ none: words.alignNone, underline: words.underlined, 'line-through': words.crossedOut }} {...written(props, at('textDecoration'))} />
      <ChoiceSetting label={words.letterCase} options={{ none: words.alignNone, uppercase: words.upperCase, lowercase: words.lowerCase, capitalize: words.capitalized }} {...written(props, at('textTransform'))} />
    </SettingsGroup>
  )
}

const SIDES = ['top', 'right', 'bottom', 'left'] as const
const sideName = (words: BlockEditorTexts) => ({ top: words.sideTop, right: words.sideRight, bottom: words.sideBottom, left: words.sideLeft })

/** One value for each side. The content can also have one for all of them, and that one is then the value of each. */
function Sides({ name, title, group }: { name: 'padding' | 'margin'; title: string; group: Group }) {
  const { words, presets } = useShell()
  const { values, setValues } = group
  const path: Path = ['style', 'spacing', name]
  const all = textAt(values, ...path)
  return SIDES.map((side) => {
    const saved = all || textAt(values, ...path, side)
    const slug = presetSlug(saved, 'spacing') ?? ''
    return (
      <PresetSetting
        key={side}
        label={`${title}, ${sideName(words)[side]}`}
        presets={presets.spacing}
        value={{ slug, own: slug ? '' : saved }}
        onChange={(next) => {
          const value = next.slug ? presetValue('spacing', next.slug) : next.own || undefined
          setValues(all
            ? changeAt(values, path, Object.fromEntries(SIDES.flatMap((one) => (one === side ? (value ? [[one, value]] : []) : [[one, all]]))))
            : changeAt(values, [...path, side], value))
        }}
      />
    )
  })
}

function Spacing(props: Group) {
  const { words, presets } = useShell()
  return (
    <SettingsGroup title={words.spacing}>
      <Sides name="padding" title={words.padding} group={props} />
      <Sides name="margin" title={words.margin} group={props} />
      {props.has('layout') && typeof valueAt(props.values, ['style', 'spacing', 'blockGap']) !== 'object'
        ? <PresetSetting label={words.blockGap} presets={presets.spacing} {...inPlace(props, 'spacing', ['style', 'spacing', 'blockGap'])} />
        : null}
    </SettingsGroup>
  )
}

function Border(props: Group) {
  const { words, presets } = useShell()
  const at = (name: string): Path => ['style', 'border', name]
  return (
    <SettingsGroup title={words.border}>
      <ColorSetting label={words.borderColor} presets={presets.colors} {...named(props, 'borderColor', at('color'))} />
      <ChoiceSetting label={words.borderStyle} options={{ solid: words.solid, dashed: words.dashed, dotted: words.dotted }} {...written(props, at('style'))} />
      <TextSetting label={words.borderWidth} hint={words.sizeHint} {...written(props, at('width'))} />
      <TextSetting label={words.borderRadius} hint={words.sizeHint} {...written(props, at('radius'))} />
    </SettingsGroup>
  )
}

const SIZES: readonly Size[] = ['minWidth', 'minHeight']

function Dimensions({ sizes = SIZES, ...props }: Group & { readonly sizes: readonly Size[] | undefined }) {
  const { words } = useShell()
  return (
    <SettingsGroup title={words.dimensions}>
      {sizes.map((name) => (
        <TextSetting key={name} label={words[name]} hint={name === 'aspectRatio' ? undefined : words.sizeHint} {...written(props, ['style', 'dimensions', name])} />
      ))}
    </SettingsGroup>
  )
}

function Layout(props: Group) {
  const { words } = useShell()
  const { values, setValues } = props
  const at = (name: string): Path => ['layout', name]
  const type = textAt(values, 'layout', 'type')
  const isFlex = type === 'flex'
  return (
    <SettingsGroup title={words.layout} isOpen>
      {type === 'flex' || type === 'grid' ? null : (
        <>
          <Switch label={words.contentWidth} checked={type === 'constrained'} onCheckedChange={(isOn) => setValues({ layout: { ...(values.layout as Attributes | undefined), type: isOn ? 'constrained' : 'default' } })} />
          {type === 'constrained' ? (
            <>
              <TextSetting label={words.contentSize} hint={words.sizeHint} {...written(props, at('contentSize'))} />
              <TextSetting label={words.wideSize} hint={words.sizeHint} {...written(props, at('wideSize'))} />
            </>
          ) : null}
        </>
      )}
      {type === 'constrained' || isFlex ? (
        <ChoiceSetting
          label={words.justify}
          options={{ left: words.justifyStart, center: words.justifyCenter, right: words.justifyEnd, ...(isFlex ? { 'space-between': words.justifyBetween } : {}) }}
          {...written(props, at('justifyContent'))}
        />
      ) : null}
      {isFlex ? (
        <>
          <ChoiceSetting label={words.orientation} options={{ horizontal: words.horizontal, vertical: words.vertical }} {...written(props, at('orientation'))} />
          <Switch label={words.wrap} checked={textAt(values, 'layout', 'flexWrap') !== 'nowrap'} onCheckedChange={(isOn) => setValues(changeAt(values, at('flexWrap'), isOn ? 'wrap' : 'nowrap'))} />
        </>
      ) : null}
      {type === 'grid' ? (
        <>
          <TextSetting
            label={words.columns}
            inputMode="numeric"
            value={textAt(values, 'layout', 'columnCount')}
            onChange={(next) => setValues(changeAt(values, at('columnCount'), Number(next) > 0 ? Math.round(Number(next)) : undefined))}
          />
          <TextSetting label={words.columnWidth} hint={words.sizeHint} {...written(props, at('minimumColumnWidth'))} />
        </>
      ) : null}
    </SettingsGroup>
  )
}

function Shadow(props: Group) {
  const { words, presets } = useShell()
  return (
    <SettingsGroup title={words.shadow}>
      <PresetSetting label={words.shadow} presets={presets.shadows} {...inPlace(props, 'shadow', ['style', 'shadow'])} />
    </SettingsGroup>
  )
}

function Advanced(props: Group) {
  const { words } = useShell()
  const { has, setValues } = props
  const anchor = textAt(props.values, 'anchor')
  return (
    <SettingsGroup title={words.advanced}>
      {has('anchor') ? <TextSetting label={words.anchor} hint={words.anchorHint} value={anchor} onChange={(next) => setValues({ anchor: next.replace(/[\s#"'<>&]+/g, '-') || undefined })} /> : null}
      {has('className') ? <TextSetting label={words.extraClass} hint={words.extraClassHint} {...written(props, ['className'])} /> : null}
      {has('ariaLabel') ? <TextSetting label={words.ariaLabel} hint={words.ariaLabelHint} {...written(props, ['ariaLabel'])} /> : null}
    </SettingsGroup>
  )
}

/** The settings that many blocks share. Alignment stands in the toolbar at the block. */
export function SharedSettings({ type, values, setValues }: Pick<BlockPartProps, 'values' | 'setValues'> & { readonly type: BlockType }) {
  const has = (support: Support) => type.supports.includes(support)
  const props: Group = { values, setValues, has }
  return (
    <>
      {/* What holds only certain blocks, such as pictures, has no width of a text in it. */}
      {has('layout') && (type.children === 'any' || textAt(values, 'layout', 'type')) ? <Layout {...props} /> : null}
      {has('color') ? <Colors {...props} colors={type.colors} /> : null}
      {has('typography') ? <Typography {...props} /> : null}
      {has('spacing') ? <Spacing {...props} /> : null}
      {has('border') ? <Border {...props} /> : null}
      {has('shadow') ? <Shadow {...props} /> : null}
      {has('dimensions') && type.sizes?.length !== 0 ? <Dimensions {...props} sizes={type.sizes} /> : null}
      {has('anchor') || has('className') || has('ariaLabel') ? <Advanced {...props} /> : null}
    </>
  )
}
