import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { migrate, openDb } from '../src/db.js';
import { fingerprint, JsonQuestionRepository, validate } from '../src/questionRepository.js';

const fixture = fileURLToPath(new URL('./fixture.json', import.meta.url));
const bank = JSON.parse(readFileSync(fixture, 'utf8'));
const examId = bank.exams[0].id;
const key = new Map(bank.exams[0].questions.map((q) => [q.question, q]));
// Every run gets its own schema, so real data is never touched.
const schema = `test_${process.pid}_${Date.now()}`;
let server, base, db;

before(async () => {
  db = openDb({ connectionString: config.databaseUrl, options: `-c search_path=${schema}` });
  await db.query(`CREATE SCHEMA ${schema}`);
  await migrate(db);
  const app = createApp({ db, questions: new JsonQuestionRepository(fixture), signupPrefix: 'Club-', adminUsername: 'club-admin' });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});

after(async () => {
  server?.closeAllConnections();
  server?.close();
  await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await db.end();
});

function client() {
  let cookie = '';
  return async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: { cookie, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
}

async function user(username) {
  const call = client();
  assert.equal((await call('POST', '/auth/register', { username, password: 'password1' })).status, 201);
  return call;
}

test('auth: duplicate, wrong password, logout, anonymous', async () => {
  const call = await user('club-alice');
  const login = (username, password) => client()('POST', '/auth/login', { username, password });
  assert.equal((await client()('POST', '/auth/register', { username: 'CLUB-ALICE', password: 'password1' })).status, 409);
  assert.equal((await login('club-alice', 'nope')).status, 401);
  assert.equal((await login('a\u0000b', 'nope')).status, 401);
  assert.equal((await login('Club-Alice', 'password1')).status, 200);
  assert.equal((await client()('GET', '/exams')).status, 401);
  await call('POST', '/auth/logout');
  assert.equal((await call('GET', '/auth/me')).status, 401);
});

test('register: names without the signup prefix get a vague error', async () => {
  const register = (username) => client()('POST', '/auth/register', { username, password: 'password1' });
  // Even a name that breaks other rules too ('a b') gets only the vague error.
  for (const username of ['alice', 'xclub-alice', 'club-', 'a b']) {
    const res = await register(username);
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'Could not create the account.');
  }
  assert.equal((await register('CLUB-erin')).status, 201);
});

test('login is rate limited', async () => {
  const call = client();
  const tries = await Promise.all(Array.from({ length: 12 }, () =>
    call('POST', '/auth/login', { username: 'ghost', password: 'x' })));
  assert.equal(tries.filter((t) => t.status === 429).length, 2);
});

test('full test: hides answers, grades, logs, counts failures', async () => {
  const call = await user('club-bob');
  const other = await user('club-carol');
  const { body: attempt } = await call('POST', '/attempts', { examId });
  let wrong = null;
  for (let p = 1; p <= attempt.total; p++) {
    const url = `/attempts/${attempt.id}/questions/${p}`;
    const { body: q } = await call('GET', url);
    assert.deepEqual(Object.keys(q).sort(), ['options', 'position', 'question', 'selected', 'type']);
    for (const o of q.options) assert.deepEqual(Object.keys(o).sort(), ['key', 'text']);
    // Options come shuffled and lettered A, B, C… again, so match them to the file by text.
    const source = new Map(key.get(q.question).options.map((o) => [o.text, o]));
    assert.deepEqual(q.options.map((o) => o.key), [...'ABCDE'].slice(0, source.size));
    assert.deepEqual(q.options.map((o) => o.text).sort(), [...source.keys()].sort());
    const options = q.options.map((o) => ({ ...source.get(o.text), key: o.key }));
    const { type } = q;
    const correct = options.filter((o) => o.isCorrect).map((o) => o.key);
    assert.equal(type, correct.length > 1 ? 'multiple' : 'single');
    // Miss one multiple-choice question by answering it only partially.
    const partial = !wrong && type === 'multiple';
    if (partial) wrong = q.question;
    const selected = partial ? correct.slice(1) : [...correct].reverse();
    const submit = (keys, as = call) => as('POST', `${url}/submit`, { selected: keys });
    assert.equal((await submit([])).status, 400);
    assert.equal((await submit(['nope'])).status, 400);
    assert.equal((await submit(selected, other)).status, 404);
    if (type === 'single') {
      assert.equal((await submit(options.slice(0, 2).map((o) => o.key))).status, 400);
    }
    const tries = await Promise.all([submit(selected), submit(selected)]);
    assert.deepEqual(tries.map((t) => t.status).sort(), [200, 409]);
    const graded = tries.find((t) => t.status === 200).body;
    assert.equal(graded.isCorrect, !partial);
    assert.deepEqual(graded.options, options);
    assert.deepEqual((await call('GET', url)).body, graded);
    assert.equal((await other('GET', url)).status, 404);
  }
  const { results } = (await call('GET', '/attempts/active')).body;
  assert.deepEqual(results.filter((r) => !r), [false]);
  assert.ok(wrong, 'the first exam needs a multiple-choice question');
  assert.deepEqual((await call('GET', '/history')).body, []);
  const finishes = await Promise.all([1, 2].map(() => call('POST', `/attempts/${attempt.id}/finish`)));
  assert.deepEqual(finishes.map((f) => f.status).sort(), [200, 409]);
  assert.equal(finishes.find((f) => f.status === 200).body.correct, attempt.total - 1);
  assert.equal((await call('DELETE', `/attempts/${attempt.id}`)).status, 409);
  assert.equal((await call('GET', '/history')).body.length, 1);
  assert.equal((await call('GET', `/history/${attempt.id}`)).body.questions.length, attempt.total);
  assert.equal((await call('GET', '/history/abc')).status, 404);

  const stats = (await call('GET', '/stats')).body;
  assert.equal(stats.length, 1);
  assert.equal(stats[0].question.question, wrong);
  assert.deepEqual([stats[0].failed, stats[0].seen], [1, 1]);

  assert.deepEqual((await other('GET', '/history')).body, []);
  assert.deepEqual((await other('GET', '/stats')).body, []);
  assert.equal((await other('GET', `/history/${attempt.id}`)).status, 404);

  const second = (await call('POST', '/attempts', { examId })).body;
  await call('POST', `/attempts/${second.id}/finish`); // all unanswered: all failed
  const later = (await call('GET', '/stats')).body;
  assert.equal(later.length, attempt.total);
  assert.equal(later[0].question.question, wrong);
  assert.deepEqual([later[0].failed, later[0].seen], [2, 2]);
});

test('anyCorrect: one correct pick is enough; explanations wait for submit', async () => {
  const call = await user('club-frank');
  const start = async () => (await call('POST', '/attempts', { examId: 'either' })).body;
  const url = (a) => `/attempts/${a.id}/questions/1`;

  let attempt = await start();
  const before = (await call('GET', url(attempt))).body;
  assert.equal(before.type, 'single');
  assert.equal(before.explain, undefined);
  assert.equal(before.explanation, undefined);
  assert.deepEqual(Object.keys(before.options[0]).sort(), ['key', 'text']);
  const keyOf = (q, text) => q.options.find((o) => o.text === text).key;
  const same = [keyOf(before, 'Same answer'), keyOf(before, 'Same answer, reworded')];
  assert.equal((await call('POST', `${url(attempt)}/submit`, { selected: same })).status, 400);
  const after = (await call('POST', `${url(attempt)}/submit`, { selected: [same[1]] })).body;
  assert.equal(after.isCorrect, true);
  assert.equal(after.explain.memo, 'Either works.');
  assert.equal(after.options.find((o) => o.key === same[1]).why, 'Also yes.');
  // "B and D" in the file names the two correct options by their new letters.
  assert.equal(after.explanation, `${same.join(' and ')} say the same thing.`);

  attempt = await start();
  const wrongKey = keyOf((await call('GET', url(attempt))).body, 'Wrong one');
  assert.equal((await call('POST', `${url(attempt)}/submit`, { selected: [wrongKey] })).body.isCorrect, false);
});

test('quick learning: the answer key is shown without grading or recording anything', async () => {
  const call = await user('club-quinn');
  const attempt = (await call('POST', '/attempts', { examId: 'either' })).body;
  const url = `/attempts/${attempt.id}/questions/1`;

  const shown = await call('GET', `${url}/answer`);
  assert.equal(shown.status, 200);
  assert.equal(shown.body.isCorrect, undefined);
  assert.equal(shown.body.revealed, true);
  assert.equal(shown.body.explain.memo, 'Either works.');
  assert.ok(shown.body.options.some((o) => o.isCorrect));
  assert.deepEqual(shown.body.selected, []);

  // Still unanswered, so it can be submitted as usual.
  assert.equal((await call('GET', url)).body.explain, undefined);
  assert.deepEqual((await call('GET', `/attempts/${attempt.id}`)).body.results, attempt.results);
  const right = shown.body.options.find((o) => o.isCorrect).key;
  assert.equal((await call('POST', `${url}/submit`, { selected: [right] })).body.isCorrect, true);
  // Once submitted, it shows the graded answer as usual.
  const graded = (await call('GET', `${url}/answer`)).body;
  assert.equal(graded.isCorrect, true);
  assert.equal(graded.revealed, undefined);

  // Someone else's test, or a missing question, is not found.
  assert.equal((await (await user('club-rita'))('GET', `${url}/answer`)).status, 404);
  assert.equal((await call('GET', `/attempts/${attempt.id}/questions/999/answer`)).status, 404);
});

test('a test started before answers were shuffled keeps its order and letters', async () => {
  const call = await user('club-gina');
  const attempt = (await call('POST', '/attempts', { examId: 'either' })).body;
  // Older servers stored each question exactly as in the file, A-D in file order.
  const [original] = bank.exams.find((e) => e.id === 'either').questions;
  await db.query('UPDATE attempt_questions SET snapshot = $1 WHERE attempt_id = $2',
    [JSON.stringify(original), attempt.id]);
  const url = `/attempts/${attempt.id}/questions/1`;
  const before = (await call('GET', url)).body;
  assert.deepEqual(before.options, original.options.map(({ key, text }) => ({ key, text })));
  const after = (await call('POST', `${url}/submit`, { selected: ['D'] })).body;
  assert.equal(after.isCorrect, true);
  assert.deepEqual(after.options, original.options);
  assert.equal(after.explanation, original.explanation);
});

test('five options: lettered A-E; letterRefs false leaves the explanation alone', async () => {
  const call = await user('club-hana');
  const attempt = (await call('POST', '/attempts', { examId: 'five' })).body;
  const keyOf = (q, text) => q.options.find((o) => o.text === text).key;
  for (const position of [1, 2]) {
    const url = `/attempts/${attempt.id}/questions/${position}`;
    const q = (await call('GET', url)).body;
    assert.deepEqual(q.options.map((o) => o.key), ['A', 'B', 'C', 'D', 'E']);
    if (q.type === 'multiple') {
      const picks = [keyOf(q, 'Pick the metric'), keyOf(q, 'Size the sample')];
      const after = (await call('POST', `${url}/submit`, { selected: picks })).body;
      assert.equal(after.isCorrect, true);
      assert.equal(after.explanation, 'A plan comes first.\n\nB and E come later.');
      assert.equal(after.explain.memo, 'A/B tests start with a plan.');
      assert.equal(after.options.find((o) => o.text === 'Roll out the winner').why, 'Comes after E.');
    } else {
      const fifth = keyOf(q, 'Fifth');
      const after = (await call('POST', `${url}/submit`, { selected: [fifth] })).body;
      assert.equal(after.isCorrect, true);
      assert.equal(after.explanation, `${fifth} is right.`);
      assert.equal(after.options.find((o) => o.key === fifth).why, `Only ${fifth}.`);
    }
  }
});

test('Yes/No rows: every row needs an answer and must be right; six options are lettered A-F', async () => {
  const call = await user('club-ivan');
  const start = async () => (await call('POST', '/attempts', { examId: 'yesno' })).body;
  const load = async (a) => {
    for (const position of [1, 2]) {
      const url = `/attempts/${a.id}/questions/${position}`;
      const q = (await call('GET', url)).body;
      if (q.type === 'yesno') return { url, q };
    }
    throw new Error('no Yes/No question');
  };
  const keyOf = (q, text) => q.options.find((o) => o.text === text).key;
  const truth = { 'Water is wet': true, 'Fire is cold': false, 'Ice is frozen water': true };

  let attempt = await start();
  let { url, q } = await load(attempt);
  for (const o of q.options) assert.deepEqual(Object.keys(o).sort(), ['key', 'text']);
  const right = Object.fromEntries(q.options.map((o) => [o.key, truth[o.text]]));
  const submit = (selected) => call('POST', `${url}/submit`, { selected });
  for (const bad of [[], [q.options[0].key], {}, { ...right, Z: true },
    Object.fromEntries(Object.entries(right).slice(1)), { ...right, [q.options[0].key]: 'yes' }]) {
    assert.equal((await submit(bad)).status, 400);
  }
  const graded = (await submit(right)).body;
  assert.equal(graded.isCorrect, true);
  assert.equal(graded.type, 'yesno');
  assert.deepEqual(graded.selected, right);
  assert.equal(graded.options.find((o) => o.text === 'Fire is cold').matchChoice, false);

  attempt = await start();
  ({ url, q } = await load(attempt));
  const oneWrong = Object.fromEntries(q.options.map((o) => [o.key, o.text === 'Fire is cold' ? true : truth[o.text]]));
  assert.equal((await call('POST', `${url}/submit`, { selected: oneWrong })).body.isCorrect, false);

  const other = (await call('GET', `/attempts/${attempt.id}/questions/${url.endsWith('1') ? 2 : 1}`)).body;
  assert.equal(other.type, 'multiple');
  assert.deepEqual(other.options.map((o) => o.key), [...'ABCDEF']);
  const primes = [keyOf(other, 'Two'), keyOf(other, 'Three')];
  const after = (await call('POST', `/attempts/${attempt.id}/questions/${other.position}/submit`, { selected: primes })).body;
  assert.equal(after.isCorrect, true);
  assert.equal(after.options.find((o) => o.text === 'Two').why, 'A prime.');
});

test('quit or replaced tests leave no trace', async () => {
  const call = await user('club-dave');
  const one = (await call('POST', '/attempts', { examId, count: 2 })).body;
  assert.equal(one.total, 2);
  const starts = await Promise.all([1, 2].map(() => call('POST', '/attempts', { examId })));
  assert.deepEqual(starts.map((s) => s.status), [201, 201]);
  assert.equal((await call('GET', `/attempts/${one.id}`)).status, 404);
  const active = (await call('GET', '/attempts/active')).body;
  assert.equal((await call('DELETE', `/attempts/${active.id}`)).status, 204);
  assert.equal((await call('GET', '/attempts/active')).body, null);
  assert.deepEqual((await call('GET', '/history')).body, []);
  assert.deepEqual((await call('GET', '/stats')).body, []);
});

test('admin-only exams: hidden from everyone but the admin', async () => {
  const ids = async (call) => (await call('GET', '/exams')).body.map((e) => e.id);
  const someone = await user('club-someone');
  assert.ok(!(await ids(someone)).includes('staff'));
  assert.equal((await someone('POST', '/attempts', { examId: 'staff' })).status, 404);

  const admin = await user('Club-Admin');
  assert.ok((await ids(admin)).includes('staff'));
  assert.equal((await admin('POST', '/attempts', { examId: 'staff' })).status, 201);
});

test('question file validation', () => {
  const bad = structuredClone(bank);
  bad.exams[0].questions[0].options.pop();
  assert.throws(() => validate(bad), /4 to 6 options/);

  const seven = structuredClone(bank);
  seven.exams.find((e) => e.id === 'yesno').questions[1].options.push({ key: 'G', text: 'Seventh', isCorrect: false });
  assert.throws(() => validate(seven), /4 to 6 options/);

  const mixed = structuredClone(bank);
  mixed.exams.find((e) => e.id === 'yesno').questions[0].options[0].isCorrect = true;
  assert.throws(() => validate(mixed), /true\/false matchChoice, and no isCorrect/);

  const lonely = structuredClone(bank);
  lonely.exams.find((e) => e.id === 'yesno').questions[0].options.splice(1);
  assert.throws(() => validate(lonely), /2 to 6 options/);

  const flag = structuredClone(bank);
  flag.exams[0].questions[0].letterRefs = 'no';
  assert.throws(() => validate(flag), /letterRefs must be true or false/);

  const admin = structuredClone(bank);
  admin.exams[0].adminOnly = 'yes';
  assert.throws(() => validate(admin), /adminOnly must be true or false/);

  const none = structuredClone(bank);
  none.exams[0].questions[0].options.forEach((o) => { o.isCorrect = false; });
  assert.throws(() => validate(none), /at least one correct/);

  const twice = structuredClone(bank);
  twice.exams[0].questions.push(twice.exams[0].questions[0]);
  assert.throws(() => validate(twice), /same question and options/);
});

test('fingerprint survives answer fixes and reordering, not rewording', () => {
  const q = bank.exams[0].questions[0];
  const fixed = structuredClone(q);
  fixed.options.reverse().forEach((o) => { o.isCorrect = !o.isCorrect; });
  assert.equal(fingerprint(fixed), fingerprint(q));
  assert.notEqual(fingerprint({ ...q, question: 'Other?' }), fingerprint(q));
});
