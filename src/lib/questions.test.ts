import assert from "node:assert/strict";
import { test } from "node:test";
import {
  answeredQuestions,
  answersText,
  isAnswers,
  pendingQuestions,
  questionsAsMarkdown,
  readQuestions,
  withoutOpenQuestion,
  withoutQuestions,
} from "./questions.ts";

const REPLY = `Pick what fits.

\`\`\`question
{"question": "Which framework?", "options": ["React", "Svelte"], "multiple": false}
\`\`\`
\`\`\`question
{"question": "Which extras?", "options": ["Filters", "Due dates", "Dark mode"], "multiple": true}
\`\`\``;
const QUESTIONS = readQuestions(REPLY);

const message = (role: string, text: string, run?: string) => ({ id: `${role}-${text.length}`, role, text, run }) as never;

test("reads every question of a reply, and leaves a block it can't read as it is", () => {
  assert.deepEqual(QUESTIONS, [
    { question: "Which framework?", options: ["React", "Svelte"], multiple: false },
    { question: "Which extras?", options: ["Filters", "Due dates", "Dark mode"], multiple: true },
  ]);
  const broken = '```question\n{"question": "Only one?", "options": ["Yes"]}\n```';
  assert.deepEqual(readQuestions(broken), []);
  assert.equal(questionsAsMarkdown(broken), broken);
  const quoted = `\`\`\`\`md\n${REPLY}\n\`\`\`\``;
  assert.deepEqual(readQuestions(quoted), []);
  assert.equal(questionsAsMarkdown(quoted), quoted);
});

test("shows the questions as text, never the block, also while it is written", () => {
  assert.equal(
    questionsAsMarkdown(REPLY).replace(/\n{2,}/g, "\n\n").trim(),
    "Pick what fits.\n\n**Which framework?**\n\n- React\n- Svelte\n\n**Which extras?**\n\n- Filters\n- Due dates\n- Dark mode",
  );
  assert.equal(withoutOpenQuestion('Pick.\n\n```question\n{"question": "Wh'), "Pick.\n\n");
});

test("leaves out what shows somewhere else, and a block's fence while it is typed", () => {
  assert.equal(withoutQuestions(REPLY), "Pick what fits.");
  const quoted = `\`\`\`\`md\n${REPLY}\n\`\`\`\``;
  assert.equal(withoutQuestions(quoted), quoted);
  for (const typed of ["`", "``", "```ques"]) assert.equal(withoutOpenQuestion(`Pick.\n\n${typed}`), "Pick.\n\n");
  // A draft that ends right at a block's closing fence.
  assert.equal(withoutOpenQuestion(withoutQuestions(REPLY)), "Pick what fits.");
});

test("a question is pending until the thread goes on", () => {
  const asked = [message("user", "Build it"), message("assistant", REPLY)];
  assert.deepEqual(pendingQuestions(asked)?.questions, QUESTIONS);
  // A note on the turn and what ran in parallel don't answer it.
  assert.ok(pendingQuestions([...asked, message("activity", "Stopped"), message("user", "Other", "run-1")]));
  assert.equal(pendingQuestions([...asked, message("user", "React")]), null);
});

test("a question answered from the island is told from one answered in own words", () => {
  const answer = message("user", answersText(QUESTIONS, [["React"], ["Filters"]]));
  const reply = message("assistant", REPLY);
  assert.deepEqual([...answeredQuestions([reply, message("activity", "Stopped"), answer])], [`assistant-${REPLY.length}`]);
  assert.equal(answeredQuestions([reply, message("user", "React")]).size, 0);
});

test("the answer names each question and what was picked", () => {
  const text = answersText(QUESTIONS, [["Svelte"], ["Dark mode", "Filters"]]);
  assert.equal(text, "Which framework?\n→ Svelte\n\nWhich extras?\n→ Filters\n→ Dark mode");
  assert.ok(isAnswers(text));
  assert.ok(!isAnswers("Build it\nwith React"));
});
