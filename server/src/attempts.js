import { randomInt } from 'node:crypto';
import { Router } from 'express';
import { transaction } from './db.js';
import { HttpError } from './httpError.js';
import { questionType } from './questionRepository.js';

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const LETTERS = 'ABCDEF';
// A standalone capital A-F, so "Chọn A", "loại B, D" and "A/B" match but "D4" and "Bài" don't.
const LETTER = /(?<![\p{L}\p{M}\p{N}_])[A-F](?![\p{L}\p{M}\p{N}_])/gu;

// Rewrites option letters in every string of an explanation; sources are links and labels.
function relabel(value, letters) {
  if (typeof value === 'string') return value.replace(LETTER, (k) => letters.get(k) ?? k);
  if (Array.isArray(value)) return value.map((v) => relabel(v, letters));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === 'sources' ? v : relabel(v, letters)]));
  }
  return value;
}

// Puts the options in a random order and letters them A, B, C… again in that order, rewriting
// the explanations' references to the old letters to match. letterRefs: false marks
// explanations that never name an option, where "A" is just a word and is left alone.
function shuffleOptions(q) {
  const options = shuffle(q.options);
  const letters = new Map(options.map((o, i) => [o.key, LETTERS[i]]));
  if (![...letters.keys()].every((k) => /^[A-F]$/.test(k))) return { ...q, options };
  const fix = q.letterRefs === false ? (v) => v : (v) => relabel(v, letters);
  return {
    ...q,
    options: options.map(({ key, text, isCorrect, matchChoice, ...notes }) => ({
      key: letters.get(key), text, isCorrect, matchChoice, ...fix(notes),
    })),
    ...(q.explanation !== undefined && { explanation: fix(q.explanation) }),
    ...(q.explain !== undefined && { explain: fix(q.explain) }),
  };
}

// All correct options and nothing else, or with anyCorrect a single correct one. A Yes/No
// question's answer is { key: true for Yes, false for No }, and every row must be right.
function isCorrect(selected, q) {
  if (questionType(q) === 'yesno') return q.options.every((o) => selected[o.key] === o.matchChoice);
  return q.anyCorrect
    ? selected.length === 1 && q.options.some((o) => o.isCorrect && o.key === selected[0])
    : q.options.every((o) => o.isCorrect === selected.includes(o.key));
}

// A list of distinct option keys (one for a single-answer question), or for a Yes/No
// question a Yes or No for every row and nothing else.
function isValidAnswer(selected, q) {
  const type = questionType(q);
  const keys = q.options.map((o) => o.key);
  if (type === 'yesno') {
    return selected !== null && typeof selected === 'object' && !Array.isArray(selected)
      && Object.keys(selected).length === keys.length
      && keys.every((k) => Object.hasOwn(selected, k) && typeof selected[k] === 'boolean');
  }
  return Array.isArray(selected)
    && selected.length > 0
    && new Set(selected).size === selected.length
    && selected.every((s) => keys.includes(s))
    && (type === 'multiple' || selected.length === 1);
}

// titles: exam id -> its current title. A test shows that, so a renamed exam is renamed in
// old tests too; the title saved with the test is for exams no longer in the file.
const summary = (a, titles) => ({
  id: a.id,
  examId: a.exam_id,
  examTitle: titles.get(a.exam_id) ?? a.exam_title,
  total: a.total,
  correct: a.correct_count,
  startedAt: a.started_at,
  finishedAt: a.finished_at,
});

function checkActive(attempt) {
  if (!attempt) throw new HttpError(404, 'This test no longer exists.');
  if (attempt.finished_at) throw new HttpError(409, 'This test is already finished.');
  return attempt;
}

const findAttempt = async (conn, req, lock = '') =>
  (await conn.query(`SELECT * FROM attempts WHERE id = $1 AND user_id = $2 ${lock}`,
    [req.params.id, req.user.id])).rows[0];

const questionsOf = async (conn, attemptId) =>
  (await conn.query('SELECT * FROM attempt_questions WHERE attempt_id = $1 ORDER BY position',
    [attemptId])).rows;

async function findQuestion(conn, attempt, req) {
  const { rows } = await conn.query(
    'SELECT * FROM attempt_questions WHERE attempt_id = $1 AND position = $2',
    [attempt.id, req.params.position]);
  if (!rows[0]) throw new HttpError(404, 'Question not found.');
  return rows[0];
}

const withProgress = async (conn, a, titles) => ({
  ...summary(a, titles),
  // Per question: true = correct, false = wrong, null = not submitted yet.
  results: (await questionsOf(conn, a.id)).map((r) => r.is_correct),
});

// The answer key and explanations are included once the question has been submitted, or
// when asked to reveal them (Quick learning mode), which grades and records nothing.
function questionView(row, reveal = false) {
  const { question, options, explanation, explain } = row.snapshot;
  const submitted = row.is_correct !== null;
  const open = submitted || reveal;
  return {
    position: row.position,
    type: questionType(row.snapshot),
    question,
    options: open ? options : options.map(({ key, text }) => ({ key, text })),
    selected: row.selected,
    ...(open && { explanation, explain }),
    ...(reveal && !submitted && { revealed: true }),
    ...(submitted && { isCorrect: row.is_correct }),
  };
}

export function attemptRoutes(db, questions, { adminUsername = 'admin' } = {}) {
  const router = Router();
  // An adminOnly exam is hidden from everyone else, as if it did not exist.
  const canSee = (user, exam) => !exam.adminOnly || user.username.toLowerCase() === adminUsername.toLowerCase();
  const titles = async () => new Map((await questions.listExams()).map((e) => [e.id, e.title]));

  for (const name of ['id', 'position']) {
    router.param(name, (req, res, next, value) => {
      if (!/^\d{1,9}$/.test(value)) throw new HttpError(404, 'Not found.');
      next();
    });
  }

  // Locks the attempt so answering, finishing and quitting cannot interleave.
  const onActive = (req, fn) => transaction(db, async (tx) =>
    fn(tx, checkActive(await findAttempt(tx, req, 'FOR UPDATE'))));

  router.get('/exams', async (req, res) => {
    res.json((await questions.listExams()).filter((e) => canSee(req.user, e)));
  });

  router.post('/attempts', async (req, res) => {
    const { examId, count } = req.body ?? {};
    const exam = await questions.getExam(examId);
    if (!exam || !canSee(req.user, exam)) throw new HttpError(404, 'Exam not found.');
    let ids = shuffle(await questions.listQuestionIds(examId));
    if (count !== undefined) {
      if (!Number.isInteger(count) || count < 1) throw new HttpError(400, 'Choose at least one question.');
      ids = ids.slice(0, count);
    }
    const picked = await Promise.all(ids.map(async (id) => ({
      id, question: shuffleOptions(await questions.getQuestion(examId, id)),
    })));

    const attempt = await transaction(db, async (tx) => {
      // Two simultaneous starts by one user take turns.
      await tx.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [req.user.id]);
      // An abandoned test is never logged.
      await tx.query('DELETE FROM attempts WHERE user_id = $1 AND finished_at IS NULL', [req.user.id]);
      const { rows: [row] } = await tx.query(`
        INSERT INTO attempts (user_id, exam_id, exam_title, total) VALUES ($1, $2, $3, $4) RETURNING *`,
        [req.user.id, exam.id, exam.title, picked.length]);
      await tx.query(`
        INSERT INTO attempt_questions (attempt_id, position, question_id, snapshot)
        SELECT $1, n, q->>'id', q->'question' FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS t(q, n)`,
        [row.id, JSON.stringify(picked)]);
      return withProgress(tx, row, new Map());
    });
    res.status(201).json(attempt);
  });

  router.get('/attempts/active', async (req, res) => {
    const { rows: [attempt] } = await db.query(
      'SELECT * FROM attempts WHERE user_id = $1 AND finished_at IS NULL', [req.user.id]);
    res.json(attempt ? await withProgress(db, attempt, await titles()) : null);
  });

  router.get('/attempts/:id', async (req, res) => {
    res.json(await withProgress(db, checkActive(await findAttempt(db, req)), await titles()));
  });

  router.get('/attempts/:id/questions/:position', async (req, res) => {
    res.json(questionView(await findQuestion(db, checkActive(await findAttempt(db, req)), req)));
  });

  // The answer key without answering: the question stays unanswered and can still be submitted.
  router.get('/attempts/:id/questions/:position/answer', async (req, res) => {
    res.json(questionView(await findQuestion(db, checkActive(await findAttempt(db, req)), req), true));
  });

  // Grades one question, reveals its answer and locks it.
  router.post('/attempts/:id/questions/:position/submit', async (req, res) => {
    const row = await onActive(req, async (tx, attempt) => {
      const { snapshot: q, position, is_correct: graded } = await findQuestion(tx, attempt, req);
      if (graded !== null) throw new HttpError(409, 'This question is already submitted.');
      const selected = req.body?.selected;
      if (!isValidAnswer(selected, q)) throw new HttpError(400, 'Invalid answer.');
      const { rows } = await tx.query(`
        UPDATE attempt_questions SET selected = $1, is_correct = $2
        WHERE attempt_id = $3 AND position = $4 RETURNING *`,
        [JSON.stringify(selected), isCorrect(selected, q), attempt.id, position]);
      return rows[0];
    });
    res.json(questionView(row));
  });

  router.post('/attempts/:id/finish', async (req, res) => {
    const finished = await onActive(req, async (tx, attempt) => {
      await tx.query(`
        UPDATE attempt_questions SET selected = '[]', is_correct = false
        WHERE attempt_id = $1 AND is_correct IS NULL`, [attempt.id]);
      const { rows: [row] } = await tx.query(`
        UPDATE attempts SET finished_at = now(), correct_count =
          (SELECT COUNT(*) FROM attempt_questions WHERE attempt_id = $1 AND is_correct)
        WHERE id = $1 RETURNING *`, [attempt.id]);
      return row;
    });
    res.json(summary(finished, await titles()));
  });

  router.delete('/attempts/:id', async (req, res) => {
    await onActive(req, (tx, attempt) => tx.query('DELETE FROM attempts WHERE id = $1', [attempt.id]));
    res.status(204).end();
  });

  router.get('/history', async (req, res) => {
    const { rows } = await db.query(`
      SELECT * FROM attempts WHERE user_id = $1 AND finished_at IS NOT NULL ORDER BY finished_at DESC`,
      [req.user.id]);
    const names = await titles();
    res.json(rows.map((a) => summary(a, names)));
  });

  router.get('/history/:id', async (req, res) => {
    const attempt = await findAttempt(db, req);
    if (!attempt?.finished_at) throw new HttpError(404, 'Result not found.');
    res.json({
      ...summary(attempt, await titles()),
      questions: (await questionsOf(db, attempt.id)).map((r) => ({
        ...r.snapshot,
        position: r.position,
        selected: r.selected,
        isCorrect: r.is_correct,
      })),
    });
  });

  router.get('/stats', async (req, res) => {
    const names = await titles();
    const { rows } = await db.query(`
      WITH mine AS (
        SELECT a.exam_id, a.exam_title, q.question_id, q.snapshot, q.is_correct,
               (COUNT(*) OVER w)::int AS seen,
               (COUNT(*) FILTER (WHERE NOT q.is_correct) OVER w)::int AS failed,
               ROW_NUMBER() OVER (PARTITION BY a.exam_id, q.question_id ORDER BY a.id DESC) AS recency
        FROM attempts a JOIN attempt_questions q ON q.attempt_id = a.id
        WHERE a.user_id = $1 AND a.finished_at IS NOT NULL
        WINDOW w AS (PARTITION BY a.exam_id, q.question_id)
      )
      SELECT * FROM mine WHERE recency = 1 AND failed > 0
      ORDER BY failed DESC, failed * 1.0 / seen DESC, exam_id, question_id`, [req.user.id]);
    res.json(rows.map((r) => ({
      examId: r.exam_id,
      examTitle: names.get(r.exam_id) ?? r.exam_title,
      seen: r.seen,
      failed: r.failed,
      lastCorrect: r.is_correct,
      question: r.snapshot,
    })));
  });

  return router;
}
