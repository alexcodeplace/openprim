---
"@openprim/ui-primitives": minor
---

A calendar gives back what somebody picked: with `mode="range"` the range, with `mode="multiple"` all days. The first click starts a range, the second ends it, also when it is an earlier day, and the next one starts again. Without a `value` the calendar remembers it itself, and it opens at the month of the chosen day.

| Before | After |
|---|---|
| `<Calendar selected={day} onSelect={setDay} />` | `<Calendar value={day} onValueChange={setDay} />` |
| `<Calendar mode="range" selected={range} onSelect={(day) => /* work out the range */} />` | `<Calendar mode="range" value={range} onValueChange={setRange} />` |
| `<Calendar mode="multiple" selected={days} onSelect={(day) => /* add or leave out */} />` | `<Calendar mode="multiple" value={days} onValueChange={setDays} />`. An empty list when there is none left |
