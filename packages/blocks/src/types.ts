export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }

export interface Attributes {
  readonly [name: string]: Json
}

/** One block as it stands in the content. */
export interface Block {
  /** With its namespace, as in `core/paragraph`. `null` for text between the blocks. */
  readonly name: string | null
  /** What the marker says. What only the markup says, the block type reads. */
  readonly attributes: Attributes
  /** The markup inside the block. `null` is the place of the next child. */
  readonly parts: readonly (string | null)[]
  readonly children: readonly Block[]
  /** The markers exactly as they were read. Left out on a new block, and on one with other attributes. */
  readonly open?: string
  /** Empty when the block had no end. */
  readonly close?: string
}

/** What somebody can edit in a block. */
export interface BlockContent {
  /** Every setting, wherever the content keeps it. Attributes that the type does not know are here too. */
  readonly values: Attributes
  /** The texts people write, as inline HTML, by the name of the field. */
  readonly fields: { readonly [name: string]: string }
  readonly children: readonly Block[]
}

export type BlockGroup = 'text' | 'media' | 'layout' | 'table' | 'embed' | 'dynamic'

/** Settings that many blocks share. `src/supports` reads and writes them. */
export type Support =
  | 'align'
  | 'textAlign'
  | 'anchor'
  | 'ariaLabel'
  | 'className'
  | 'color'
  | 'typography'
  | 'spacing'
  | 'border'
  | 'shadow'
  | 'dimensions'
  | 'layout'

export type Alignment = 'left' | 'center' | 'right' | 'wide' | 'full'

/** The names in `style.dimensions`. */
export type Size = 'width' | 'height' | 'minWidth' | 'minHeight' | 'aspectRatio'

/** What can have a color. */
export type Colored = 'text' | 'background' | 'gradient' | 'link'

export interface BlockType {
  readonly name: string
  readonly group: BlockGroup
  /** Values that are not written, because everybody knows them. `write` gets them, and `closeBlock` leaves them out. */
  readonly defaults: Attributes
  readonly fields: readonly string[]
  /**
   * The names of its own attributes, in the order in which WordPress writes them. The ones that many blocks share come
   * behind. Left out when a new block has the order of its values, and an old one keeps its own.
   */
  readonly order?: readonly string[]
  readonly supports: readonly Support[]
  /** What may stand in it: anything, or only these. Left out for a block without children. */
  readonly children?: 'any' | readonly string[]
  /** Where it may stand. Left out when that is anywhere. */
  readonly parents?: readonly string[]
  /** It only makes sense somewhere inside one of these, however deep. The editor offers it only there, and opens it everywhere. */
  readonly ancestors?: readonly string[]
  /** The places it can take beside others, for a type with the setting `align`. Left out when it can take all of them. */
  readonly alignments?: readonly Alignment[]
  /** The sizes it offers, for a type with the setting `dimensions`. Left out when it is the two that most types have: `minWidth` and `minHeight`. Empty when the block has settings of its own for them. */
  readonly sizes?: readonly Size[]
  /** What can have a color in it, for a type with the setting `color`. Left out when it is everything. */
  readonly colors?: readonly Colored[]
  /** The app fills this block when the page is shown. */
  readonly dynamic?: boolean
  /** `null` when the markup is not the kind this type writes. */
  read(block: Block): BlockContent | null
  /**
   * What a text from an older version says, in the values and children of today. It is asked when `read` does not lead
   * to the same block again. `null` when somebody would lose something with it.
   */
  readOlder?(block: Block): BlockContent | null
  /** `values` has the defaults. `parts` gets the line breaks next to the markers when it has none. */
  write(content: BlockContent): Pick<Block, 'attributes' | 'parts'>
}
