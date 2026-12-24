---
"@openprim/ui-primitives": minor
"@openprim/forms-react": minor
---

`Select`, `RadioGroup`, `CheckboxGroup`, `Checkbox` and `Switch` take their label, their choices, a hint and an error, so a field is one line:

```tsx
<Select label="Home page" options={pages} value={slug} onValueChange={setSlug} placeholder="Choose a page" />
```

A value can be an empty text or a number, and you get back the type of your options. Give a control a `name`, and a form sends its value.

| Before | After |
|---|---|
| `<Select value={v} onValueChange={set}><SelectTrigger aria-label="Fruit"><SelectValue placeholder="Choose" /></SelectTrigger><SelectContent><SelectItem value="apple">Apple</SelectItem></SelectContent></Select>` | `<Select label="Fruit" value={v} onValueChange={set} placeholder="Choose" options={[{ value: 'apple', label: 'Apple' }]} />` |
| `SelectTrigger`, `SelectValue`, `SelectContent`, `SelectItem`, `SelectGroup`, `SelectLabel`, `SelectSeparator`, `SelectScrollUpButton`, `SelectScrollDownButton` | gone. `Select` does it with `options`. A `className` goes to the button that opens the list |
| a word of your own for an empty value | `{ value: '', label: 'Standard' }` |
| `<RadioGroup aria-label="Plan"><label><Radio value="free" /> Free</label></RadioGroup>` | `<RadioGroup label="Plan" options={[{ value: 'free', label: 'Free' }]} />` |
| `Radio`, `RadioProps` | gone |
| `<label><Checkbox checked={on} onCheckedChange={(v) => set(v === true)} /> News</label>` | `<Checkbox label="News" checked={on} onCheckedChange={set} />`. You get `true` or `false` |
| a list of `Checkbox` with the chosen values in an array | `<CheckboxGroup label="News" options={options} value={values} onValueChange={setValues} />` |
| `<ColorPicker onChange={set} />`, `<FontPicker onChange={set} />`, `<PalettePicker onChange={set} />` | `onValueChange={set}`. They take `label`, `hint` and `error`, too |
| `<Input onChange={(event) => set(event.target.value)} />`, and the same for `Textarea` | `<Input onValueChange={set} />`. `onChange` still gives the event |

- `Field` takes a `name` and gives it to its control.
- The box of a `Checkbox` is smaller, and the area to click is as large as before.
- The forms of `@openprim/forms-react` use these controls. A choice from a list is no longer a `<select>` of the browser: a test finds it with `getByRole('combobox')`, opens it with a click, and picks `getByRole('option')`.
