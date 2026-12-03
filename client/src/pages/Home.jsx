import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { Confirm, Status } from '../components.jsx';

// Exams in file order, under their group's heading; each group sits where its first exam is.
function groups(exams) {
  const byName = new Map();
  for (const exam of exams) {
    const key = exam.group ?? `\0${exam.id}`; // ungrouped exams stand alone
    if (!byName.has(key)) byName.set(key, { name: exam.group, exams: [] });
    byName.get(key).exams.push(exam);
  }
  return [...byName.values()];
}

export default function Home() {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(null); // start waiting on "discard current test?"

  useEffect(() => {
    let live = true;
    Promise.all([api.get('/exams'), api.get('/attempts/active')]).then(
      ([exams, active]) => live && setData({ exams, active }),
      (err) => live && setError(err),
    );
    return () => { live = false; };
  }, []);

  async function start(request) {
    setBusy(true);
    try {
      const attempt = await api.post('/attempts', request);
      navigate(`/test/${attempt.id}`);
    } catch (err) {
      setError(err);
      setPending(null);
      setBusy(false);
    }
  }

  function submit(e, examId) {
    e.preventDefault();
    const request = { examId };
    if (data.active) setPending(request);
    else start(request);
  }

  const active = data?.active;
  return (
    <>
      <h1>Choose an exam</h1>
      <Status loading={!data && !error} error={error} />
      {active && (
        <section className="panel resume">
          <div>
            <strong>{active.examTitle}</strong> is still in progress
            <div className="muted">{active.results.filter((r) => r !== null).length} of {active.total} answered</div>
          </div>
          <Link className="button primary" to={`/test/${active.id}`}>Resume test</Link>
        </section>
      )}
      {data && groups(data.exams).map(({ name, exams }) => (
        <section key={name ?? exams[0].id} className="exam-group" aria-label={name}>
          {name && <h2 className="group-title">{name}</h2>}
          <ul className="list">
            {exams.map((exam) => (
              <li key={exam.id} className="exam">
                <div>
                  <h3>
                    {exam.title}
                    {exam.notice && <> <span className="notice">{exam.notice}</span></>}
                  </h3>
                  <p className="muted">
                    {exam.description} · {exam.questionCount} {exam.questionCount === 1 ? 'question' : 'questions'}
                  </p>
                </div>
                <form className="row" onSubmit={(e) => submit(e, exam.id)}>
                  <button className={active ? '' : 'primary'} disabled={busy}>Start test</button>
                </form>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {pending && (
        <Confirm title="Discard your current test?" action="Discard and start" danger busy={busy}
          onConfirm={() => start(pending)} onCancel={() => setPending(null)}>
          {active.examTitle} is unfinished. It will not be added to your history.
        </Confirm>
      )}
    </>
  );
}
