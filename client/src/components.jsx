import { useEffect, useRef } from 'react';
import { hasAnswer, questionType } from './questions.js';

export function Status({ loading, error }) {
  if (error) return <p className="error" role="alert">{error.message}</p>;
  if (loading) return <p className="muted" role="status">Loading…</p>;
  return null;
}

export function Confirm({ title, children, action, danger, busy, onConfirm, onCancel }) {
  const ref = useRef(null);
  useEffect(() => { ref.current.showModal(); }, []);
  return (
    <dialog ref={ref} aria-labelledby="confirm-title" onCancel={(e) => { e.preventDefault(); if (!busy) onCancel(); }}>
      <h2 id="confirm-title">{title}</h2>
      <p>{children}</p>
      <div className="row end">
        <button onClick={onCancel} disabled={busy}>Cancel</button>
        <button className={danger ? 'danger' : 'primary'} onClick={onConfirm} disabled={busy}>{action}</button>
      </div>
    </dialog>
  );
}

export const letter = (i) => 'ABCDEF'[i];

/** Text where `backticks` mark code. */
export function Rich({ text }) {
  return String(text ?? '').split('`').map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));
}

/** A question's text, line breaks kept but blank lines dropped so it stays compact. */
export function Stem({ text }) {
  return <Rich text={String(text ?? '').replace(/\n\s*\n/g, '\n')} />;
}

/** Text where blank lines separate paragraphs. */
function Paragraphs({ text, className }) {
  return text.split(/\n{2,}/).map((p, i) => <p key={i} className={className}><Rich text={p} /></p>);
}

const yesNo = (value) => (value ? 'Yes' : 'No');

/** Read-only Yes/No rows. Marks the right answer of each row, and the user's if given. */
function YesNoKey({ question, selected }) {
  const answers = hasAnswer(selected) ? selected : null;
  return (
    <ul className="options">
      {question.options.map((o, i) => {
        const mine = answers?.[o.key];
        const state = !selected ? '' : mine === o.matchChoice ? 'right' : 'wrong';
        const note = [mine !== undefined && `your answer ${yesNo(mine)}`, `correct ${yesNo(o.matchChoice)}`]
          .filter(Boolean).join(', ');
        return (
          <li key={o.key} className={`option yesno ${state}`}>
            <span className="bubble" aria-hidden="true">{letter(i)}</span>
            <span className="option-text">
              <Rich text={o.text} />
              {o.why && <span className="why"><Rich text={o.why} /></span>}
            </span>
            <span className="choices" aria-hidden="true">
              {[true, false].map((value) => (
                <span key={yesNo(value)} className={[
                  'choice',
                  value === o.matchChoice && 'answer',
                  value === mine && (mine === o.matchChoice ? 'picked' : 'miss'),
                ].filter(Boolean).join(' ')}>{yesNo(value)}</span>
              ))}
            </span>
            <span className="sr-only">{note}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** Why the answer is right: the full explanation if there is one, else the short text. */
export function Explanation({ question }) {
  if (question.explain) return <Explain question={question} />;
  return question.explanation ? <Paragraphs text={question.explanation} className="muted" /> : null;
}

/**
 * Read-only options. Marks the answer key, and the user's picks if given.
 * explanation={false} leaves out the explanation, for pages that show it elsewhere.
 */
export function AnswerKey({ question, selected, explanation = true }) {
  const type = questionType(question);
  if (type === 'yesno') {
    return (
      <>
        <YesNoKey question={question} selected={selected} />
        {explanation && <Explanation question={question} />}
      </>
    );
  }
  return (
    <>
      <ul className="options">
        {question.options.map((o, i) => {
          const right = o.isCorrect;
          const picked = selected?.includes(o.key);
          const note = [picked && 'your answer', right && 'correct'].filter(Boolean).join(', ');
          return (
            <li key={o.key} className={`option ${right ? 'right' : picked ? 'wrong' : ''}`}>
              <span className={`bubble ${type} ${picked || (!selected && right) ? 'filled' : ''}`}>{letter(i)}</span>
              <span className="option-text">
                <Rich text={o.text} />
                {o.why && (
                  <span className="why">
                    <strong>{right ? 'Correct.' : o.close ? 'Wrong, but close.' : 'Wrong.'}</strong> <Rich text={o.why} />
                    {o.trap && <span className="trap">Common trap: {o.trap}</span>}
                  </span>
                )}
              </span>
              {note && <span className="sr-only">{note}</span>}
            </li>
          );
        })}
      </ul>
      {explanation && <Explanation question={question} />}
    </>
  );
}

const NOTE_LABELS = { disputed: 'Disputed answer.', verified: 'Checked against the official docs.', note: 'Note.' };

/** The why behind the answer: summary first, the full breakdown on demand. */
function Explain({ question }) {
  const { explanation, anyCorrect, explain: x } = question;
  const more = x.rules?.length || x.clues?.length || x.steps?.length || x.terms?.length || x.sources?.length;
  return (
    <section className="explain" aria-label="Explanation">
      {x.memo && <p className="memo"><strong>Remember:</strong> <Rich text={x.memo} /></p>}
      {explanation && <Paragraphs text={explanation} />}
      {anyCorrect && <p className="muted">Any one of the correct answers counts.</p>}
      {x.note && (
        <p className={`note ${x.note.kind}`}><strong>{NOTE_LABELS[x.note.kind] ?? NOTE_LABELS.note}</strong> <Rich text={x.note.text} /></p>
      )}
      {more > 0 && (
        <details>
          <summary>Detailed explanation{x.domain && <span className="muted"> · {x.domain}</span>}</summary>
          {x.rules?.map((r) => (
            <div key={r.name} className="rule">
              <p><span className="tag">Rule to remember</span> <strong>{r.name}</strong></p>
              <p className="slogan">“<Rich text={r.slogan} />”</p>
              {r.memo && <p><strong>Picture it:</strong> <Rich text={r.memo} /></p>}
              {r.detail && <p className="muted"><Rich text={r.detail} /></p>}
            </div>
          ))}
          {x.clues?.length > 0 && (
            <>
              <h3>Clues in the question</h3>
              <ul>
                {x.clues.map(([cue, meaning], i) => (
                  <li key={i}><strong><Rich text={cue} /></strong>{meaning && <> → <Rich text={meaning} /></>}</li>
                ))}
              </ul>
            </>
          )}
          {x.steps?.length > 0 && (
            <>
              <h3>How to work it out</h3>
              <ol>{x.steps.map((s, i) => <li key={i}><Rich text={s} /></li>)}</ol>
            </>
          )}
          {x.terms?.length > 0 && (
            <>
              <h3>Terms</h3>
              <ul>{x.terms.map(([term, meaning]) => <li key={term}><strong>{term}</strong>: <Rich text={meaning} /></li>)}</ul>
            </>
          )}
          {x.sources?.length > 0 && (
            <>
              <h3>Sources</h3>
              <ul>
                {x.sources.map(([url, label]) => (
                  <li key={url}>{/^https?:\/\//.test(url) ? <a href={url} target="_blank" rel="noopener noreferrer">{label}</a> : label}</li>
                ))}
              </ul>
            </>
          )}
        </details>
      )}
    </section>
  );
}
