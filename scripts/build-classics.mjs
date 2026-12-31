// Builds the Catholic Classics (all but The Imitation of Christ, which has
// build-imitation.mjs) from their public-domain source texts into structured
// chapters: titles, headings, numbered paragraphs, verse and footnotes.
// The wording is the translators' own, except Confessions, whose Thou/hath
// English is modernized by modernize-confessions.mjs.
//
//   Confessions                     gutenberg.org/ebooks/3296  (Pusey)
//   Story of a Soul                 gutenberg.org/ebooks/16772 (Taylor)
//   The Life of St. Teresa of Jesus gutenberg.org/ebooks/8120  (Lewis)
//   Introduction to the Devout Life ccel.org/ccel/desales/devout_life
//   Abandonment to Divine Providence gutenberg.org/ebooks/52057 (McMahon)
//
// Run with: node scripts/build-classics.mjs
// Sources:  scripts/src_tmp/books/*.txt (gitignored; re-download from above)
// Output:   src/data/books/<id>/<chapter>.json
//             { title, summary?, blocks: [{ type, n?, text }], refs: [string] }
//             type: 'p' | 'heading' | 'voice' | 'verse' | 'prelude' | 'break'
//             text may hold *emphasis* and [1] pointers into refs
//           src/data/classicsContents.json  { <id>: { parts?, chapterTitles } }

import { readFileSync, writeFileSync } from 'fs';
import { modernizeText } from './modernize-confessions.mjs';

const read = (file) => readFileSync(`scripts/src_tmp/books/${file}`, 'utf8').replace(/\r\n/g, '\n');
const between = (text, from, to) => {
  const a = text.indexOf(from);
  const b = text.indexOf(to, a + from.length);
  if (a === -1 || b === -1) throw new Error(`missing "${from}" or "${to}"`);
  return text.slice(a + from.length, b);
};
const flat = (t) => t.replace(/\s+/g, ' ').trim();
const paragraphs = (t) => t.split(/\n\s*\n/).filter((p) => p.trim());
const stripStop = (t) => t.replace(/\.$/, '');

const ROMAN = { i: 1, v: 5, x: 10, l: 50, c: 100 };
const roman = (r) => [...r.toLowerCase()].reduce((sum, ch, i, all) => sum + (ROMAN[ch] < (ROMAN[all[i + 1]] || 0) ? -ROMAN[ch] : ROMAN[ch]), 0);

// "_word_" becomes "*word*", keeping any footnote pointer outside the marks.
const emphasis = (t) => t.replace(/_([^_]+)_/g, (m, inner) => inner.split(/(\[\d+\])/).filter(Boolean)
  .map((s) => (/^\[\d+\]$/.test(s) || !s.trim() ? s : `*${s}*`)).join(''));
const tidy = (t) => emphasis(flat(t)).replace(/\s*--\s*/g, '—').replace(/ \[(\d+)\]/g, '[$1]');

// Footnotes: Roman chapter numbers in Scripture references read as digits.
const SCRIPTURE = 'Gen|Exod?|Lev|Numb?|Deut|Josh|Judg|Judges|Ruth|Kings|Chron|Tob|Job|Psalm|Psalms|Ps|Prov|Eccles|Eccl|Ecclus|Cant|Wisd|Isa|Isaiah|Is|Jer|Lam|Ezek|Dan|Hos|Joel|Jonah|Mic|Hab|Zech|Mal|Macc?|Matt|Mark|Luke|John|Acts|Rom|Cor|Gal|Eph|Ephes|Phil|Philipp|Coloss|Col|Thess|Tim|Titus|Heb|James|Jas|Pet|Jude|Apoc|Rev|Sam|Galat|Ezech|Isaias|Os|Sap|Paralip|Hosea|Amos|Peter';
const CHAPTER_VERSE = new RegExp(`\\b(${SCRIPTURE})(\\.?) ([ivxlc]+)\\.? (?=\\d)`, 'g');
const CHAPTER_ONLY = new RegExp(`\\b(${SCRIPTURE})(\\.?) ([ivxlc]+)\\.$`);
const note = (t) => tidy(t)
  .replace(/^I (?=Kings)/, '1 ')
  .replace(CHAPTER_VERSE, (m, book, dot, r) => `${book}${dot} ${roman(r)}:`)
  .replace(CHAPTER_ONLY, (m, book, dot, r) => `${book}${dot} ${roman(r)}.`)
  .replace(/^([ivxlc]+)\. (?=\d+\.$)/, (m, r) => `${roman(r)}:`)
  .replace(/(:\d+\.?[,;] (?:and )?)([ivxlc]+)\. (?=\d)/g, (m, before, r) => `${before}${roman(r)}:`)
  .replace(/\b(ch|chap)\. ([ivxlc]+)\b(\.?)(?=( \d| p\.| vol\.)?)/gi, (m, ch, r, dot, next, at, all) => `${ch}. ${roman(r)}${next ? ',' : at + m.length === all.length ? dot : ''}`);

// Lines of verse, kept as lines; stanzas in a row become one block.
const verse = (raw, line = tidy) => ({ type: 'verse', text: raw.split('\n').filter((l) => l.trim()).map((l) => line(l)).join('\n') });
const joinStanzas = (blocks) => blocks.reduce((all, b) => {
  if (b.type === 'verse' && all.at(-1)?.type === 'verse') all.at(-1).text += `\n\n${b.text}`;
  else all.push(b);
  return all;
}, []);

// Numbers a chapter's pointers and notes 1, 2, 3... and checks they pair up.
function chapter(where, { title, summary, blocks, notes = [] }) {
  const refs = [];
  const seen = new Map();
  const numbered = blocks.map((b) => ({
    ...b,
    text: b.text?.replace(/\[(\d+)\]/g, (m, n) => {
      if (!seen.has(n)) {
        const found = notes.find(([id]) => id === n);
        if (!found) throw new Error(`${where}: no note for [${n}] in "${b.text.slice(0, 60)}"`);
        refs.push(note(found[1]));
        seen.set(n, refs.length);
      }
      return `[${seen.get(n)}]`;
    }),
  }));
  for (const [id, text] of notes) if (!seen.has(id)) console.log(`  ${where}: note ${id} has no pointer: ${flat(text).slice(0, 70)}`);
  return { title, ...(summary && { summary }), blocks: numbered, refs };
}

// ---------------------------------------------------------------------------

// The Book headings and titles are the edition's; it gives none to the
// thirteen Books themselves, so these short ones are ours.
function confessions() {
  const titles = [
    'Infancy and boyhood', 'The theft of the pears', 'A student in Carthage', 'The death of a friend',
    'From Carthage to Rome and Milan', 'Searching in Milan, with Monica and Alypius', 'The question of evil',
    'Conversion in the garden', 'Baptism, and the death of Monica', 'Memory and temptation', 'Time and eternity',
    'Heaven and earth', 'The days of creation, and rest in God',
  ];
  const body = between(read('confessions_augustine.txt'), '*** START OF THE PROJECT', '*** END OF THE PROJECT');
  const books = body.split(/^BOOK [IVXLC]+\s*$/m).slice(1);
  return {
    chapters: books.map((b, i) => chapter(`Confessions ${i + 1}`, {
      title: titles[i],
      blocks: joinStanzas(paragraphs(b).map((p) => {
        const plain = (t) => tidy(modernizeText(emphasis(flat(t))));
        if (/GRATIAS TIBI DOMINE/.test(p)) return { type: 'voice', text: 'Gratias tibi, Domine' };
        const lines = p.trim().split('\n');
        // The prose runs to about 70 characters a line, so short lines are verse.
        const isVerse = (lines.length > 1 && lines.slice(0, -1).every((l) => l.length < 56)) || /This Trojan prince/.test(p);
        return isVerse ? verse(p, plain) : { type: 'p', text: plain(p) };
      })),
    })),
  };
}

function storyOfASoul() {
  const titles = [
    'Earliest Memories', 'A Catholic Household', 'Pauline Enters the Carmel', 'First Communion and Confirmation',
    'Vocation of Thérèse', 'A Pilgrimage to Rome', 'The Little Flower Enters the Carmel', 'Profession of Soeur Thérèse',
    'The Night of the Soul', 'The New Commandment', 'A Canticle of Love',
  ];
  const text = read('story_of_a_soul.txt').replaceAll('[s]he', 'she').replace('World._[11]', 'World.[11]');
  const body = text.slice(text.indexOf('\nCHAPTER I\n'), text.indexOf('END OF THE AUTOBIOGRAPHY'));
  const parts = body.split(/^CHAPTER [IVXLC]+\b/m).slice(1);
  return {
    chapters: parts.map((part, i) => {
      const [main, endnotes = ''] = part.split(/^_{5,}\s*$/m);
      const heading = main.match(/^\s*([^\n]+)\n/);
      const same = (t) => t.normalize('NFD').replace(/[^A-Za-z]/g, '').toLowerCase();
      if (same(heading[1]) !== same(titles[i])) throw new Error(`Story of a Soul ${i + 1}: "${heading[1]}" is not "${titles[i]}"`);
      return chapter(`Story of a Soul ${i + 1}`, {
        title: titles[i],
        blocks: joinStanzas(paragraphs(main.slice(heading[0].length)).map((p) => {
          if (/^[\s.]+$/.test(p)) return { type: 'break' };
          if (/^ {4,}\S/.test(p.replace(/^\n+/, ''))) return verse(p);
          if (/^"(?:I drank deep in the cellar|Love hath so wrought)/.test(p.trim())) return verse(flat(p).replace(/(?<=[,.;]) (?=[A-Z])| (?=Since I)/g, '\n'));
          // The book sets its last plea in capitals.
          if (/^I ENTREAT THEE TO LET/.test(p)) return { type: 'p', text: '*I entreat Thee to let Thy Divine Eyes rest upon a vast number of little souls, I entreat Thee to choose, in this world, a legion of little victims of Thy Love.*' };
          return { type: 'p', text: tidy(p) };
        })),
        notes: endnotes.trim().split(/^\[(?=\d+\] )/m).filter((n) => n.trim()).map((n) => { const m = n.match(/^(\d+)\] ([\s\S]+)$/); return [m[1], m[2]]; }),
      });
    }),
  };
}

function lifeOfStTeresa() {
  const text = read('life_of_st_teresa.txt').replace(/\u00a0/g, ' ')
    .replace(/p\. 337 \[Transcriber's note:\s+(ch\. xxxvi\. § 15)\]/, '$1');
  const start = text.indexOf('\nPrologue.\n', text.indexOf('\nChapter XL.--'));
  const body = text.slice(start, text.indexOf('\nThe\nRelations or Manifestations', start));
  const [prologue, ...rest] = body.split(/^Chapter [IVXLC]+\.\s*$/m);

  // Notes follow the text, in a numbered list that starts again at 1. A
  // paragraph without a number carries on the one before it.
  const splitNotes = (ps) => {
    let last = 0;
    let at = ps.length;
    ps.some((p, i) => {
      const n = Number(p.match(/^\s*(\d+)\. /)?.[1]);
      if (n === 1 && last >= 1) { at = i; return true; }
      if (n) last = n;
      return false;
    });
    const notes = [];
    for (const p of ps.slice(at)) {
      const m = p.trim().match(/^(\d+)\. ([\s\S]+)$/);
      if (m && Number(m[1]) === notes.length + 1) notes.push([m[1], m[2]]);
      else notes.at(-1)[1] += ` ${p.trim()}`;
    }
    return { main: ps.slice(0, at).filter((p) => p.trim() !== 'NOTES'), notes };
  };

  const opening = paragraphs(prologue).slice(1);
  const prologueNote = opening.pop().trim().replace(/^1\. /, '');

  return {
    chapters: rest.map((part, i) => {
      const ps = paragraphs(part);
      const first = ps.findIndex((p) => /^\s*1\. /.test(p));
      const sentences = flat(ps.slice(0, first).join(' ')).split(/(?<!\bSt)\. /).map(stripStop);
      // Two neighbouring chapters open with the same words.
      const titled = sentences[0] === 'The Third State of Prayer' ? 2 : 1;
      const { main, notes } = splitNotes(ps.slice(first));
      const blocks = main.map((p) => {
        if (p.trim() === 'I.H.S.') return { type: 'voice', text: 'I.H.S.' };
        const m = p.trim().match(/^(\d+)\. ([\s\S]+)$/);
        return m ? { type: 'p', n: Number(m[1]), text: tidy(m[2]) } : { type: 'p', text: tidy(p) };
      });
      if (i === 0) {
        blocks.unshift({ type: 'heading', text: 'Prologue' }, ...opening.map((p) => ({ type: 'p', text: tidy(p).replace('[1]', '[900]') })), { type: 'break' });
        notes.unshift(['900', prologueNote]);
      }
      return chapter(`St Teresa ${i + 1}`, {
        title: sentences.slice(0, titled).join('. '),
        summary: sentences.length > titled ? `${sentences.slice(titled).join('. ')}.` : undefined,
        blocks,
        notes,
      });
    }),
  };
}

// "PLACE yourself" / "THE flowers": the edition's capitalised opening words.
const openingCapitals = (t) => t.replace(/^SAINT ([A-Z])([A-Z]+)/, (m, a, b) => `Saint ${a}${b.toLowerCase()}`).replace(/^("?(?:O )?)([A-Z]{2,})\b(?! [A-Z]{2})/, (m, before, word) => before + (before.endsWith('O ') ? word.toLowerCase() : word[0] + word.slice(1).toLowerCase()));

// "The First Step must be Purifying the Soul" -> "The first step must be
// purifying the soul": the edition capitalises its titles at random.
const saints = (t) => t.replace(/\bSS?\. (?=[A-Z][a-z])/g, (s) => (s === 'S. ' ? 'St. ' : 'Sts. '));
const KEEP_CAPITAL = /^(God|God's|Jesus|Christ|His|Heaven|Hell|Paradise|Church|Communion|Saints|Word)$/;
const sentenceCase = (t) => t.split(/(?<=[.:] )/).map((part) => part.split(' ')
  .map((w, i) => (i === 0 || KEEP_CAPITAL.test(w.replace(/[,.;:]$/, '')) ? w : w.toLowerCase())).join(' ')).join('')
  .replace('One Word', 'One word');

function devoutLife() {
  const text = read('introduction_devout_life.txt')
    // a paragraph split in two, and Italian accents set as loose marks
    .replace(/(devotion\s+as\s+I\s+ought;\s+I)\s+(have not loved)/, '$1 $2')
    .replace(/(Bethink\s+you,\s+then)--(?=1\. )/, '$1:\n\n')
    .replace("Tanto `e il bene ch' io aspetto Ch' ogni pena m' e diletto", "Tanto è il bene ch'io aspetto, ch'ogni pena m'è diletto");
  // Titles come from the contents page: the chapter headings break some in
  // two, leave the meditations' subjects out, and misprint a few.
  const contents = flat(between(text, '  CONTENTS.', '________'));
  const listed = contents.split(/\bPART [IVX]+\. /).slice(1);
  const subtitles = [
    "Counsels and practices suitable for the soul's guidance from the first aspiration after a devout life to a confirmed resolution to follow it",
    'Counsels on uplifting the soul to God in prayer, and the use of the Sacraments',
    'Counsels concerning the practice of virtue',
    'Needful counsels concerning some ordinary temptations',
    'Counsels and practices for renewing and confirming the soul in devotion',
  ];
  const chapterTitles = [];
  const parts = listed.map((part, i) => {
    const titles = part.slice(part.search(/ I\. /)).split(/ [IVXL]+\. (?=[A-Z])/).slice(1)
      .map((t) => t.replace(/ ?(?:\. ?){3}\d+\s*$/, '').replace('Meditation On', 'Meditation--On').replace(/--/g, ': ').trim());
    chapterTitles.push(...titles.map((t) => sentenceCase(t.replace('In Illustration', 'An illustration'))));
    return { title: `Part ${['One', 'Two', 'Three', 'Four', 'Five'][i]}`, subtitle: subtitles[i], count: titles.length };
  });

  const body = text.slice(text.indexOf('\nCHAPTER I. What true Devotion is.'), text.indexOf('\nINDEX.'));
  const HEADINGS = /^(Preparation|Considerations?|Affections and Resolutions|Conclusion|The Choice|Exercises)\.$/;
  const chapters = body.split(/^CHAPTER [IVXLC]+\. ?/m).slice(1).map((part, i) => {
    const [main, ...rest] = part.split(/^\s*_{5,}\s*$/m);
    // The heading runs on, unindented, until the first blank line.
    const heading = flat(main.slice(0, main.search(/\n\s*\n/)));
    let ps = paragraphs(main.slice(main.search(/\n\s*\n/)));
    if (/MEDITATION/.test(heading)) {
      const subject = flat(ps.shift());
      const plain = (t) => t.toLowerCase().replace(/[^a-z]/g, '').replace('open', 'upon').slice(0, 14);
      if (plain(chapterTitles[i].split(': ')[1]) !== plain(subject) && !/^Of Death|^On the Choice/.test(subject)) throw new Error(`Devout Life ${i + 1}: "${subject}"`);
    }
    const blocks = [];
    for (const raw of ps) {
      const p = flat(raw);
      if (HEADINGS.test(p)) { blocks.push({ type: 'heading', text: stripStop(p) }); continue; }
      if (p === 'No earthly travail seemeth great."') { blocks.at(-1).type = 'verse'; blocks.at(-1).text += `\n${p}`; continue; }
      // "1. Place yourself... 2. Ask Him..." run together on one line
      const items = /^1\. /.test(p) ? p.split(/(?<=[.?!]) ?(?=[2-9]\. [A-Z])/) : [p];
      for (const item of items) {
        const m = item.match(/^(\d+)\. ([\s\S]+)$/);
        const body = saints(tidy(openingCapitals(m ? m[2] : item)));
        blocks.push({ type: 'p', ...(m && { n: Number(m[1]) }), text: body });
      }
    }
    const notes = [];
    for (const p of paragraphs(rest.join('\n\n')).filter((x) => !/^\s*PART [IVX]+\./.test(x))) {
      const m = flat(p).match(/^\[(\d+)\] ;? ?(.+)$/);
      if (m) notes.push([m[1], saints(m[2])]);
      else if (notes.length) notes.at(-1)[1] += ` ${flat(p)}`;
    }
    // The edition repeats or skips a number in two of its lists.
    blocks.forEach((b, k) => { const before = blocks[k - 1]?.n; if (b.n > 1 && before && b.n !== before + 1) b.n = before + 1; });
    return chapter(`Devout Life ${i + 1}`, { title: chapterTitles[i], blocks, notes });
  });
  return { parts, chapters };
}

function abandonment() {
  const text = read('abandonment_divine_providence.txt');
  const contents = between(text, '\nCONTENTS.', '\nBook First.');
  const titlesIn = (t) => t.split(/^  [IVX]+\. /m).slice(1).map((x) => flat(x.split(/\n\s*\n\s*\n/)[0]).replace(/\s+\d+$/, ''));
  const [, one, two, three, extra] = contents.split(/BOOK FIRST\.|BOOK SECOND\.|BOOK THIRD\.|APPENDIX\./);
  const lists = [one, two, three, extra].map(titlesIn);
  const parts = [
    { title: 'Book One', subtitle: 'The nature and excellence of the virtue of holy abandonment' },
    { title: 'Book Two', subtitle: 'The divine action, and the manner in which it unceasingly works the sanctification of souls' },
    { title: 'Book Three', subtitle: 'The paternal care with which God surrounds souls wholly abandoned to Him' },
    { title: 'Appendix', subtitle: 'Methods which make the practice of abandonment easier' },
  ].map((p, i) => ({ ...p, count: lists[i].length }));
  const titles = lists.flat();

  const body = text.slice(text.indexOf('\n_CHAPTER I._'), text.indexOf('Transcriber’s Notes'));
  const [main, appendix] = body.split(/^APPENDIX\.\s*$/m);
  const [intro, ...methods] = appendix.split(/^[IV]+\.\s*$/m);

  const build = (part, i, isAppendix) => {
    const ps = paragraphs(part.split(/^Book (?:Second|Third)\.\s*$/m)[0]);
    // Indented heading, already in the contents; in the appendix, its author too.
    if (!isAppendix) ps.shift();
    else if (i < 37) ps.splice(0, 2);
    const notes = [];
    const blocks = [];
    for (const raw of ps) {
      const p = flat(raw);
      const n = p.match(/^\[(\d+)\] (.+)$/);
      if (n) { notes.push([n[1], n[2]]); continue; }
      if (/^[*\s]+$/.test(p)) { blocks.push({ type: 'break' }); continue; }
      if (/^BY [A-Z ,.]+$/.test(p)) { blocks.push({ type: 'voice', text: `By ${p.slice(3).toLowerCase().replace(/(^|[\s.])([a-z])/g, (m, a, b) => a + b.toUpperCase()).replace(/\b(De)\b/g, 'de').replace(/\bLa\b/, 'la').replace(/(?<!S\. ?J)\.$/, '')}` }); continue; }
      if (/^(Another Act|Act of|An Act of)\b/.test(p) && p.length < 60) { blocks.push({ type: 'heading', text: stripStop(p) }); continue; }
      const item = p.match(/^(\d+)(?:st|n?d|rd|th)(?: Point)?\. (.+)$/); // "1st. Let us be..."
      blocks.push(item ? { type: 'p', n: Number(item[1]), text: tidy(item[2]) } : { type: 'p', text: tidy(raw) });
    }
    if (blocks.at(-1).type === 'break') blocks.pop();
    if (i === 33) blocks.unshift({ type: 'prelude', text: tidy(intro) });
    return chapter(`Abandonment ${i + 1}`, { title: titles[i], blocks, notes });
  };
  const chapters = main.split(/^_?CHAPTER [IVXLC]+\._?\s*$/m).slice(1).map((c, i) => build(c, i, false));
  return { parts, chapters: [...chapters, ...methods.map((c, i) => build(c, 33 + i, true))] };
}

// ---------------------------------------------------------------------------

const EXPECTED = {
  confessions: [confessions, 13],
  'story-of-a-soul': [storyOfASoul, 11],
  'life-of-st-teresa': [lifeOfStTeresa, 40],
  'introduction-devout-life': [devoutLife, 119],
  'abandonment-divine-providence': [abandonment, 38],
};
const all = {};
for (const [id, [build, expected]] of Object.entries(EXPECTED)) {
  const { parts, chapters } = build();
  const listed = parts ? parts.reduce((n, p) => n + p.count, 0) : expected;
  if (chapters.length !== expected || listed !== expected) throw new Error(`${id}: ${chapters.length} chapters, ${listed} titles, expected ${expected}`);
  chapters.forEach((c, i) => {
    if (!c.title || !c.blocks.length) throw new Error(`${id} ${i + 1} is empty`);
    writeFileSync(`src/data/books/${id}/${i + 1}.json`, JSON.stringify(c));
  });
  all[id] = { ...(parts && { parts }), chapterTitles: chapters.map((c) => c.title) };
  console.log(`${id}: ${chapters.length} chapters, ${chapters.reduce((n, c) => n + c.refs.length, 0)} notes`);
}
writeFileSync('src/data/classicsContents.json', `${JSON.stringify(all, null, 1)}\n`);
