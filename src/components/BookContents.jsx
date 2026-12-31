// A book's contents page: its chapters listed by title, under their parts if
// it has any. Shortcuts at the top jump between the parts.
import { useRef } from 'react';

export default function BookContents({ book, current, onOpen }) {
  const partRefs = useRef([]);
  const listed = book.parts || [{ title: 'Contents', count: book.totalChapters }];
  const parts = listed.map((part, i) => ({
    ...part,
    first: 1 + listed.slice(0, i).reduce((sum, p) => sum + p.count, 0),
  }));
  return (
    <div className="book-contents">
      {book.parts && <div className="book-contents-jump">
        {parts.map((part, i) => (
          <button
            key={part.title}
            className="filter-pill"
            onClick={() => partRefs.current[i]?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
          >
            {part.title}
          </button>
        ))}
      </div>}
      {parts.map((part, i) => (
        <section key={part.title} ref={(el) => { partRefs.current[i] = el; }}>
          <h4>{part.title}</h4>
          {part.subtitle && <p className="book-contents-subtitle">{part.subtitle}</p>}
          <ol>
            {Array.from({ length: part.count }, (_, k) => part.first + k).map((num) => (
              <li key={num}>
                <button className={num === current ? 'active' : ''} onClick={() => onOpen(num)}>
                  <span>{num - part.first + 1}</span>
                  {book.chapterTitles[num - 1]}
                </button>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}
