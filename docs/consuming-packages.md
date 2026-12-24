# Consuming OpenPrim packages

## Install from npm

Find the packages your application uses on [openprim.net](https://openprim.net/packages) and install them from the public npm registry. For example, add the [localization package](https://openprim.net/packages/i18n).

```sh
npm install @openprim/i18n
```

```ts
import { formatCurrency } from '@openprim/i18n/format'

formatCurrency('en-US', 1234.50, 'USD')
```

## Develop from source

Clone the repository, install dependencies, and build the package and its workspace dependencies.

```sh
pnpm install --frozen-lockfile
pnpm exec turbo run build --filter=@openprim/i18n...
```

Within this repository, declare packages as workspace dependencies.

```json
{
  "dependencies": {
    "@openprim/i18n": "workspace:^"
  }
}
```

## Integrate a package

Use the entry points listed in the package’s `exports` field. Select the adapter for your provider or runtime and install its peers. Your application supplies configuration, connects storage, and mounts routes.

The components need one line in the CSS file of your app. [UI primitives installation](../packages/ui-primitives/README.md)
