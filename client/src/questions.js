// Display-only id, new on every load. randomUUID is missing on plain-HTTP, non-localhost pages.
const randomId = () => crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;

export const withId = (question) => ({ ...question, id: randomId() });

/**
 * For finished tests, where the options say which are correct. anyCorrect: one of several is
 * enough. "yesno": each option is a statement answered Yes or No, and matchChoice is the right one.
 */
export const questionType = (q) => {
  if (q.options.some((o) => o.matchChoice !== undefined)) return 'yesno';
  return !q.anyCorrect && q.options.filter((o) => o.isCorrect).length > 1 ? 'multiple' : 'single';
};

/** A Yes/No answer is { key: true | false }; an unanswered question has an empty list. */
export const hasAnswer = (selected) =>
  (Array.isArray(selected) ? selected.length > 0 : selected != null && Object.keys(selected).length > 0);

const instructions = {
  single: 'Choose one answer',
  multiple: 'Choose all answers that apply',
  yesno: 'Choose Yes or No for each statement',
};

const NUMBERS = { 2: 'two', 3: 'three', 4: 'four', 5: 'five' };
// "(Choose two.)", "Select TWO.", "Choose 2 correct answers", "(Select 3)"
const HOW_MANY = /\b(?:choose|select|pick)\s+(two|three|four|five|[2-5])\b/i;

/** What to do with a question: how many to pick, when a multiple-answer question says. */
export function instructionFor(q) {
  const count = q.type === 'multiple' && q.question.match(HOW_MANY)?.[1].toLowerCase();
  return count ? `Choose ${NUMBERS[count] ?? count} answers` : instructions[q.type];
}
