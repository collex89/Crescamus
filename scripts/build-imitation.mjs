// Builds The Imitation of Christ from the Gutenberg text (ebook 1653, Benham
// translation) into structured chapters. It has its own script, separate from
// parse-catholic-books.mjs, because the book is really four Books whose
// chapter numbers restart, with headings, "Voice of Christ/Disciple" lines,
// numbered paragraphs and Scripture footnotes that a flat string loses.
//
// It also puts the Thou/hath English into plain English, as was done for
// Confessions (see modernize-confessions.mjs). Sentences are otherwise the
// translator's own.
//
// Run with: node scripts/build-imitation.mjs
// Source:   scripts/src_tmp/books/imitation_of_christ.txt (gitignored)
// Output:   src/data/books/imitation-of-christ/<1-114>.json
//             { title, blocks: [{ type, n?, text }], refs: [string] }
//             type: 'p' | 'heading' | 'voice' | 'verse' | 'prelude'
//             text may hold *emphasis* and [1] pointers into refs
//           src/data/imitationContents.json  { parts, chapterTitles }

import { readFileSync, writeFileSync } from 'fs';

const raw = readFileSync('scripts/src_tmp/books/imitation_of_christ.txt', 'utf8').replace(/\r\n/g, '\n');

const PARTS = [
  { title: 'Book One', subtitle: 'Admonitions profitable for the spiritual life', count: 25 },
  { title: 'Book Two', subtitle: 'Admonitions concerning the inner life', count: 12 },
  { title: 'Book Three', subtitle: 'On inward consolation', count: 59 },
  { title: 'Book Four', subtitle: 'Of the Sacrament of the Altar', count: 18 },
];

// ---- plain English --------------------------------------------------------

const IRREGULAR = {
  art: 'are', wast: 'were', wert: 'were', saith: 'says', heardest: 'heard', hast: 'have', hadst: 'had', hath: 'has',
  wilt: 'will', wouldst: 'would', wouldest: 'would', shalt: 'shall', shouldst: 'should',
  shouldest: 'should', dost: 'do', didst: 'did', doth: 'does', canst: 'can', couldst: 'could',
  mayest: 'may', mightest: 'might', 'might’st': 'might', oughtest: 'ought', doest: 'do', doeth: 'does',
  builtest: 'built', broughtest: 'brought', commandedst: 'commanded', foreknewest: 'foreknew',
  gavest: 'gave', knewest: 'knew', madest: 'made', sawest: 'saw', thoughtest: 'thought',
};

// Second person verbs ("knowest"), by plain form. Superlatives ("highest")
// share the ending, so only what is listed here is changed.
const EST = `afflict bear begin behave believe bestow betake bring call charge come command commit
  comprehend confess consider dare deal deceive deign desire draw dwell endure enter fail fall fear feel fill
  find flee follow forego give hear help hide hold hurry instruct invite judge keep know lead leave lift
  live long look love make merit need offer ordain perceive plot pour put reach read receive reckon
  refresh refuse regard reject render resign reveal rule say seek seem see send serve set shake show
  shrink spare speak spend stand still stoop strive suffer take teach tend think trust turn understand
  visit vouchsafe walk wear will withdraw yield`.split(/\s+/);

// Third person verbs ("loveth") whose plain form ends in a silent e.
const SILENT_E = new Set(`abide advantage allure approve argue arise arrange ascribe attribute become
  believe cease celebrate cleave come communicate care dispute dispose deceive defile desire despise
  displease drive embrace encourage endure enkindle enlarge ensnare entangle equalise excite exercise fade
  forgive forsake give grieve hate hide impede impute incline increase invite judge leave live like lose
  love make observe obscure oppose please perceive prepare preserve presume promise pronounce propose
  provide raise receive recede refuse serve deserve behove gape hope humble overcome persuade renounce tremble rejoice require resolve rise rule shine slide smile strive suffice
  take taste vouchsafe wage continue`.split(/\s+/));
const DOUBLED = /(bb|dd|gg|mm|nn|pp|rr|tt)$/;

function ethBase(word) {
  const stem = word.slice(0, -3);
  if (stem === 'err') return 'err';
  if (SILENT_E.has(`${stem}e`)) return `${stem}e`;
  if (stem === 'fle' || stem === 'se') return `${stem}e`;
  if (stem === 'd' || stem === 'l') return `${stem}ie`;
  if (stem === 'di' || stem === 'li') return `${stem}e`;
  if (DOUBLED.test(stem)) return stem.slice(0, -1);
  if (/(compell|impell|fulfill)$/.test(stem)) return stem.slice(0, -1);
  if (/[^aeiou]i$/.test(stem)) return `${stem.slice(0, -1)}y`;
  return stem;
}
function thirdPerson(base) {
  if (/(s|sh|ch|x|z|o)$/.test(base)) return `${base}es`;
  if (/[^aeiou]y$/.test(base)) return `${base.slice(0, -1)}ies`;
  return `${base}s`;
}

const estMap = new Map();
for (const base of EST) {
  estMap.set(/e$/.test(base) ? `${base}st` : `${base}est`, base);
  if (/(put|set|begin|plot|commit)$/.test(base)) estMap.set(`${base}${base.at(-1)}est`, base);
}
// The one -y verb in the list.
estMap.set('hurriest', 'hurry');

const like = (from, to) => (from[0] !== from[0].toLowerCase() ? to[0].toUpperCase() + to.slice(1) : to);
const isEth = (w) => /^[a-z]{1,}eth$/i.test(w) && !/^(seventieth|twentieth|teeth|beneath)$/i.test(w);
const plainVerb = (w) => {
  const l = w.toLowerCase();
  if (estMap.has(l)) return estMap.get(l);
  if (isEth(l)) return l === 'doeth' ? 'do' : ethBase(l);
  return null;
};
const PAST = { knewest: 'know', gavest: 'give', madest: 'make', sawest: 'see', broughtest: 'bring', thoughtest: 'think' };

// Sentences where a word-by-word change would mislead or read badly. Applied
// to the source first; each must match, so a source change cannot pass unseen.
const BY_HAND = [
  ['Many things there are to know which profiteth', 'Many things there are to know which profit'],
  ['neither regardeth he the praises', 'nor does he regard the praises'],
  ['what profiteth knowledge without', 'what does knowledge profit without'],
  ['What profiteth it to put off', 'What does it profit to put off'],
  ['Therein findeth she', 'There she finds'],
  ['so judgeth he outwardly', 'so he judges outwardly'],
  ['neither longeth she for', 'nor does she long for'],
  ['there giveth He His blessing', 'there He gives His blessing'],
  ['methinketh thou', 'I think thou'],
  ['Madly therefore doest thou if thou trusteth', 'You act madly therefore if thou trust'],
  ['Thinketh thou to escape', 'Dost thou think to escape'],
  ['Be thou never without', 'Never be without'],
  ['cease thou not to make', 'do not cease to make'],
  ['nor do thou give thyself up', 'nor give thyself up'],
  ['But do thou set thyself', 'But set thyself'],
  ['beware thou dispute not', 'beware that thou dost not dispute'],
  ['do Thou of Thy kindness', 'of Thy kindness'],
  ['Come unto Me, sayest Thou, all', 'Come unto Me, Thou sayest, all'],
  ['neither keepest Thou Thine anger', 'neither dost Thou keep Thine anger'],
  ['cannot be aught but good', 'cannot be other than good'],
  ['beginning of thy conversation', 'beginning of thy religious life'],
  ['whose conversation is in heaven', 'whose citizenship is in heaven'],
  ['they had their conversation in this world blameless', 'they lived in this world without blame'],
  ['have our conversation in such innocency of life', 'live in such innocence of life'],
  ['His conversation must not be with', 'His way of life must not be with'],
  ['unless thou be prevented and drawn on', 'unless thou art led and drawn on'],
  ['always prevent and follow me', 'always go before me and follow me'],
  ['I prevented them with', 'I went before them with'],
  ['prevent Thou Thy servant with', 'go before Thy servant with'],
  ['Suffer me not to judge', 'Let me not judge'],
  ['suffer me not to wander', 'let me not wander'],
  ['Suffer me not to go away', 'Let me not go away'],
  ['suffer me to do with thee', 'let me do with thee'],
  ['and whither I have come', 'and where I have come'],
  ['without Thee whither shall I go', 'without Thee where shall I go'],
  ['whither I am borne by', 'where I am carried by'],
  ['well-nigh', 'almost'],
  ['Wherefore, O my Lord?', 'Why, O my Lord?'],
  ['But wherefore have I', 'But why have I'],
  ['And wherefore do', 'And why do'],
  ['Wherefore then do I', 'Why then do I'],
  ['hither and thither', 'here and there'],
  ['if thou reason seekest', 'if thou seekest reason'],
  ['greatly increaseth thy load', 'greatly increase thy load'],
  ['savoureth not nor perceiveth', 'does not savour nor perceive'],
  ['yet couldst not thou be happy', 'yet couldst thou not be happy'],
  ['a God that hidest Thyself', 'a God that hides Thyself'],
  ['be not Thou far from me', 'be not far from me'],
  ['haste Thee to help', 'make haste to help'],
  ['Withdraw not Thou Thy', 'Withdraw not Thy'],
  ['do not thou neglect', 'do not neglect'],
  ['Come ye all unto Me', 'Come unto Me, all of you'],
  ['unless thou turn thee to God', 'unless thou turn to God'],
  ['Turn thee above, turn thee below, turn thee without, turn thee within', 'Turn above, turn below, turn without, turn within'],
  ['Thou are wont', 'Thou art wont'],
  ['whither they have attained to, thither through Thy grace hope I to', 'where they have arrived, there through Thy grace I hope to'],
];

function plainEnglish(text) {
  let s = text;

  // Commands: "Know thou that" -> "Know that". "Blessed be Thou" stays.
  s = s.replace(/\b(hold|be|mind|rest|bear|cleave|wish|sit|drink|know|hear|fear|visit|enlarge|strive|take|turn|vouchsafe|delight|speak|fight|command|follow|stand|grow|have|read|seek|rejoice|come|teach|learn|watch|do) thou\b/gi, (m, verb, at) => {
    const before = s.slice(Math.max(0, at - 16), at);
    if (/^be$/i.test(verb) && /(blessed|blessed also|also) $/i.test(before)) return m;
    if (/\b(lest|if|that|though|may) $/i.test(before)) return m;
    return verb;
  });

  // Questions: "Why seekest thou rest" -> "Why do you seek rest".
  s = s.replace(/\b([a-z]+est) (thou)\b/gi, (m, verb, thou) => {
    const l = verb.toLowerCase();
    if (PAST[l]) return `${like(verb, 'did')} ${thou} ${PAST[l]}`;
    if (!estMap.has(l)) return m;
    return `${like(verb, 'do')} ${thou} ${estMap.get(l)}`;
  });

  // Negatives: "thou knowest not" -> "you do not know", "he careth not" -> "he does not care".
  s = s.replace(/\b([a-z]+est) not\b/gi, (m, verb) => {
    const l = verb.toLowerCase();
    if (l === 'darest') return 'dare not';
    return estMap.has(l) ? `do not ${estMap.get(l)}` : m;
  });
  s = s.replace(/\b([a-z]+eth) not\b/gi, (m, verb) => (isEth(verb) ? `${like(verb, 'does')} not ${verb.toLowerCase() === 'doeth' ? 'do' : ethBase(verb.toLowerCase())}` : m));

  // "if thou be" -> "if you are"
  s = s.replace(/\b(if|though|although|unless|except) (thou|ye) be\b/gi, '$1 $2 are');
  // The source sometimes pairs thou with a third person verb: "what thou desireth".
  s = s.replace(/\b(thou) ([a-z]+eth)\b/gi, (m, thou, verb) => (isEth(verb) ? `${thou} ${plainVerb(verb)}` : m));
  s = s.replace(/\b(thou) has\b/gi, '$1 have');

  // Remaining verbs
  s = s.replace(/[A-Za-z]+(?:’st)?/g, (w) => {
    const l = w.toLowerCase();
    if (Object.hasOwn(IRREGULAR, l)) return like(w, IRREGULAR[l]);
    if (estMap.has(l)) return like(w, estMap.get(l));
    if (isEth(l)) return like(w, thirdPerson(ethBase(l)));
    return w;
  });

  // Pronouns
  s = s.replace(/\b(thine)(?=(?:\[\d+\])?[*”’]?(?:[.,;:?!]|$)| are\b| for ever\b| to choose\b)/gi, (m) => like(m, 'yours'));
  s = s.replace(/\bthine\b/gi, (m) => like(m, 'your'));
  s = s.replace(/\bmine(?= (?:ears|own|eyes|infirmit|iniquit|heart|elect|hand|honour|enem))/gi, (m) => like(m, 'my'));
  s = s.replace(/\bthyself\b/gi, (m) => like(m, 'yourself'));
  s = s.replace(/\bthy\b/gi, (m) => like(m, 'your'));
  s = s.replace(/\b(thou|thee|ye)\b/gi, (m) => like(m, 'you'));

  s = s.replace(/\bcan not\b/g, 'cannot');

  // Vocabulary
  const swap = (re, to) => { s = s.replace(re, (m) => like(m, to)); };
  swap(/\blike unto\b/gi, 'like');
  swap(/\bunto\b/gi, 'to');
  swap(/\bverily\b/gi, 'truly');
  swap(/\b(?:oftentimes|ofttimes|oft-times|oft)\b/gi, 'often');
  swap(/\bperchance\b/gi, 'perhaps');
  swap(/\bnigh\b/gi, 'near');
  swap(/\bna?ought\b/gi, 'nothing');
  swap(/\baught\b/gi, 'anything');
  swap(/\bwont\b/gi, 'accustomed');
  swap(/\bfain\b/gi, 'gladly');
  swap(/\balway\b/gi, 'always');
  swap(/\bspake\b/gi, 'spoke');
  swap(/\bshew\b/gi, 'show');
  swap(/\bbetwixt\b/gi, 'between');
  swap(/’tis\b/gi, 'it is');
  swap(/\bwherefore\b/gi, 'therefore');
  swap(/\bwhosoever\b/gi, 'whoever');
  swap(/\bwhomsoever\b/gi, 'whomever');
  swap(/\bwhensoever\b/gi, 'whenever');
  swap(/\bhowsoever\b/gi, 'however');
  swap(/\b(?:wheresoever|whithersoever)\b/gi, 'wherever');
  swap(/(?<!\b(?:good|loss|trouble|things|nothing) )\bwhatsoever\b/gi, 'whatever');
  return s;
}

// ---- Scripture references ---------------------------------------------------

const ROMAN = { i: 1, v: 5, x: 10, l: 50, c: 100 };
const roman = (r) => [...r].reduce((sum, ch, i) => sum + (ROMAN[ch] < (ROMAN[r[i + 1]] || 0) ? -ROMAN[ch] : ROMAN[ch]), 0);

function cleanRef(ref) {
  return plainEnglish(ref)
    .trim().replace(/\.$/, '')
    // Ecclesiastes has twelve chapters; 18:30 is Ecclesiasticus, i.e. Sirach.
    .replace(/Ecclesiastes xviii/, 'Sirach xviii')
    .replace(/Revelations/, 'Revelation').replace(/Cant\./, 'Song of Songs')
    .replace(/Wisd\./, 'Wisdom').replace(/1 Mac\./, '1 Maccabees').replace(/\(Vulg\.?\)/, '(Vulgate)')
    .replace(/\b([ivxlc]+)\. (\d)/g, (m, r, d) => `${roman(r)}:${d}`)
    .replace(/ ([ivxlc]+)\.?$/, (m, r) => ` ${roman(r)}`)
    .replace(/(\d)\. (\d)/g, '$1, $2');
}

// ---- chapters ---------------------------------------------------------------

let body = raw.slice(raw.indexOf('\nCHAPTER I\n'), raw.indexOf('*** END OF THE PROJECT GUTENBERG EBOOK'));
for (const [from, to] of BY_HAND) {
  const re = new RegExp(from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+'), 'g');
  if (!re.test(body)) throw new Error(`BY_HAND phrase not in the source: "${from}"`);
  body = body.replace(re, to);
}

const paragraphs = (t) => t.trim().split(/\n\n+/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
const chunks = body.split(/^CHAPTER [IVXLC]+\s*$/m).slice(1).map(paragraphs);
if (chunks.length !== 114) throw new Error(`expected 114 chapters, found ${chunks.length}`);

// Each Book's title page sits after the last chapter of the Book before it.
// Book Four's also carries an exhortation, which opens its first chapter.
const preludes = {};
chunks.forEach((ps, i) => {
  const at = ps.findIndex((p) => /^THE (SECOND|THIRD|FOURTH) BOOK\b/.test(p));
  if (at === -1) return;
  const rest = ps.splice(at).slice(1);
  if (rest.length) preludes[i + 1] = rest;
});

const sentenceCase = (t) => t[0] + t.slice(1).toLowerCase().replace(/\bgod/g, 'God');
const pointers = (t, offset) => t.replace(/ ?\((\d+)\)/g, (m, n) => `[${Number(n) + offset}]`);

function blocksFrom(ps, refs, prelude) {
  const offset = refs.length;
  const blocks = [];
  for (const p of ps) {
    if (/^\(1\)/.test(p)) {
      p.split(/\(\d+\)/).slice(1).forEach((r) => refs.push(cleanRef(r)));
      continue;
    }
    if (/^A devout exhortation/.test(p)) { blocks.push({ type: 'heading', text: p }); continue; }
    if (/^The Voice of/.test(p)) { blocks.push({ type: 'voice', text: p }); continue; }
    if (/^[^a-z]+$/.test(p)) { blocks.push({ type: 'heading', text: sentenceCase(p) }); continue; }
    const numbered = p.match(/^(\d+)\. ([\s\S]*)$/);
    const text = plainEnglish(pointers((numbered ? numbered[2] : p).replace(/_([^_]+)_/g, '*$1*'), offset));
    const type = prelude ? 'prelude' : /^(Check the beginnings|Be ashamed, O Sidon)/.test(text) ? 'verse' : 'p';
    const block = { type, text };
    if (numbered) block.n = Number(numbered[1]);
    blocks.push(block);
  }
  return blocks;
}

const chapterTitles = [];
chunks.forEach((ps, i) => {
  const refs = [];
  const title = plainEnglish(ps[0]);
  const intro = preludes[i] ? blocksFrom(preludes[i], refs, true) : [];
  const blocks = blocksFrom(ps.slice(1), refs, false);
  if (blocks.some((b) => b.n)) blocks.find((b) => b.type === 'p').n ??= 1;
  chapterTitles.push(title);
  const all = [...intro, ...blocks];
  const used = [...JSON.stringify(all).matchAll(/\[(\d+)\]/g)].length;
  if (used !== refs.length) throw new Error(`chapter ${i + 1}: ${used} pointers for ${refs.length} references`);
  writeFileSync(`src/data/books/imitation-of-christ/${i + 1}.json`, JSON.stringify({ title, blocks: all, refs }));
});
writeFileSync('src/data/imitationContents.json', `${JSON.stringify({ parts: PARTS, chapterTitles }, null, 1)}\n`);
console.log(`Wrote ${chunks.length} chapters.`);
