// The Catholic Classics shelf. Kept apart from src/lib/books.js because
// vite.config.js reads it too, to build each book's link-preview page.
import imitation from './imitationContents.json' with { type: 'json' };
import classics from './classicsContents.json' with { type: 'json' };

// Each entry spreads in its contents: chapterTitles, and parts for a book
// whose chapter numbers restart (scripts/build-imitation.mjs, build-classics.mjs).

export const BOOKS_LIBRARY = [
  {
    id: 'imitation-of-christ',
    title: 'The Imitation of Christ',
    author: 'Thomas à Kempis',
    description: 'A 15th-century devotional classic on humility, detachment from the world, and the inner life. After the Bible, it is one of the most widely read Christian books ever written.',
    totalChapters: 114,
    ...imitation,
    sourceUrl: 'https://www.gutenberg.org/ebooks/1653',
    license: 'Public domain (Benham translation, modernized English)',
  },
  {
    id: 'confessions',
    title: 'Confessions',
    author: 'St. Augustine of Hippo',
    description: "Augustine's own account of his restless youth and conversion, written as a long, searching prayer. It is one of the earliest and most influential autobiographies in Western literature.",
    totalChapters: 13,
    chapterWord: 'Book',
    ...classics.confessions,
    sourceUrl: 'https://www.gutenberg.org/ebooks/3296',
    license: 'Public domain (Pusey translation, modernized pronouns)',
  },
  {
    id: 'story-of-a-soul',
    title: 'Story of a Soul',
    author: 'St. Thérèse of Lisieux',
    description: 'The autobiography of the "Little Flower," written at her prioress\'s request in the last years of her short life, and the origin of her "Little Way" of trust and simplicity.',
    totalChapters: 11,
    ...classics['story-of-a-soul'],
    sourceUrl: 'https://www.gutenberg.org/ebooks/16772',
    license: 'Public domain (Taylor translation)',
  },
  {
    id: 'life-of-st-teresa',
    title: 'The Life of St. Teresa of Jesus',
    author: 'St. Teresa of Ávila',
    description: "The autobiography of the great Carmelite reformer and Doctor of the Church, written in obedience to her confessors. An intimate journey through conversion, mental prayer, and holy fortitude.",
    totalChapters: 40,
    ...classics['life-of-st-teresa'],
    sourceUrl: 'https://www.gutenberg.org/ebooks/8120',
    license: 'Public domain (Lewis translation)',
  },
  {
    id: 'introduction-devout-life',
    title: 'Introduction to the Devout Life',
    author: 'St. Francis de Sales',
    description: 'A 17th-century guide to holiness written for lay people living ordinary lives in the world, not monks or nuns. It is one of the most widely read handbooks of practical spirituality in the Church.',
    totalChapters: 119,
    ...classics['introduction-devout-life'],
    sourceUrl: 'https://www.ccel.org/ccel/desales/devout_life',
    license: 'Public domain (Library of Spiritual Works for English Catholics translation)',
  },
  {
    id: 'abandonment-divine-providence',
    title: 'Abandonment to Divine Providence',
    author: 'Jean-Pierre de Caussade',
    description: 'A meditation on trusting God in the "sacrament of the present moment," compiled after the author\'s death from his letters of spiritual direction. It is a cornerstone of French spiritual writing.',
    totalChapters: 38, // the 33 of the book, then the five texts of its appendix
    ...classics['abandonment-divine-providence'],
    sourceUrl: 'https://www.gutenberg.org/ebooks/52057',
    license: 'Public domain (McMahon translation)',
  },
];
