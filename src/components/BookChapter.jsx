// One chapter of a book stored in structured form (see
// scripts/build-imitation.mjs): numbered paragraphs, headings, the "Voice of
// Christ / the Disciple" lines, and the Scripture references at the end.

const renderInline = (text) => text.split(/(\*[^*]+\*|\[\d+\])/).map((piece, i) => {
  if (/^\*[^*]+\*$/.test(piece)) return <em key={i}>{piece.slice(1, -1)}</em>;
  const ref = piece.match(/^\[(\d+)\]$/);
  return ref ? <sup key={i} className="book-ref">{ref[1]}</sup> : piece;
});

export default function BookChapter({ book, part, number, chapter }) {
  const opensPart = part && number === 1;
  const opensBook = opensPart && part === book.parts[0];
  return (
    <article className="reading-text book-chapter">
      {opensBook && (
        <header className="book-title-page">
          <h1>{book.title}</h1>
          <p>{book.author}</p>
        </header>
      )}
      {opensPart && (
        <div className="book-part-opening">
          <span>{part.title}</span>
          <p>{part.subtitle}</p>
        </div>
      )}
      <div className="book-chapter-number">Chapter {number}</div>
      <h2 className="book-chapter-title">{chapter.title}</h2>

      {chapter.blocks.map((block, i) => {
        if (block.type === 'heading') return <h3 key={i} className="book-heading">{block.text}</h3>;
        if (block.type === 'voice') return <p key={i} className="book-voice">{block.text}</p>;
        return (
          <p key={i} className={block.type === 'p' ? undefined : `book-${block.type}`}>
            {block.n && <span className="book-para-number">{block.n}</span>}
            {renderInline(block.text)}
          </p>
        );
      })}

      {chapter.refs.length > 0 && (
        <footer className="book-refs">
          <h3>References</h3>
          <ol>{chapter.refs.map((ref, i) => <li key={i}>{ref}</li>)}</ol>
        </footer>
      )}
    </article>
  );
}
