/* How light a color is, to know whether dark or light words can be read on it. */

export type Rgb = readonly [red: number, green: number, blue: number]

export const asHex = (color: Rgb): string => `#${color.map((part) => Math.round(part).toString(16).padStart(2, '0')).join('')}`

/** The share of light in it, from 0 to 1, as WCAG counts it. */
export function lightness(color: Rgb): number {
  const [red, green, blue] = color.map((part) => {
    const share = part / 255
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

/** Above this, black words have more contrast than white ones. */
export const isLight = (color: Rgb): boolean => lightness(color) > 0.179

/** What a canvas shows after `draw`, as one color. `null` where there is no canvas, or the picture is from a site that does not allow it. */
function seen(draw: (context: CanvasRenderingContext2D, size: number) => void): Rgb | null {
  const size = 16
  try {
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) return null
    draw(context, size)
    const { data } = context.getImageData(0, 0, size, size)
    let [red, green, blue, alpha] = [0, 0, 0, 0]
    for (let at = 0; at < data.length; at += 4) {
      const share = data[at + 3]! / 255
      red += data[at]! * share
      green += data[at + 1]! * share
      blue += data[at + 2]! * share
      alpha += share
    }
    return alpha > 0 ? [red / alpha, green / alpha, blue / alpha] : null
  } catch {
    return null
  }
}

/** A color as CSS writes it. `null` for what is none, such as a variable. */
export function readColor(css: string): Rgb | null {
  const hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(css)
  if (hex) return [hex[1]!, hex[2]!, hex[3]!].map((part) => Number.parseInt(part, 16)) as [number, number, number]
  if (typeof CSS === 'undefined' || !CSS.supports('color', css) || css.includes('var(')) return null
  return seen((context, size) => {
    context.fillStyle = css
    context.fillRect(0, 0, size, size)
  })
}

/** The color that a picture has on the whole. */
export function colorOfPicture(url: string, signal: AbortSignal): Promise<Rgb | null> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(null)
    const picture = new Image()
    signal.addEventListener('abort', () => {
      picture.src = ''
      resolve(null)
    }, { once: true })
    // Without this, a picture from another site can be shown, but not read.
    picture.crossOrigin = 'anonymous'
    picture.onload = () => resolve(seen((context, size) => context.drawImage(picture, 0, 0, size, size)))
    picture.onerror = () => resolve(null)
    picture.src = url
  })
}
