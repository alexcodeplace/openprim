import type { BlockType } from '../../types.js'
import { commentAuthorName } from './comment-author-name.js'
import { commentContent } from './comment-content.js'
import { commentDate } from './comment-date.js'
import { commentEditLink } from './comment-edit-link.js'
import { commentReplyLink } from './comment-reply-link.js'
import { commentTemplate } from './comment-template.js'
import { comments } from './comments.js'
import { commentsPagination } from './comments-pagination.js'
import { commentsPaginationNext } from './comments-pagination-next.js'
import { commentsPaginationNumbers } from './comments-pagination-numbers.js'
import { commentsPaginationPrevious } from './comments-pagination-previous.js'
import { commentsTitle } from './comments-title.js'
import { postAuthor } from './post-author.js'
import { postAuthorBiography } from './post-author-biography.js'
import { postAuthorName } from './post-author-name.js'
import { postComments } from './post-comments.js'
import { postCommentsCount } from './post-comments-count.js'
import { postCommentsForm } from './post-comments-form.js'
import { postCommentsLink } from './post-comments-link.js'
import { postContent } from './post-content.js'
import { postDate } from './post-date.js'
import { postExcerpt } from './post-excerpt.js'
import { postFeaturedImage } from './post-featured-image.js'
import { postNavigationLink } from './post-navigation-link.js'
import { postTemplate } from './post-template.js'
import { postTerms } from './post-terms.js'
import { postTimeToRead } from './post-time-to-read.js'
import { postTitle } from './post-title.js'
import { query } from './query.js'
import { queryNoResults } from './query-no-results.js'
import { queryPagination } from './query-pagination.js'
import { queryPaginationNext } from './query-pagination-next.js'
import { queryPaginationNumbers } from './query-pagination-numbers.js'
import { queryPaginationPrevious } from './query-pagination-previous.js'
import { queryTitle } from './query-title.js'
import { queryTotal } from './query-total.js'
import { readMore } from './read-more.js'
import { termCount } from './term-count.js'
import { termDescription } from './term-description.js'
import { termName } from './term-name.js'
import { termTemplate } from './term-template.js'
import { termsQuery } from './terms-query.js'

export {
  commentAuthorName, commentContent, commentDate, commentEditLink, commentReplyLink, commentTemplate, comments,
  commentsPagination, commentsPaginationNext, commentsPaginationNumbers, commentsPaginationPrevious, commentsTitle, postAuthor,
  postAuthorBiography, postAuthorName, postComments, postCommentsCount, postCommentsForm, postCommentsLink, postContent,
  postDate, postExcerpt, postFeaturedImage, postNavigationLink, postTemplate, postTerms, postTimeToRead, postTitle, query,
  queryNoResults, queryPagination, queryPaginationNext, queryPaginationNumbers, queryPaginationPrevious, queryTitle, queryTotal,
  readMore, termCount, termDescription, termName, termTemplate, termsQuery,
}

/** Posts, loops over posts and terms, and comments. */
export const entryTypes: readonly BlockType[] = [
  postTitle, postExcerpt, postFeaturedImage, postDate, postTerms, postAuthorName, postAuthorBiography, postAuthor, postContent,
  readMore, postNavigationLink, postTimeToRead, postCommentsCount, postCommentsLink, postCommentsForm, postComments, query,
  postTemplate, queryPagination, queryPaginationPrevious, queryPaginationNumbers, queryPaginationNext, queryNoResults,
  queryTotal, queryTitle, termsQuery, termTemplate, termName, termCount, termDescription, comments, commentsTitle,
  commentTemplate, commentAuthorName, commentDate, commentEditLink, commentContent, commentReplyLink, commentsPagination,
  commentsPaginationPrevious, commentsPaginationNumbers, commentsPaginationNext,
]
