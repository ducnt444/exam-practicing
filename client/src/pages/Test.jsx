import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { AnswerKey, Confirm, Explanation, letter, Rich, Status, Stem } from '../components.jsx';
import { instructions, withId } from '../questions.js';
import { useFetch } from '../useFetch.js';

export default function Test() {
  const { id } = useParams();
  const { data, error, loading } = useFetch(`/attempts/${id}`);
  if (loading || error) return <Status loading={loading} error={error} />;
  return <Runner key={id} attempt={data} />;
}

const MODE_KEY = 'learningMode';

const percent = (part, whole) => (whole ? Math.round((100 * part) / whole) : 0);

function Runner({ attempt }) {
  const navigate = useNavigate();
  const { id, total } = attempt;
  const [results, setResults] = useState(attempt.results); // true, false, or null if not submitted
  const [position, setPosition] = useState(() => {
    const first = attempt.results.indexOf(null);
    return first === -1 ? 1 : first + 1;
  });
  const [question, setQuestion] = useState(null);
  const [error, setError] = useState(null);
  const [dialog, setDialog] = useState(null); // 'quit' | 'finish'
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  // Quick learning shows each unanswered question's answer key right away, recording nothing.
  const [quick, setQuick] = useState(() => localStorage.getItem(MODE_KEY) === 'quick');

  const drafts = useRef(new Map()); // position -> choice not submitted yet
  const optionsRef = useRef(null);
  const onKey = useRef(null);
  const forward = useRef(null); // the button that goes on once a question is graded

  useEffect(() => {
    let live = true;
    setQuestion(null);
    (async () => {
      try {
        const q = await api.get(`/attempts/${id}/questions/${position}${quick ? '/answer' : ''}`);
        if (!live) return;
        const draft = drafts.current.get(position);
        const submitted = q.isCorrect !== undefined;
        setQuestion(withId(draft && !submitted ? { ...q, selected: draft } : q));
        setResults((r) => r.with(position - 1, q.isCorrect ?? null));
        setError(null);
      } catch (err) {
        if (live) setError(err);
      }
    })();
    return () => { live = false; };
  }, [id, position, retry, quick]);

  function changeMode(next) {
    setQuick(next);
    localStorage.setItem(MODE_KEY, next ? 'quick' : 'normal');
  }

  // value is Yes (true) or No (false) for a row of a Yes/No question, whose answer is { key: value }.
  function choose(key, value) {
    const { type, selected: old } = question;
    const selected = type === 'yesno' ? { ...(Array.isArray(old) ? {} : old), [key]: value }
      : type === 'single' ? [key]
        : old.includes(key) ? old.filter((s) => s !== key) : [...old, key];
    setQuestion({ ...question, selected });
    drafts.current.set(position, selected);
  }

  async function submit() {
    setBusy(true);
    try {
      const graded = await api.post(`/attempts/${id}/questions/${position}/submit`, { selected: question.selected });
      setQuestion(withId(graded));
      setResults((r) => r.with(position - 1, graded.isCorrect));
      setError(null);
    } catch (err) {
      setError(err);
    }
    setBusy(false);
  }

  async function end(action, destination) {
    setBusy(true);
    try {
      await action();
      navigate(destination, { replace: true });
    } catch (err) {
      setError(err);
      setDialog(null);
      setBusy(false);
    }
  }

  const finish = () => end(() => api.post(`/attempts/${id}/finish`), `/history/${id}`);

  const quit = () => end(() => api.del(`/attempts/${id}`), '/');

  const submitted = question?.isCorrect !== undefined;
  // A Yes/No question needs an answer on every row.
  const ready = question?.type === 'yesno'
    ? question.options.every((o) => typeof question.selected[o.key] === 'boolean')
    : question?.selected.length > 0;
  // Quick learning: the answer key of a question not answered yet.
  const revealed = question?.revealed === true;
  const shown = submitted || revealed; // the answer key is on screen
  const picking = question && !shown && question.type !== 'yesno';

  const goTo = (p) => { if (!busy && p >= 1 && p <= total) setPosition(p); };

  // Keys: 1-6 pick A-F, Enter or Space submits (then goes on),
  // Left/Right move between questions. The handler is replaced each render to see current state.
  onKey.current = (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || dialog) return;
    const target = e.target;
    if (target.closest?.('textarea, select, [contenteditable], input:not([type=radio], [type=checkbox]), .mode')) return;
    const inputs = [...(optionsRef.current?.querySelectorAll('input') ?? [])];
    const focus = (input) => input?.focus({ focusVisible: true });

    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      // Leave a Yes/No row's own Yes/No radios alone.
      if (question?.type === 'yesno' && target.type === 'radio') return;
      e.preventDefault();
      goTo(position + (e.key === 'ArrowLeft' ? -1 : 1));
    } else if (picking && !busy && /^[1-9]$/.test(e.key)) {
      const i = Number(e.key) - 1;
      if (i >= question.options.length) return;
      e.preventDefault();
      choose(question.options[i].key);
      focus(inputs[i]);
    } else if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
      // Enter or Space on a button or link does what it says.
      if (target.closest?.('button, a, summary')) return;
      // Space on a Yes/No row's radio picks Yes or No; there are no number keys for those.
      if (e.key === ' ' && question?.type === 'yesno' && target.type === 'radio') return;
      if (question && !shown) {
        // Space submits instead of ticking the focused answer: the number keys pick.
        if (e.key === ' ') e.preventDefault();
        if (!busy && ready) { e.preventDefault(); submit(); }
      } else if (shown && !busy) {
        e.preventDefault();
        if (position < total) goTo(position + 1); else setDialog('finish');
      }
    }
  };

  // Once the answer is on screen, the button that goes on gets the focus, unless the mode
  // switch has it.
  useEffect(() => {
    if (shown && !document.activeElement?.closest('.mode')) forward.current?.focus();
  }, [shown, question?.id]);

  useEffect(() => {
    const listener = (e) => onKey.current(e);
    document.addEventListener('keydown', listener);
    return () => document.removeEventListener('keydown', listener);
  }, []);

  const left = results.filter((r) => r === null).length;
  const answered = total - left;
  const correct = results.filter(Boolean).length;

  return (
    <div className="test">
      <section className="paper">
        <div className="paper-head">
          <span>{attempt.examTitle}</span>
          <span className="muted">Question {position} of {total}</span>
        </div>
        {error && (
          <div className="error row" role="alert">
            <span>{error.message}</span>
            <button onClick={() => setRetry((r) => r + 1)}>Try again</button>
          </div>
        )}
        {!question && !error && <p className="muted" role="status">Loading…</p>}
        {question && !shown && (
          <fieldset key={question.id} disabled={busy}>
            <legend><Stem text={question.question} /></legend>
            <p className="muted">{instructions[question.type]}</p>
            <div className="options" ref={optionsRef}>
              {question.type === 'yesno' ? question.options.map((o, i) => (
                <div key={o.key} className="option yesno" role="radiogroup" aria-labelledby={`row-${o.key}`}>
                  <span className="bubble" aria-hidden="true">{letter(i)}</span>
                  <span className="option-text" id={`row-${o.key}`}><Rich text={o.text} /></span>
                  <span className="choices">
                    {[['Yes', true], ['No', false]].map(([label, value]) => (
                      <label key={label} className="choice pick">
                        <input type="radio" name={`answer-${o.key}`}
                          checked={question.selected[o.key] === value} onChange={() => choose(o.key, value)} />
                        {label}
                      </label>
                    ))}
                  </span>
                </div>
              )) : question.options.map((o, i) => (
                <label key={o.key} className="option pick">
                  <input type={question.type === 'single' ? 'radio' : 'checkbox'} name="answer"
                    checked={question.selected.includes(o.key)} onChange={() => choose(o.key)} />
                  <span className={`bubble ${question.type}`} aria-hidden="true">{letter(i)}</span>
                  <span className="option-text"><Rich text={o.text} /></span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {shown && (
          <div key={question.id}>
            <h2 className="question"><Stem text={question.question} /></h2>
            <p className="muted">{instructions[question.type]}</p>
            <AnswerKey question={question} selected={submitted ? question.selected : undefined} explanation={false} />
          </div>
        )}
        <p className="sr-only" role="status">{submitted ? (question.isCorrect ? 'Correct' : 'Wrong') : ''}</p>
        <div className="row between">
          <div className="row tight">
            <button disabled={busy || position === 1} onClick={() => goTo(position - 1)}>Prev</button>
            <button disabled={busy || position === total} onClick={() => goTo(position + 1)}>Next</button>
          </div>
          {/* Submit, then the same button goes on. e.detail > 1 is the second half of a
              double-click on Submit: don't skip the result. */}
          {shown ? (
            <button ref={forward} className="primary go" disabled={busy}
              aria-label={position < total ? 'Next question' : undefined}
              onClick={(e) => {
                if (e.detail > 1) return;
                if (position < total) goTo(position + 1); else setDialog('finish');
              }}>{position < total ? <span className="arrow" aria-hidden="true">→</span> : 'Finish test'}</button>
          ) : (
            <button className="primary go" disabled={busy || !ready} onClick={submit}>Submit</button>
          )}
        </div>
        {/* Below the buttons, so Next is reachable without scrolling past a long explanation. */}
        {shown && <div key={`why-${question.id}`} className="after"><Explanation question={question} /></div>}
      </section>

      <aside className="sheet" aria-label="Answer sheet">
        <fieldset className="mode">
          <legend className="sr-only">Learning mode</legend>
          {[['Normal learning', false], ['Quick learning', true]].map(([label, value]) => (
            <label key={label}>
              <input type="radio" name="mode" checked={quick === value} disabled={busy}
                onChange={() => changeMode(value)} />
              {label}
            </label>
          ))}
        </fieldset>
        <p>
          {answered} of {total} answered ({percent(answered, total)}%)
          <br />
          {correct} of {answered} correct ({percent(correct, answered)}%)
        </p>
        <div className="sheet-grid">
          {results.map((result, i) => (
            <button key={i} className={`bubble ${result === null ? '' : result ? 'filled' : 'missed'}`}
              aria-current={position === i + 1 ? 'step' : undefined}
              aria-label={`Question ${i + 1}, ${result === null ? 'not answered' : result ? 'correct' : 'wrong'}`}
              disabled={busy} onClick={() => setPosition(i + 1)}>{i + 1}</button>
          ))}
        </div>
        <ul className="muted keys" aria-label="Keyboard shortcuts">
          <li><kbd>1</kbd>–<kbd>{Math.min(question?.options.length ?? 6, 9)}</kbd> pick an answer</li>
          <li><kbd>Enter</kbd> or <kbd>Space</kbd> submit</li>
          <li><kbd>←</kbd> <kbd>→</kbd> previous or next question</li>
        </ul>
        <button onClick={() => setDialog('finish')}>Finish test</button>
        <button className="quiet danger-text" onClick={() => setDialog('quit')}>Quit test</button>
      </aside>

      {dialog === 'finish' && (
        <Confirm title="Finish this test?" action="Finish test" busy={busy} onConfirm={finish} onCancel={() => setDialog(null)}>
          {left ? `${left} ${left === 1 ? 'question is' : 'questions are'} unanswered and will be marked wrong.`
            : 'You answered every question.'}
        </Confirm>
      )}
      {dialog === 'quit' && (
        <Confirm title="Quit this test?" action="Quit test" danger busy={busy} onConfirm={quit} onCancel={() => setDialog(null)}>
          Your answers will be deleted and nothing will be added to your history.
        </Confirm>
      )}
    </div>
  );
}
