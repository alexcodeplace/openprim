import { CartValidationError, MixedCurrencyError } from './errors.js'
import type { Cart, CartAction, CartLine } from './types.js'

/** The most that the database holds for one line. */
export const MAX_QTY = 2_147_483_647

export const emptyCart = (id: string): Cart => ({ id, currency: '', lines: [], subtotal: 0n })

export function subtotalOf(lines: CartLine[]): bigint {
  return lines.reduce((sum, line) => sum + line.price.amount * BigInt(line.qty), 0n)
}

const UUID_7 = /^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i

/**
 * A UUID that begins with the time (version 7) and is later than those in the cart, so sorting by it gives the order in which the lines were
 * added. A `CartStore` of an app can have IDs of another kind, and those say nothing about the time.
 */
function nextLineId(lines: CartLine[]): string {
  const times = lines.filter(({ lineId }) => UUID_7.test(lineId)).map(({ lineId }) => Number.parseInt(lineId.slice(0, 8) + lineId.slice(9, 13), 16))
  const time = Math.max(Date.now(), ...times.map((each) => each + 1)).toString(16).padStart(12, '0')
  return `${time.slice(0, 8)}-${time.slice(8)}-7${crypto.randomUUID().slice(15)}`
}

function cloneCart(cart: Cart): Cart {
  return {
    id: cart.id,
    currency: cart.currency,
    lines: cart.lines.map((line) => ({ ...line, price: { ...line.price } })),
    subtotal: cart.subtotal,
  }
}

function assertPositiveIntegerQty(qty: number): void {
  if (!Number.isInteger(qty) || qty <= 0 || qty > MAX_QTY) {
    throw new CartValidationError('qty')
  }
}

function assertCurrencyMatch(cartCurrency: string, lineCurrency: string): void {
  if (cartCurrency !== '' && lineCurrency !== cartCurrency) {
    throw new MixedCurrencyError(cartCurrency, lineCurrency)
  }
}

export function cartReduce(state: Cart, action: CartAction): Cart {
  switch (action.type) {
    case 'addLine': {
      assertPositiveIntegerQty(action.qty)
      assertCurrencyMatch(state.currency, action.price.currency)

      const currency =
        state.lines.length === 0 ? action.price.currency : state.currency
      const vendorId = action.vendorId ?? null
      const existingIndex = state.lines.findIndex(
        (line) => line.variantId === action.variantId,
      )

      let lines: CartLine[]
      if (existingIndex >= 0) {
        assertPositiveIntegerQty(state.lines[existingIndex]!.qty + action.qty)
        lines = state.lines.map((line, index) =>
          index === existingIndex
            ? {
                ...line,
                qty: line.qty + action.qty,
                price: { ...action.price },
                vendorId,
              }
            : { ...line, price: { ...line.price } },
        )
      } else {
        lines = [
          ...state.lines.map((line) => ({ ...line, price: { ...line.price } })),
          {
            lineId: nextLineId(state.lines),
            variantId: action.variantId,
            qty: action.qty,
            price: { ...action.price },
            vendorId,
          },
        ]
      }

      return {
        id: state.id,
        currency,
        lines,
        subtotal: subtotalOf(lines),
      }
    }

    case 'setQty': {
      assertPositiveIntegerQty(action.qty)

      const lineIndex = state.lines.findIndex((line) => line.variantId === action.variantId)
      if (lineIndex < 0) {
        throw new CartValidationError('variantId')
      }

      const lines = state.lines.map((line, index) =>
        index === lineIndex ? { ...line, qty: action.qty, price: { ...line.price } } : { ...line, price: { ...line.price } },
      )

      return {
        id: state.id,
        currency: state.currency,
        lines,
        subtotal: subtotalOf(lines),
      }
    }

    case 'removeLine': {
      const lineIndex = state.lines.findIndex((line) => line.variantId === action.variantId)
      if (lineIndex < 0) {
        return cloneCart(state)
      }

      const lines = state.lines
        .filter((line) => line.variantId !== action.variantId)
        .map((line) => ({ ...line, price: { ...line.price } }))

      return {
        id: state.id,
        currency: lines.length === 0 ? '' : state.currency,
        lines,
        subtotal: subtotalOf(lines),
      }
    }

    case 'clear':
      return emptyCart(state.id)
  }
}

export function groupByVendor(
  cart: Cart,
): Array<{ vendorId: string | null; lines: CartLine[]; subtotal: bigint }> {
  const groups: Array<{ vendorId: string | null; lines: CartLine[]; subtotal: bigint }> = []
  const indexByVendor = new Map<string | null, number>()

  for (const line of cart.lines) {
    const vendorId = line.vendorId
    const existingIndex = indexByVendor.get(vendorId)
    if (existingIndex === undefined) {
      indexByVendor.set(vendorId, groups.length)
      groups.push({
        vendorId,
        lines: [{ ...line, price: { ...line.price } }],
        subtotal: line.price.amount * BigInt(line.qty),
      })
    } else {
      const group = groups[existingIndex]!
      group.lines.push({ ...line, price: { ...line.price } })
      group.subtotal += line.price.amount * BigInt(line.qty)
    }
  }

  return groups
}
