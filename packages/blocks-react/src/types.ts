import type { AnyExtension, Editor, Node as TiptapNode } from '@tiptap/core'
import type { Node as DocumentNode, ResolvedPos, Schema } from '@tiptap/pm/model'
import type { Attributes, Block, BlockContent, BlockType, Support } from '@openprim/blocks'
import type { ComponentType, ReactNode } from 'react'
import type { BlockEditorTexts } from './texts'

export type FileKind = 'image' | 'audio' | 'video' | 'file'

export interface HostFile {
  readonly url: string
  /** The id the app knows the file by. */
  readonly id?: number | string
  readonly name?: string
  readonly alt?: string
  readonly caption?: string
  readonly width?: number
  readonly height?: number
  readonly mimeType?: string
  /** The address of the page about the file, when the app has one. */
  readonly page?: string
  /** When it came to the app, as in "2026-12-24T09:30:00Z". */
  readonly date?: string
  /** The same picture in other sizes. */
  readonly sizes?: readonly HostFileSize[]
  /** Of a sound, for the list of a playlist. The length is as people read it, as in "3:05". */
  readonly artist?: string
  readonly album?: string
  readonly length?: string
}

export interface HostFileSize {
  /** WordPress has "thumbnail", "medium", "large" and "full", and themes add more. */
  readonly name: string
  readonly title: string
  readonly url: string
}

export interface HostLink {
  readonly url: string
  readonly title: string
  readonly id?: number | string
  /** What it leads to, as in "Page". */
  readonly kind?: string
}

export interface HostPattern {
  readonly key: string
  readonly title: string
  readonly content: string
  /** The number that the content names it by. A synced pattern needs one. */
  readonly id?: number
  /** All its places show the same content. The text then only says which pattern stands there. */
  readonly isSynced?: boolean
}

/** Blocks that somebody wants to use again. */
export interface NewPattern {
  readonly title: string
  readonly content: string
  readonly categories: readonly string[]
  readonly isSynced: boolean
}

/** Something that the app keeps, and that a block names. */
export type RecordKind = 'menu' | 'user' | 'page' | 'term' | 'syncedPattern' | 'pattern' | 'templatePart'

export interface HostRecord {
  /** What the content saves: the short name of a `pattern` or `templatePart`, and the number of everything else. Other ids are not shown. */
  readonly id: number | string
  readonly title: string
  /** What tells it from others with the same title, such as the name in the address of a term. */
  readonly about?: string
  /** For a `templatePart`: the short name of its theme, and its place on the page, such as "header". */
  readonly theme?: string
  readonly area?: string
}

export interface RecordQuestion {
  readonly kind: RecordKind
  readonly signal: AbortSignal
  /** For a `term`: the short name of its taxonomy, such as "category" or "post_tag". */
  readonly taxonomy?: string
  /** Only the records with these ids, for the titles of those that a block names already. Then there are no words. */
  readonly ids?: readonly (number | string)[]
}

/** What the service of an address says about it. */
export interface HostEmbed {
  /** What the service calls itself in its answer, as in "YouTube" or "Bluesky Social". The block saves it in small letters, with a hyphen for everything else. */
  readonly provider: string
  /** What the page will show. The editor puts it into a frame of its own, where it cannot reach the app. For a "photo" the service sends only an address, so make an `img` of it. An empty one is the same as no answer. */
  readonly html: string
  /** As in oEmbed: "video", "rich", "photo" or "link". For a post of a WordPress site it is "wp-embed", although that site answers "rich". */
  readonly type: string
}

/** What the editor asks the app for. A block that needs something left out here is not offered. */
export interface BlockEditorHost {
  /** Opens the library of the app. `null` when nothing was chosen. */
  chooseFiles?(kind: FileKind, options: { readonly multiple: boolean }): Promise<readonly HostFile[] | null>
  uploadFile?(file: File, options: { readonly signal: AbortSignal }): Promise<HostFile>
  /** What the app knows about a file that a block has, by its id: its page, and a picture in other sizes. `null` when it is gone. */
  findFile?(id: number | string, options: { readonly signal: AbortSignal }): Promise<HostFile | null>
  findLinks?(words: string, options: { readonly signal: AbortSignal }): Promise<readonly HostLink[]>
  /** Menus, users and so on that fit the words. Without words, the ones that people need most. Without this function, people type the number or the short name. */
  findRecords?(words: string, options: RecordQuestion): Promise<readonly HostRecord[]>
  /**
   * What the page will show for a dynamic block, as HTML that is already clean. The block comes without the settings that
   * the editor draws around the preview, such as colors and space. `around` has the blocks it stands in, the outermost
   * first and without what is in them. In a loop, such as `core/query`, the answer is about the first record.
   */
  previewBlock?(block: Block, options: { readonly signal: AbortSignal; readonly around: readonly Block[] }): Promise<string>
  /** What the page will show for an address from elsewhere. `null` when it cannot be embedded. */
  previewEmbed?(url: string, options: { readonly signal: AbortSignal }): Promise<HostEmbed | null>
  patterns?(): Promise<readonly HostPattern[]>
  /** Keeps a new pattern. The answer to a synced one needs its `id`. */
  savePattern?(pattern: NewPattern): Promise<HostPattern>
}

export interface BlockPartProps {
  /** With the defaults of the type. */
  readonly values: Attributes
  /** One undo step. `undefined` takes a value away. */
  setValues(change: { readonly [name: string]: Attributes[string] | undefined }): void
  readonly host: BlockEditorHost
  readonly readOnly: boolean
  /** For what is more than new values, such as moving an item of a list. */
  readonly editor: Editor
}

export interface BlockViewProps extends BlockPartProps {
  readonly selected: boolean
  /** Where the fields and children of the block are edited. */
  readonly content: ReactNode
  /** Where the block stands in the document. `undefined` when it is gone. */
  position(): number | undefined
}

export interface ChildSettingsProps extends BlockPartProps {
  /** The values of the block around it. */
  readonly around: Attributes
}

/** One line in the list of blocks. */
export interface BlockChoice {
  readonly key: string
  readonly title: string
  /** One sentence that says what it is for. */
  readonly hint: string
  /** Other words people look for it by. */
  readonly words?: string
  readonly icon: ComponentType
  readonly values?: Attributes
  /** Whether a block is this variant. Without it, a block is the variant that has the same `values`. */
  readonly matches?: (values: Attributes) => boolean
  /** The texts it starts with, as inline HTML. */
  readonly fields?: { readonly [name: string]: string }
  readonly children?: readonly Block[]
}

/** How one field of a block is edited. */
export interface EditorField {
  /** What it is called, as in "Caption". An empty one shows it. */
  readonly title: string
  /** Shown in an empty one instead of the title. */
  readonly placeholder?: string
  /** Enter makes two blocks of it, and Backspace at its start joins it to the text before, as in a paragraph. In other fields Enter makes a new line, and at the end goes on to what comes next. */
  readonly splits?: boolean
  /** Enter makes a new line at the end, too, and only the arrows lead out of it, as in a pull quote. */
  readonly stays?: boolean
  /** Spaces and line breaks count, as in code. Enter makes a new line, and the third one at the end leaves. */
  readonly lines?: boolean
  /** Words only, without bold, links and the like. */
  readonly plain?: boolean
  /** Words in it cannot be links, because all of it is one, as on a button or in a menu. */
  readonly noLinks?: boolean
  /** It stands behind the children, as the name under a quote. */
  readonly last?: boolean
}

export interface BlockNodeTools {
  readonly schema: Schema
  /** Inline HTML as what a node with inline content holds. */
  readInline(html: string): readonly DocumentNode[]
  writeInline(node: DocumentNode): string
}

/** The node of a block that the usual one cannot hold, such as a table. What Enter and Backspace do in it belongs to its `extensions`. */
export interface BlockNode {
  /** The node of the block, and then the ones it is made of. The editor names the first one, and gives it `values` and `origin`. */
  readonly nodes: readonly [TiptapNode, ...TiptapNode[]]
  /** What stands in the node of this block. */
  toContent(content: BlockContent, tools: BlockNodeTools): readonly DocumentNode[]
  /** What the node says now. `node.attrs.values` has the values it was made with. */
  fromNode(node: DocumentNode, tools: BlockNodeTools): BlockContent
}

/** A look that a block offers. The page draws it by the class `is-style-` with the name. */
export interface BlockStyle {
  readonly name: string
  readonly title: string
}

export interface EditorBlock {
  readonly type: BlockType
  /** Every field of the type, by name. */
  readonly fields?: { readonly [name: string]: EditorField }
  /** The first one is the block itself, the others are variants of it. */
  readonly choices: readonly [BlockChoice, ...BlockChoice[]]
  /** The looks that its menu offers beside the usual one. The type needs the support `className`. */
  readonly styles?: readonly BlockStyle[]
  /** What the app has to answer before the block can be used. */
  readonly needs?: readonly (keyof BlockEditorHost)[]
  /**
   * `false` keeps it out of the list of blocks and out of new blocks that can hold it, for one that only comes with a text, such as footnotes.
   * A function says it for the place between two blocks where a new one would go, and `$at.doc` has the whole text.
   */
  readonly isOffered?: boolean | (($at: ResolvedPos) => boolean)
  /** It is a part of the block around it, such as the title in an accordion, and cannot be moved, copied or deleted alone. */
  readonly isFixed?: boolean
  /** Only for a block that the usual node cannot hold. */
  readonly node?: BlockNode
  /** The element of a block without a `View`, as in `h2`. It is a `div` when this is left out. `values` has the defaults. */
  readonly element?: (values: Attributes) => string
  /** For a block that shows more than its fields and children. It has to show `content` when the type has fields or children. */
  readonly View?: ComponentType<BlockViewProps>
  /** The shared settings that the `View` draws on a part of its own, such as the border of a picture. The editor leaves them off the block around it. */
  readonly drawsItself?: readonly Support[]
  readonly Toolbar?: ComponentType<BlockPartProps>
  readonly Settings?: ComponentType<BlockPartProps>
  /** Settings that every block directly in this one gets, such as its width in a row. `values` and `setValues` are those of the block inside. */
  readonly ChildSettings?: ComponentType<ChildSettingsProps>
  /**
   * The blocks it can become, by name. `null` when this one cannot become that. `count` says how many blocks are selected,
   * for what only several can become. Neighbours of the same kind with the same values become one.
   */
  readonly turnsInto?: { readonly [name: string]: (block: Block, count?: number) => readonly Block[] | null }
  /**
   * What it becomes can also stand outside of what holds it, which is split there, such as a list around one of its
   * items. Without it, the block only becomes what may stand in its place.
   */
  readonly turnsOut?: boolean
  /** Keys and typing rules that only this block needs, such as Tab in a list. */
  readonly extensions?: readonly AnyExtension[]
  /** What it makes of an element that comes from another page or program. `read` gives the blocks in an element. `null` when it is not one of its kind. */
  readonly fromElement?: (element: Element, read: (parent: Element) => readonly Block[]) => BlockContent | null
  /**
   * What it makes of an address that was pasted alone into an empty line. The line is a link until the answer is there,
   * and stays one with `null`.
   */
  readonly fromAddress?: (address: string, options: { readonly host: BlockEditorHost; readonly signal: AbortSignal }) => Promise<BlockContent | null>
  /** What it makes of a file that was dropped or pasted, after the upload. */
  readonly fromFile?: (file: HostFile, kind: FileKind) => BlockContent | null
}

/** A choice of the theme, such as a color. The content saves its `slug`. */
export interface Preset {
  readonly slug: string
  readonly name: string
  /** As CSS writes it. */
  readonly value: string
}

/** What the theme of the page offers in the settings. */
export interface BlockEditorPresets {
  readonly colors?: readonly Preset[]
  readonly gradients?: readonly Preset[]
  readonly fontSizes?: readonly Preset[]
  readonly fontFamilies?: readonly Preset[]
  readonly spacing?: readonly Preset[]
  readonly shadows?: readonly Preset[]
}

export interface BlockEditorProps {
  /** The saved content. */
  value: string
  onValueChange(content: string): void
  /**
   * The first of them that is `core/paragraph` is where people write. Without one it is the first block that is made of one text.
   * The list may be a new one in every render. Other names in it build the editor again.
   */
  blocks: readonly EditorBlock[]
  host?: BlockEditorHost
  /** The colors and sizes of the theme. WordPress has some that every theme knows, and they are used without this. */
  presets?: BlockEditorPresets
  /** Your own words, for example in another language. */
  texts?: Partial<BlockEditorTexts>
  dir?: 'ltr' | 'rtl'
  readOnly?: boolean
  'aria-label': string
  'aria-describedby'?: string
  className?: string
}
