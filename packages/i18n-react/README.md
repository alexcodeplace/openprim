# @openprim/i18n-react

Translations and text direction in your React components.

More on the package page: [openprim.net/packages/i18n-react](https://openprim.net/packages/i18n-react)

```sh
npm install @openprim/i18n-react @openprim/i18n react
```

```tsx
import { createI18n } from '@openprim/i18n'
import { DirectionProvider, I18nProvider, LanguageSwitcher, useDirection, useT } from '@openprim/i18n-react'

const i18n = createI18n({
  locales: ['en', 'he'],
  defaultLocale: 'en',
  messages: { en: { cart: { title: 'Your cart' } }, he: { cart: { title: 'העגלה שלך' } } },
})

export function App({ locale, setLocale }: { locale: string; setLocale: (locale: string) => void }) {
  return (
    <I18nProvider i18n={i18n} locale={locale}>
      <DirectionProvider>
        <nav aria-label="Language">
          <LanguageSwitcher locales={i18n.locales} onValueChange={setLocale} />
        </nav>
        <Cart />
      </DirectionProvider>
    </I18nProvider>
  )
}

function Cart() {
  const t = useT('cart')
  return <h1 dir={useDirection()}>{t('title')}</h1>
}
```

Keep the current locale in your app and pass it to `I18nProvider`. When it changes, set `lang` and `dir` on the `<html>` element too. If you use Zustand, `@openprim/i18n-react/store` keeps the locale in a store.
