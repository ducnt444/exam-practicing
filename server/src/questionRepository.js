import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';

/**
 * "yesno" when each option is a statement to answer Yes or No (matchChoice is the right
 * answer), "multiple" when more than one option is correct, otherwise "single". With
 * anyCorrect, several options are right but picking any one of them is enough.
 */
export const questionType = (q) => {
  if (q.options.some((o) => o.matchChoice !== undefined)) return 'yesno';
  return !q.anyCorrect && q.options.filter((o) => o.isCorrect).length > 1 ? 'multiple' : 'single';
};

// Questions have no id in the file, so stats recognise one by its wording. The order
// of options and which are correct don't matter, so fixing an answer keeps its stats.
export function fingerprint(q) {
  const content = [q.question.trim(), ...q.options.map((o) => o.text.trim()).sort()];
  return createHash('sha256').update(JSON.stringify(content)).digest('hex').slice(0, 32);
}

/**
 * The only module that knows where questions are stored. To move to a database,
 * write another class with these same async methods and swap it in index.js:
 *   listExams()               -> [{ id, title, description, group, notice, adminOnly, questionCount }]
 *                                where group (optional) sorts exams under a heading,
 *                                notice (optional) is a short warning shown with the exam and
 *                                adminOnly (optional) hides the exam from everyone but the admin
 *   getExam(examId)           -> { id, title, description, adminOnly } | null
 *   listQuestionIds(examId)   -> [id]
 *   getQuestion(examId, id)   -> { question, options, explanation } | null
 *                                where options is [{ key, text, isCorrect }], or
 *                                [{ key, text, matchChoice }] for a Yes/No question
 */
export class JsonQuestionRepository {
  #path;
  #mtime = null;
  #exams = null;

  constructor(path) {
    this.#path = path;
  }

  // Re-reads the file when it changes, so questions can be edited without a restart.
  async #load() {
    const { mtimeMs } = await stat(this.#path);
    if (mtimeMs !== this.#mtime) {
      const data = JSON.parse(await readFile(this.#path, 'utf8'));
      validate(data);
      this.#exams = data.exams.map((e) => ({
        ...e, byId: new Map(e.questions.map((q) => [fingerprint(q), q])),
      }));
      this.#mtime = mtimeMs;
    }
    return this.#exams;
  }

  async #find(examId) {
    return (await this.#load()).find((e) => e.id === examId) ?? null;
  }

  async listExams() {
    return (await this.#load()).map(({ id, title, description, group, notice, adminOnly, questions }) => ({
      id, title, description, group, notice, adminOnly, questionCount: questions.length,
    }));
  }

  async getExam(examId) {
    const exam = await this.#find(examId);
    return exam && { id: exam.id, title: exam.title, description: exam.description, adminOnly: exam.adminOnly };
  }

  async listQuestionIds(examId) {
    return [...((await this.#find(examId))?.byId.keys() ?? [])];
  }

  async getQuestion(examId, id) {
    return (await this.#find(examId))?.byId.get(id) ?? null;
  }
}

export function validate(data) {
  const fail = (msg) => { throw new Error(`Invalid question file: ${msg}`); };
  const unique = (list) => new Set(list).size === list.length;
  const str = (v) => typeof v === 'string' && v.trim() !== '';

  if (!Array.isArray(data?.exams)) fail('"exams" must be an array');
  if (!unique(data.exams.map((e) => e.id))) fail('duplicate exam id');
  for (const exam of data.exams) {
    if (!str(exam.id) || !str(exam.title)) fail('each exam needs an id and a title');
    if (exam.group !== undefined && !str(exam.group)) fail(`${exam.id}: group must be a name`);
    if (exam.notice !== undefined && !str(exam.notice)) fail(`${exam.id}: notice must be text`);
    if (exam.adminOnly !== undefined && typeof exam.adminOnly !== 'boolean') fail(`${exam.id}: adminOnly must be true or false`);
    if (!Array.isArray(exam.questions) || !exam.questions.length) fail(`${exam.id}: no questions`);
    const seen = new Map();
    for (const [i, q] of exam.questions.entries()) {
      const at = `${exam.id}, question ${i + 1}`;
      if (!str(q?.question)) fail(`${at}: needs a question`);
      const yesNo = Array.isArray(q.options) && q.options.some((o) => o?.matchChoice !== undefined);
      const [min, max] = yesNo ? [2, 6] : [4, 6];
      if (!Array.isArray(q.options) || q.options.length < min || q.options.length > max) {
        fail(`${at}: needs ${min} to ${max} options`);
      }
      if (yesNo) {
        if (!q.options.every((o) => str(o?.key) && str(o?.text) && typeof o.matchChoice === 'boolean' && o.isCorrect === undefined)) {
          fail(`${at}: each Yes/No option needs a key, text and a true/false matchChoice, and no isCorrect`);
        }
        if (q.anyCorrect !== undefined) fail(`${at}: anyCorrect does not apply to a Yes/No question`);
      } else {
        if (!q.options.every((o) => str(o?.key) && str(o?.text) && typeof o.isCorrect === 'boolean')) {
          fail(`${at}: each option needs a key, text and a true/false isCorrect`);
        }
        if (!q.options.some((o) => o.isCorrect)) fail(`${at}: needs at least one correct option`);
      }
      if (!unique(q.options.map((o) => o.key))) fail(`${at}: duplicate option key`);
      for (const flag of ['anyCorrect', 'letterRefs']) {
        if (q[flag] !== undefined && typeof q[flag] !== 'boolean') fail(`${at}: ${flag} must be true or false`);
      }
      const id = fingerprint(q);
      if (seen.has(id)) fail(`${at}: same question and options as question ${seen.get(id)}`);
      seen.set(id, i + 1);
    }
  }
}
