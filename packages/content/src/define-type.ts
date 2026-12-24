import type { ContentFeature, ContentTypeCapabilities, ContentTypeDefinition, ContentTypeLabels } from './registry.js'

/** A content type in its short form. Everything else of a ContentTypeDefinition follows from it, and can be set too. */
export type ContentTypeInput = Partial<Omit<ContentTypeDefinition, 'key' | 'public' | 'labels' | 'capabilities'>> & {
  key: string
  /** One of them, such as "Article". */
  name: string
  /** More of them, such as "Articles". The name, when you leave it out. */
  plural?: string
  /** Whether visitors can open it. This has no default, because it decides who can see something. */
  public: boolean
  /** Your own words for some of the labels. The rest is in English, made from the names. */
  labels?: Partial<ContentTypeLabels>
  /** The names of the rights are `<key>.create`, `<key>.editOwn` and so on. Nobody has them until you give them. Visitors need `<key>.read`. */
  capabilities?: Partial<ContentTypeCapabilities>
}

const CAPABILITIES: readonly (keyof ContentTypeCapabilities)[] = [
  'manageType', 'migrateAll', 'manageTerms', 'create', 'read', 'readPrivate', 'readProtected', 'editOwn', 'editOthers', 'editPrivate',
  'editPublished', 'publish', 'deleteOwn', 'deleteOthers', 'deletePrivate', 'deletePublished',
]

export function completeContentType(input: ContentTypeDefinition | ContentTypeInput): ContentTypeDefinition {
  if (!('name' in input)) return input
  const { name, plural = name, labels, capabilities, ...given } = input
  const supports: readonly ContentFeature[] = given.supports ?? ['title', 'editor', 'author', 'excerpt', 'featuredImage', 'revisions']
  const queryable = given.publiclyQueryable ?? given.public
  const revisions = supports.includes('revisions')
  return {
    hierarchical: false,
    excludeFromSearch: !given.public,
    publiclyQueryable: queryable,
    showUi: true,
    showInMenu: true,
    showInNavMenus: given.public,
    showInAdminBar: true,
    supports,
    taxonomies: [],
    hasArchive: false,
    rewrite: queryable ? { slug: given.key } : false,
    queryVariable: false,
    canExport: true,
    deleteWithAuthor: false,
    rest: { base: given.key, namespace: 'content/v1', revisions, autosaves: revisions && supports.includes('editor') },
    defaultTemplateKey: 'default',
    active: true,
    ...given,
    labels: { ...labelsFor(name, plural), ...labels },
    capabilities: { ...Object.fromEntries(CAPABILITIES.map((right) => [right, `${given.key}.${right}`])) as unknown as ContentTypeCapabilities, ...capabilities },
  }
}

function labelsFor(name: string, plural: string): ContentTypeLabels {
  return {
    name: plural, singularName: name, menuName: plural, nameAdminBar: name, addNew: 'Add new', addNewItem: `Add new: ${name}`, editItem: `Edit: ${name}`,
    newItem: `New: ${name}`, viewItem: `View: ${name}`, viewItems: `View: ${plural}`, searchItems: `Search: ${plural}`, notFound: 'Nothing found',
    notFoundInTrash: 'Nothing found in the trash', parentItemColon: 'Parent:', allItems: `All: ${plural}`, archives: `Archive: ${plural}`,
    attributes: `Attributes: ${name}`, insertIntoItem: 'Insert', uploadedToThisItem: 'Uploaded here', featuredImage: 'Featured image',
    setFeaturedImage: 'Set featured image', removeFeaturedImage: 'Remove featured image', useFeaturedImage: 'Use as featured image',
    filterItemsList: 'Filter the list', filterByDate: 'Filter by date', itemsListNavigation: 'Pages of the list', itemsList: plural,
    itemPublished: `${name}: published`, itemPublishedPrivately: `${name}: published privately`, itemRevertedToDraft: `${name}: back to draft`,
    itemScheduled: `${name}: scheduled`, itemUpdated: `${name}: updated`, itemLink: `Link: ${name}`, itemLinkDescription: `A link: ${name}`,
  }
}
