import { markerValues } from '../../supports/index.js'
import type { Attributes, BlockType, Json } from '../../types.js'
import { loopBlock } from './loop-block.js'
import { isRecord } from './marker-block.js'

const isNothing = (value: Json | undefined): value is null | undefined => value === undefined || value === null

/** The terms that the posts have, by taxonomy. Older versions kept them right in `taxQuery`, or in lists of their own. */
function olderTerms({ categoryIds, tagIds, taxQuery }: Attributes): Attributes | null {
  if (isNothing(categoryIds) && isNothing(tagIds)) {
    const names = isRecord(taxQuery) ? Object.keys(taxQuery) : []
    const isOlder = names.length > 0 && !names.includes('include') && !names.includes('exclude')
    return isRecord(taxQuery) && isOlder && Object.values(taxQuery).every(Array.isArray) ? taxQuery : null
  }
  const lists = { category: categoryIds ?? [], post_tag: tagIds ?? [] }
  return isNothing(taxQuery) && Object.values(lists).every(Array.isArray) ? lists : null
}

function older(attributes: Attributes): Attributes | null {
  const said = attributes.query
  const terms = isRecord(said) ? olderTerms(said) : null
  if (!isRecord(said) || !terms) return null
  const include = Object.fromEntries(Object.entries(terms).filter(([, ids]) => Array.isArray(ids) && ids.length > 0))
  const others = markerValues(said, ['categoryIds', 'tagIds', 'taxQuery'])
  return { ...attributes, query: { ...others, ...(Object.keys(include).length > 0 && { taxQuery: { include } }) } }
}

/** A loop over posts. `query` says which ones, and is always written as a whole. */
export const query: BlockType = loopBlock({
  name: 'core/query',
  className: 'wp-block-query',
  defaults: {
    query: {
      perPage: null, pages: 0, offset: 0, postType: 'post', order: 'desc', orderBy: 'date', author: '', search: '', exclude: [], sticky: '', inherit: true,
      taxQuery: null, parents: [], format: [], excludeCurrent: null,
    },
    tagName: 'div',
    enhancedPagination: false,
  },
  order: ['queryId', 'query', 'tagName', 'namespace', 'enhancedPagination'],
  supports: ['align', 'anchor', 'className', 'spacing', 'layout'],
  alignments: ['wide', 'full'],
  older,
})
