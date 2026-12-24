import {
  commentAuthorName, commentContent, commentDate, commentEditLink, commentReplyLink, comments, commentsPagination, commentsPaginationNext,
  commentsPaginationNumbers, commentsPaginationPrevious, commentsTitle, commentTemplate, postAuthor, postAuthorBiography, postAuthorName,
  postComments, postCommentsCount, postCommentsForm, postCommentsLink, postContent, postDate, postExcerpt, postFeaturedImage,
  postNavigationLink, postTemplate, postTerms, postTimeToRead, postTitle, query, queryNoResults, queryPagination, queryPaginationNext,
  queryPaginationNumbers, queryPaginationPrevious, queryTitle, queryTotal, readMore, termCount, termDescription, termName, termsQuery,
  termTemplate,
} from '@openprim/blocks/dynamic'
import type { BlockType } from '@openprim/blocks'
import type { ComponentType } from 'react'
import type { BlockChoice, EditorBlock } from '../../types'
import {
  AboutAuthorIcon, AuthorIcon, CommentIcon, CommentsIcon, ContentIcon, CountIcon, DateIcon, EditIcon, ExcerptIcon, FolderIcon, FormIcon, LoopIcon,
  NextIcon, NothingIcon, NumbersIcon, PagesIcon, PictureIcon, PreviousIcon, ReadMoreIcon, ReplyIcon, SearchTitleIcon, TemplateIcon, TermsIcon,
  TimeIcon, TitleIcon,
} from './icons'
import { allComments, commentPages, commentPieces, dateOf, isDateOf, loopOf, newLoops, nothingFound, queryPages, termLoop, termPieces } from './loops'
import {
  authorNameSettings, authorSettings, commentAuthorSettings, commentDateSettings, commentEditSettings, commentsPaginationSettings,
  commentsSettings, commentsTitleSettings, contentSettings, dateSettings, excerptSettings, imageSettings, levelToolbar, loopSettings,
  modifiedDate, neighbourSettings, numbersSettings, paginationSettings, queryTitleSettings, readMoreSettings, templateSettings,
  templateToolbar, termCountSettings, termNameSettings, termNameToolbar, termsLoopSettings, termsSettings, timeSettings, titleSettings,
  totalSettings,
} from './settings'
import { englishEntryTexts, type BlockWords, type EntryBlockTexts } from './texts'
import { boxed, contentTurns, countTurns, excerptTurns, linkTurns, oldCommentsTurns } from './turns'
import { neighbourView, numbersView, pageLinkView, previewView } from './views'

export type { BlockWords, EntryBlockTexts } from './texts'

const choice = (key: string, words: BlockWords, icon: ComponentType, more: Partial<BlockChoice> = {}): BlockChoice => ({ key, ...words, icon, ...more })

type More = Omit<Partial<EditorBlock>, 'type' | 'choices'>

/** The page needs an answer of the app for all of them, so without `previewBlock` they are not offered. */
const needs = ['previewBlock'] as const

/** A block that the app draws. */
const shown = (type: BlockType, choices: EditorBlock['choices'], more: More = {}): EditorBlock => (
  { type, choices, needs, View: previewView(type.name), turnsInto: boxed, ...more }
)

/** A block whose texts or children are edited here. */
const edited = (type: BlockType, choices: EditorBlock['choices'], more: More = {}): EditorBlock => ({ type, choices, needs, ...more })

export interface EntryBlockOptions {
  /** The editor is for templates, not for posts. Then the content of the post can stand anywhere, and not only in a loop. */
  readonly isTemplate?: boolean
}

/** Without a loop around it, it would be the post that somebody writes in. */
const contentInLoop: BlockType = { ...postContent, ancestors: [query.name] }

/** The blocks for posts, lists of posts and terms, and comments. `texts` has your own words for them. */
export function entryBlocks(texts: Partial<EntryBlockTexts> = {}, { isTemplate = false }: EntryBlockOptions = {}): EditorBlock[] {
  const words: EntryBlockTexts = { ...englishEntryTexts, ...texts }
  const { nothingFound: hint } = words
  const label = (title: string, placeholder = title) => ({ label: { title, placeholder, plain: true } })
  return [
    shown(postTitle, [choice('post-title', words.postTitle, TitleIcon)], {
      styles: [{ name: 'text-display', title: words.largeLetters }],
      Toolbar: levelToolbar(words),
      Settings: titleSettings(words),
    }),
    shown(postExcerpt, [choice('post-excerpt', words.postExcerpt, ExcerptIcon)], { Settings: excerptSettings(words), turnsInto: excerptTurns }),
    shown(postFeaturedImage, [choice('post-featured-image', words.postFeaturedImage, PictureIcon)], { Settings: imageSettings(words) }),
    shown(postDate, [
      // The time when it is chosen.
      { ...choice('date', words.date, DateIcon), get values() { return { datetime: new Date().toISOString() } } },
      choice('post-date', words.postDate, DateIcon, { values: dateOf('date'), matches: isDateOf('date') }),
      choice('post-modified', words.postModified, DateIcon, { values: modifiedDate, matches: isDateOf('modified') }),
    ], { Settings: dateSettings(words) }),
    shown(postTerms, [
      choice('post-terms', words.postTerms, TermsIcon),
      choice('post-categories', words.postCategories, FolderIcon, { values: { term: 'category' } }),
      choice('post-tags', words.postTags, TermsIcon, { values: { term: 'post_tag' } }),
    ], { Settings: termsSettings(words) }),
    shown(postAuthorName, [choice('post-author-name', words.postAuthorName, AuthorIcon)], { Settings: authorNameSettings(words) }),
    shown(postAuthorBiography, [choice('post-author-biography', words.postAuthorBiography, AboutAuthorIcon)]),
    shown(postAuthor, [choice('post-author', words.postAuthor, AboutAuthorIcon)], { isOffered: false, Settings: authorSettings(words) }),
    shown(isTemplate ? postContent : contentInLoop, [choice('post-content', words.postContent, ContentIcon)], { Settings: contentSettings(words), turnsInto: contentTurns }),
    edited(readMore, [choice('read-more', words.readMore, ReadMoreIcon)], {
      fields: { content: { title: words.linkText, placeholder: words.readMoreText, noLinks: true } },
      Settings: readMoreSettings(words),
      turnsInto: boxed,
    }),
    edited(postNavigationLink, [
      choice('next-post', words.nextPost, NextIcon),
      choice('previous-post', words.previousPost, PreviousIcon, { values: { type: 'previous' } }),
    ], {
      fields: { label: { title: words.linkText, noLinks: true } },
      View: neighbourView(words),
      Settings: neighbourSettings(words),
      turnsInto: boxed,
    }),
    shown(postTimeToRead, [
      choice('reading-time', words.readingTime, TimeIcon),
      choice('word-count', words.wordCount, CountIcon, { values: { displayMode: 'words' } }),
    ], { Settings: timeSettings(words) }),
    shown(postCommentsCount, [choice('post-comments-count', words.commentsCount, CommentIcon)], { turnsInto: countTurns }),
    shown(postCommentsLink, [choice('post-comments-link', words.commentsLink, CommentIcon)], { turnsInto: linkTurns }),
    shown(postCommentsForm, [choice('post-comments-form', words.commentsForm, FormIcon)]),
    shown(postComments, [choice('post-comments', words.oldComments, CommentsIcon)], { isOffered: false, turnsInto: oldCommentsTurns }),

    edited(query, [
      choice('query', words.loop, LoopIcon, { children: loopOf(hint, 'title', 'date') }),
      choice('query-title-excerpt', words.loopTitleExcerpt, LoopIcon, { children: loopOf(hint, 'title', 'excerpt') }),
      choice('query-title-date-excerpt', words.loopTitleDateExcerpt, LoopIcon, { children: loopOf(hint, 'title', 'date', 'excerpt') }),
      choice('query-image-date-title', words.loopImageDateTitle, LoopIcon, { children: loopOf(hint, 'image', 'date', 'title') }),
    ], { Settings: loopSettings(words), turnsInto: boxed, extensions: [newLoops] }),
    edited(postTemplate, [choice('post-template', words.postTemplate, TemplateIcon, { children: loopOf(hint, 'title', 'date')[0]!.children })], {
      styles: [{ name: 'hover-together', title: words.marksPost }],
      Toolbar: templateToolbar(words),
      Settings: templateSettings((all) => all.postTemplate.title)(words),
    }),
    edited(queryPagination, [choice('query-pagination', words.pagination, PagesIcon, { children: queryPages() })], { Settings: paginationSettings(words) }),
    edited(queryPaginationPrevious, [choice('query-pagination-previous', words.previousPage, PreviousIcon)], {
      fields: label(words.linkText, words.previousPage.title),
      View: pageLinkView('previous'),
    }),
    edited(queryPaginationNumbers, [choice('query-pagination-numbers', words.pageNumbers, NumbersIcon)], {
      View: numbersView(words.pageNumbers.title),
      Settings: numbersSettings(words),
    }),
    edited(queryPaginationNext, [choice('query-pagination-next', words.nextPage, NextIcon)], {
      fields: label(words.linkText, words.nextPage.title),
      View: pageLinkView('next'),
    }),
    edited(queryNoResults, [choice('query-no-results', words.noResults, NothingIcon, { children: nothingFound(hint) })]),
    shown(queryTotal, [choice('query-total', words.total, CountIcon)], { Settings: totalSettings(words) }),
    shown(queryTitle, [
      choice('query-title', words.archiveTitle, FolderIcon, { values: { type: 'archive' } }),
      choice('query-title-search', words.searchTitle, SearchTitleIcon, { values: { type: 'search' } }),
      choice('query-title-post-type', words.postTypeTitle, TitleIcon, { values: { type: 'post-type' } }),
    ], { styles: [{ name: 'text-display', title: words.largeLetters }], Toolbar: levelToolbar(words), Settings: queryTitleSettings(words) }),

    edited(termsQuery, [choice('terms-query', words.termsLoop, LoopIcon, { children: termLoop() })], { Settings: termsLoopSettings(words), turnsInto: boxed }),
    edited(termTemplate, [choice('term-template', words.termTemplate, TemplateIcon, { children: termPieces() })], {
      Toolbar: templateToolbar(words),
      Settings: templateSettings((all) => all.termTemplate.title)(words),
    }),
    shown(termName, [choice('term-name', words.termName, TermsIcon)], { Toolbar: termNameToolbar(words), Settings: termNameSettings(words) }),
    shown(termCount, [choice('term-count', words.termCount, CountIcon)], { Settings: termCountSettings(words) }),
    shown(termDescription, [choice('term-description', words.termDescription, ExcerptIcon)]),

    edited(comments, [choice('comments', words.comments, CommentsIcon, { children: allComments() })], { Settings: commentsSettings(words), turnsInto: boxed }),
    shown(commentsTitle, [choice('comments-title', words.commentsTitle, TitleIcon)], { Toolbar: levelToolbar(words), Settings: commentsTitleSettings(words) }),
    edited(commentTemplate, [choice('comment-template', words.commentTemplate, TemplateIcon, { children: commentPieces() })], {
      Settings: templateSettings((all) => all.commentTemplate.title)(words),
    }),
    shown(commentAuthorName, [choice('comment-author-name', words.commentAuthor, AuthorIcon)], { Settings: commentAuthorSettings(words) }),
    shown(commentDate, [choice('comment-date', words.commentDate, DateIcon)], { Settings: commentDateSettings(words) }),
    shown(commentEditLink, [choice('comment-edit-link', words.commentEditLink, EditIcon)], { Settings: commentEditSettings(words) }),
    shown(commentContent, [choice('comment-content', words.commentContent, CommentIcon)]),
    shown(commentReplyLink, [choice('comment-reply-link', words.commentReplyLink, ReplyIcon)]),
    edited(commentsPagination, [choice('comments-pagination', words.commentsPagination, PagesIcon, { children: commentPages() })], {
      Settings: commentsPaginationSettings(words),
    }),
    edited(commentsPaginationPrevious, [choice('comments-pagination-previous', words.previousComments, PreviousIcon)], {
      fields: label(words.linkText, words.previousComments.title),
      View: pageLinkView('previous'),
    }),
    edited(commentsPaginationNumbers, [choice('comments-pagination-numbers', words.commentNumbers, NumbersIcon)], { View: numbersView(words.commentNumbers.title) }),
    edited(commentsPaginationNext, [choice('comments-pagination-next', words.nextComments, NextIcon)], {
      fields: label(words.linkText, words.nextComments.title),
      View: pageLinkView('next'),
    }),
  ]
}
