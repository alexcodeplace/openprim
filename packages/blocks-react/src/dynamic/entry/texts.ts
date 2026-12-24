/** How the list of blocks shows one. `words` are others that people look for it by. */
export interface BlockWords {
  readonly title: string
  readonly hint: string
  readonly words?: string
}

/** The words of the blocks for posts, loops and comments. */
export interface EntryBlockTexts {
  postTitle: BlockWords
  postExcerpt: BlockWords
  postFeaturedImage: BlockWords
  date: BlockWords
  postDate: BlockWords
  postModified: BlockWords
  postTerms: BlockWords
  postCategories: BlockWords
  postTags: BlockWords
  postAuthorName: BlockWords
  postAuthorBiography: BlockWords
  postAuthor: BlockWords
  postContent: BlockWords
  readMore: BlockWords
  nextPost: BlockWords
  previousPost: BlockWords
  readingTime: BlockWords
  wordCount: BlockWords
  commentsCount: BlockWords
  commentsLink: BlockWords
  commentsForm: BlockWords
  oldComments: BlockWords
  loop: BlockWords
  loopTitleExcerpt: BlockWords
  loopTitleDateExcerpt: BlockWords
  loopImageDateTitle: BlockWords
  postTemplate: BlockWords
  pagination: BlockWords
  previousPage: BlockWords
  pageNumbers: BlockWords
  nextPage: BlockWords
  noResults: BlockWords
  total: BlockWords
  archiveTitle: BlockWords
  searchTitle: BlockWords
  postTypeTitle: BlockWords
  termsLoop: BlockWords
  termTemplate: BlockWords
  termName: BlockWords
  termCount: BlockWords
  termDescription: BlockWords
  comments: BlockWords
  commentsTitle: BlockWords
  commentTemplate: BlockWords
  commentAuthor: BlockWords
  commentDate: BlockWords
  commentEditLink: BlockWords
  commentContent: BlockWords
  commentReplyLink: BlockWords
  commentsPagination: BlockWords
  previousComments: BlockWords
  commentNumbers: BlockWords
  nextComments: BlockWords

  /** The level of a title. */
  headingOf(level: number): string
  levelParagraph: string
  headingLevel: string
  /** Looks that a title or a list of posts can have. */
  largeLetters: string
  marksPost: string
  /** What is a link, and to what. */
  linkToPost: string
  linkToAuthor: string
  linkToTerm: string
  linkToWriter: string
  linkToComment: string
  linkRel: string
  linkRelHint: string
  moreText: string
  moreTextHint: string
  moreOnNewLine: string
  mostWords: string
  mostWordsHint: string
  imageFit: string
  fitCover: string
  fitContain: string
  fitFill: string
  imageSize: string
  sizeThumbnail: string
  sizeMedium: string
  sizeLarge: string
  sizeFull: string
  square: string
  overlayColor: string
  overlayGradient: string
  overlayStrength: string
  percentHint: string
  firstImage: string
  dateSource: string
  dateFixed: string
  dateOther: string
  dateAndTime: string
  dateFormat: string
  dateFormatHint: string
  taxonomy: string
  categories: string
  tags: string
  shortNameHint: string
  betweenNames: string
  prefix: string
  suffix: string
  showAuthorPicture: string
  avatarSize: string
  showBio: string
  byline: string
  partElement: string
  partElementHint: string
  direction: string
  arrow: string
  arrowNone: string
  arrowArrow: string
  arrowChevron: string
  showPostTitle: string
  labelIsLink: string
  sameTerm: string
  sameTermNone: string
  linkText: string
  titleOfPost: string
  showsWhat: string
  asRange: string
  readingSpeed: string
  /** What stands in an empty link. */
  readMoreText: string
  listSource: string
  listInherited: string
  listOwn: string
  postType: string
  posts: string
  pages: string
  orderBy: string
  newestFirst: string
  oldestFirst: string
  titleUp: string
  titleDown: string
  pinned: string
  pinnedFirst: string
  pinnedAsOthers: string
  pinnedNever: string
  pinnedOnly: string
  perPage: string
  offset: string
  offsetHint: string
  maxPages: string
  maxPagesHint: string
  withoutCurrent: string
  searchedWords: string
  /** The posts that have some terms of a taxonomy, or do not have them. */
  onlyTerms(taxonomy: string): string
  withoutTerms(taxonomy: string): string
  onlyAuthors: string
  onlyInside: string
  onlyFormats: string
  /** By the short name that the content has. */
  formats: Readonly<Record<string, string>>
  /** For an app that finds nothing. */
  numbersHint: string
  stayOnPage: string
  asList: string
  asGrid: string
  repeated: string
  showArrowWords: string
  verticalPlace: string
  placeTop: string
  placeCenter: string
  placeBottom: string
  placeStretch: string
  numbersAround: string
  nothingFound: string
  showPrefix: string
  showSearchTerm: string
  totalAll: string
  totalRange: string
  nameUp: string
  nameDown: string
  mostFirst: string
  fewestFirst: string
  mostTerms: string
  withEmpty: string
  withNested: string
  termsOfPage: string
  brackets: string
  bracketsNone: string
  bracketsRound: string
  bracketsSquare: string
  bracketsCurly: string
  bracketsAngle: string
  showCount: string
}

export const englishEntryTexts: EntryBlockTexts = {
  postTitle: { title: 'Post title', hint: 'The title of the post', words: 'heading name' },
  postExcerpt: { title: 'Excerpt', hint: 'The beginning of the post, or its summary', words: 'summary intro teaser' },
  postFeaturedImage: { title: 'Post image', hint: 'The main picture of the post', words: 'featured picture photo thumbnail' },
  date: { title: 'Date', hint: 'One date that stays the same', words: 'day calendar time' },
  postDate: { title: 'Post date', hint: 'When the post was published', words: 'published day time' },
  postModified: { title: 'Last change', hint: 'When the post was last changed', words: 'modified updated date' },
  postTerms: { title: 'Terms of the post', hint: 'Names from any list that sorts your posts', words: 'taxonomy' },
  postCategories: { title: 'Categories of the post', hint: 'Links to the categories of the post', words: 'topics terms' },
  postTags: { title: 'Tags of the post', hint: 'Links to the tags of the post', words: 'keywords terms' },
  postAuthorName: { title: 'Author name', hint: 'Who wrote the post', words: 'writer by' },
  postAuthorBiography: { title: 'About the author', hint: 'What the author says about themself', words: 'biography writer' },
  postAuthor: { title: 'Author', hint: 'Picture, name and text of the author', words: 'writer' },
  postContent: { title: 'Post content', hint: 'The whole post', words: 'text body' },
  readMore: { title: 'Link to the post', hint: 'Leads from a list to the whole post', words: 'read more button' },
  nextPost: { title: 'Next post', hint: 'A link to the post after this one', words: 'navigation newer' },
  previousPost: { title: 'Previous post', hint: 'A link to the post before this one', words: 'navigation older' },
  readingTime: { title: 'Reading time', hint: 'How long it takes to read the post', words: 'minutes duration' },
  wordCount: { title: 'Number of words', hint: 'How many words the post has', words: 'count length' },
  commentsCount: { title: 'Number of comments', hint: 'How many comments the post has', words: 'count replies' },
  commentsLink: { title: 'Link to the comments', hint: 'Leads to the comments of the post', words: 'replies' },
  commentsForm: { title: 'Comment form', hint: 'Where readers write a comment', words: 'reply respond' },
  oldComments: { title: 'Comments, old version', hint: 'All comments in the way of an older theme' },
  loop: { title: 'List of posts', hint: 'Shows posts, each in the way you design it here', words: 'query loop blog archive' },
  loopTitleExcerpt: { title: 'Posts: title and excerpt', hint: 'A list of posts to start from', words: 'query loop blog' },
  loopTitleDateExcerpt: { title: 'Posts: title, date and excerpt', hint: 'A list of posts to start from', words: 'query loop blog' },
  loopImageDateTitle: { title: 'Posts: image, date and title', hint: 'A list of posts to start from', words: 'query loop blog grid' },
  postTemplate: { title: 'Design of each post', hint: 'What stands in it is shown for every post', words: 'template repeat item' },
  pagination: { title: 'Pages of the list', hint: 'Links to more posts', words: 'pagination previous next' },
  previousPage: { title: 'Previous page', hint: 'A link to the page before', words: 'back newer' },
  pageNumbers: { title: 'Page numbers', hint: 'Links to single pages', words: 'pagination' },
  nextPage: { title: 'Next page', hint: 'A link to the page after', words: 'forward older' },
  noResults: { title: 'When nothing is found', hint: 'Shown when the list has no posts', words: 'empty no results' },
  total: { title: 'Number of posts', hint: 'How many posts the list has', words: 'count total results' },
  archiveTitle: { title: 'Title of an archive', hint: 'Says which category, tag or month the page shows', words: 'heading' },
  searchTitle: { title: 'Title of a search', hint: 'Says what somebody searched for', words: 'heading results' },
  postTypeTitle: { title: 'Name of the kind of posts', hint: 'Such as the name of all your projects', words: 'heading label type' },
  termsLoop: { title: 'List of categories', hint: 'Shows categories, tags or other terms, each in the way you design it here', words: 'terms query taxonomy' },
  termTemplate: { title: 'Design of each term', hint: 'What stands in it is shown for every category or tag', words: 'template repeat item' },
  termName: { title: 'Name of the term', hint: 'The name of a category or a tag', words: 'heading title' },
  termCount: { title: 'Posts of the term', hint: 'How many posts a category or a tag has', words: 'number' },
  termDescription: { title: 'About the term', hint: 'What is written about a category or a tag', words: 'description text' },
  comments: { title: 'Comments', hint: 'The comments of the post, with a form to write one', words: 'replies discussion' },
  commentsTitle: { title: 'Title of the comments', hint: 'Says how many comments there are', words: 'heading' },
  commentTemplate: { title: 'Design of each comment', hint: 'What stands in it is shown for every comment', words: 'template repeat item' },
  commentAuthor: { title: 'Comment author', hint: 'Who wrote the comment', words: 'name writer' },
  commentDate: { title: 'Comment date', hint: 'When the comment was written', words: 'time day' },
  commentEditLink: { title: 'Link to edit the comment', hint: 'Seen only by people who may change it', words: 'change' },
  commentContent: { title: 'Comment text', hint: 'What the comment says', words: 'content body' },
  commentReplyLink: { title: 'Link to reply', hint: 'Starts an answer to the comment', words: 'respond answer' },
  commentsPagination: { title: 'Pages of the comments', hint: 'Links to more comments', words: 'pagination previous next' },
  previousComments: { title: 'Previous comments', hint: 'A link to the comments before', words: 'back page' },
  commentNumbers: { title: 'Numbers of the pages', hint: 'Links to single pages of comments', words: 'pagination' },
  nextComments: { title: 'Next comments', hint: 'A link to the comments after', words: 'forward page' },

  headingOf: (level) => `Heading ${level}`,
  levelParagraph: 'Paragraph',
  headingLevel: 'Level of the heading',
  largeLetters: 'Large letters',
  marksPost: 'Mark the post under the mouse',
  linkToPost: 'Link to the post',
  linkToAuthor: 'Link to the posts of the author',
  linkToTerm: 'Link to the posts of the term',
  linkToWriter: 'Link to the page of the writer',
  linkToComment: 'Link to the comment',
  linkRel: 'Relation of the link',
  linkRelHint: 'For search engines, such as nofollow.',
  moreText: 'Words of the link',
  moreTextHint: 'Without words there is no link behind the excerpt.',
  moreOnNewLine: 'Link on a line of its own',
  mostWords: 'Most words',
  mostWordsHint: 'From 10 to 100.',
  imageFit: 'How the picture fits',
  fitCover: 'Fills the space',
  fitContain: 'Whole picture',
  fitFill: 'Stretched',
  imageSize: 'Size of the file',
  sizeThumbnail: 'Thumbnail',
  sizeMedium: 'Medium',
  sizeLarge: 'Large',
  sizeFull: 'Full size',
  square: 'Square',
  overlayColor: 'Color over the picture',
  overlayGradient: 'Gradient over the picture',
  overlayStrength: 'Strength of the color',
  percentHint: 'From 0 to 100. With 0, the page shows only the picture.',
  firstImage: 'Use the first picture of the post when it has none',
  dateSource: 'Which date',
  dateFixed: 'A fixed date',
  dateOther: 'From another source',
  dateAndTime: 'Date and time',
  dateFormat: 'How it is written',
  dateFormatHint: 'In letters as PHP knows them, such as j F Y. Without them it is written as everywhere on your site.',
  taxonomy: 'Which terms',
  categories: 'Categories',
  tags: 'Tags',
  shortNameHint: 'The short name that your site knows it by.',
  betweenNames: 'Between the names',
  prefix: 'Before the names',
  suffix: 'After the names',
  showAuthorPicture: 'Show the picture',
  avatarSize: 'Size of the picture in pixels',
  showBio: 'Show the text about the author',
  byline: 'Words above the name',
  partElement: 'HTML element',
  partElementHint: 'Tells screen readers and search engines what this part is.',
  direction: 'Leads to',
  arrow: 'Arrow',
  arrowNone: 'None',
  arrowArrow: 'Arrow',
  arrowChevron: 'Chevron',
  showPostTitle: 'Show the title of the post',
  labelIsLink: 'The words are part of the link',
  sameTerm: 'Only posts that share',
  sameTermNone: 'Nothing, any post',
  linkText: 'Words of the link',
  titleOfPost: 'Title of the post',
  showsWhat: 'What it shows',
  asRange: 'As a range, such as 3 to 4 minutes',
  readingSpeed: 'Words in a minute',
  readMoreText: 'Read more',
  listSource: 'Which posts',
  listInherited: 'Those of the page it stands on',
  listOwn: 'Those you choose here',
  postType: 'Kind of content',
  posts: 'Posts',
  pages: 'Pages',
  orderBy: 'Order',
  newestFirst: 'Newest first',
  oldestFirst: 'Oldest first',
  titleUp: 'Title from A to Z',
  titleDown: 'Title from Z to A',
  pinned: 'Pinned posts',
  pinnedFirst: 'First',
  pinnedAsOthers: 'Like all others',
  pinnedNever: 'Leave out',
  pinnedOnly: 'Only these',
  perPage: 'Posts on a page',
  offset: 'Leave out the first',
  offsetHint: 'How many posts at the start of the list are not shown.',
  maxPages: 'Most pages',
  maxPagesHint: '0 is for all of them.',
  withoutCurrent: 'Leave out the post it stands in',
  searchedWords: 'Only posts with these words',
  onlyTerms: (taxonomy) => `${taxonomy}: only these`,
  withoutTerms: (taxonomy) => `${taxonomy}: not these`,
  onlyAuthors: 'Only by these authors',
  onlyInside: 'Only pages inside of these',
  onlyFormats: 'Only these formats',
  formats: {
    standard: 'Standard', aside: 'Aside', audio: 'Sound', chat: 'Chat', gallery: 'Gallery', image: 'Picture', link: 'Link', quote: 'Quote', status: 'Status', video: 'Film',
  },
  numbersHint: 'The numbers that your site knows them by, with a comma between them.',
  stayOnPage: 'Change pages without loading the whole page again',
  asList: 'As a list',
  asGrid: 'As a grid',
  repeated: 'You design it once, and see it with the first one. The page shows it for each.',
  showArrowWords: 'Show words beside the arrow',
  verticalPlace: 'Vertical alignment',
  placeTop: 'Top',
  placeCenter: 'Center',
  placeBottom: 'Bottom',
  placeStretch: 'Stretched',
  numbersAround: 'Numbers on each side of the open page',
  nothingFound: 'Say what to do when nothing is found.',
  showPrefix: 'Say what kind of archive it is',
  showSearchTerm: 'Show the words of the search',
  totalAll: 'How many posts there are',
  totalRange: 'Which of them are on the page',
  nameUp: 'Name from A to Z',
  nameDown: 'Name from Z to A',
  mostFirst: 'Most posts first',
  fewestFirst: 'Fewest posts first',
  mostTerms: 'Most terms',
  withEmpty: 'Show terms without posts, too',
  withNested: 'Show terms inside of others, too',
  termsOfPage: 'Only those that belong to the page it stands on',
  brackets: 'Brackets',
  bracketsNone: 'None',
  bracketsRound: '(3)',
  bracketsSquare: '[3]',
  bracketsCurly: '{3}',
  bracketsAngle: '<3>',
  showCount: 'Show how many there are',
}
