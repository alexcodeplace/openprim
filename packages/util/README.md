# Utility leaves

Import the named capability you need; the package export map and declaration files describe
its independent typed leaves. Host/provider/framework adapters remain in their owning modules.

## Rooted same-origin navigation

`@openprim/util/relative-url` exports `normalizeRelativeUrl(value)` and structural
`isRelativeUrlError`. It normalizes a rooted path, query and fragment without adopting a
caller host. Absolute or scheme-relative URLs, unsafe decoded separators, malformed encoding,
controls and unpaired Unicode surrogates are rejected with `INVALID_RELATIVE_URL`, never
input text. Input is bounded to2048 code units. Route authorization and query meaning remain
the consuming application's responsibility. This leaf does not navigate or call a provider.

## Message templates

`@openprim/util/template/text` exports `render(template, data)` for plain-text bodies and
subjects. `@openprim/util/template` exports the same renderer along with
`renderHtml(template, data)` and `escapeHtml(text)`. Both renderers read own properties of
`data` and substitute an empty string for missing values.

Use `renderHtml` with trusted HTML markup and `{{key}}` slots in ordinary HTML text, such
as `<p>Hello {{name}}</p>`. It escapes each value and preserves the template's markup.
Slots in tags, attributes, comments, special elements such as `<script>` and `<textarea>`,
template contents, SVG, or MathML
raise `HtmlTemplateContextError` before any substitution, even for a missing value. The
error exposes the code `UNSAFE_HTML_TEMPLATE_CONTEXT` and the slot's source offset.
Entity-encode literal `<` in template text.

`@openprim/mail` and `@openprim/notifications` re-export the renderers, error class, and
`isHtmlTemplateContextError`. `notify` applies the same rule to `template.html` and rejects
an invalid template before sending. For dynamic URLs or rich templates, render the HTML
with a context-aware renderer in the host and pass the rendered markup without slots.
