import '@testing-library/jest-dom/vitest'
import 'vitest'

declare module 'vitest' {
  interface Assertion<T = any> {
    toHaveNoViolations(): T
  }

  interface AsymmetricMatchersContaining {
    toHaveNoViolations(): void
  }
}
