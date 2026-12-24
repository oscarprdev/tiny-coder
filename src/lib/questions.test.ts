import assert from "node:assert/strict";
import { test } from "node:test";
import {
  answeredQuestions,
  answersText,
  isAnswered,
  isAnswers,
  pendingAskers,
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

const message = (role: string, text: string, run?: string, continues?: string) =>
  ({ id: `${role}-${run ? `${run}-` : ""}${text.length}`, role, text, run, continues, createdAt: 0 }) as never;
/** The step a run saves first: an error one when it failed. */
const ended = (run: string, isError = false) => ({ id: `step-${run}`, role: "step", text: "", run, step: { id: run, isError } }) as never;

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
  assert.deepEqual(pendingAskers(asked, []), [{ id: `assistant-${REPLY.length}`, run: null, questions: QUESTIONS }]);
  // A note on the turn and what ran in parallel don't answer it.
  const beside = [...asked, message("activity", "Stopped"), message("user", "Other", "a"), message("assistant", "Done", "a")];
  assert.equal(pendingAskers(beside, []).length, 1);
  assert.deepEqual(pendingAskers([...asked, message("user", "React")], []), []);
});

test("a run asks once it is over and until a message goes on from it", () => {
  const messages = [
    message("user", "Build it"),
    message("user", "Docs", "a"),
    message("assistant", REPLY, "a"),
    message("activity", "Stopped", "a"),
    message("user", "Tests", "b"),
    message("assistant", REPLY, "b"),
  ];
  const runs = (running: string[], more: never[] = []) => pendingAskers([...messages, ...more], running).map((a) => a.run);
  // The main turn streaming changes nothing.
  assert.deepEqual(runs([]), ["a", "b"]);
  assert.deepEqual(runs(["b"]), ["a"]);
  const answer = message("user", answersText(QUESTIONS, [["React"], ["Filters"]]), "c", "a");
  assert.deepEqual(runs(["c"], [answer]), ["b"]);
  // Stopped before it asked again, it asks nothing.
  assert.deepEqual(runs([], [answer, ended("c"), message("activity", "Stopped", "c")]), ["b"]);
  assert.deepEqual(runs([], [answer, ended("c"), message("assistant", REPLY, "c")]), ["b", "c"]);
});

test("an answer counts while it works, and after if it completed or was stopped", () => {
  const asked = [message("user", "Docs", "a"), message("assistant", REPLY, "a")];
  const answer = (run: string) => message("user", answersText(QUESTIONS, [["React"], ["Filters"]]), run, "a");
  const state = (more: never[], running: string[] = []) => {
    const messages = [...asked, ...more];
    const answered = isAnswered(messages, "a", running);
    assert.equal(answeredQuestions(messages, running).size, answered ? 1 : 0);
    assert.deepEqual(pendingAskers(messages, running).map((q) => q.run), answered ? [] : ["a"]);
    return answered;
  };
  assert.ok(state([answer("b")], ["b"]));
  // Completed, or stopped: either way its step is no error.
  assert.ok(state([answer("b"), ended("b")]));
  // Failed, even having written a question of its own, or left with no reply.
  assert.ok(!state([answer("b"), ended("b", true), message("assistant", REPLY, "b")]));
  assert.ok(!state([answer("b")]));
  // Answered again: the later one counts.
  assert.ok(state([answer("b"), ended("b", true), answer("c")], ["c"]));
  assert.ok(state([answer("b"), ended("b", true), answer("c"), ended("c")]));
});

test("a run's answer and the thread's own are never taken for each other", () => {
  const answer = answersText(QUESTIONS, [["React"], ["Filters"]]);
  const own = [message("user", "Build it"), message("assistant", REPLY)];
  const run = [message("user", "Docs", "a"), message("assistant", REPLY, "a")];
  const toRun = [...own, ...run, message("user", answer, "b", "a")];
  assert.deepEqual([...answeredQuestions(toRun, ["b"])], [`assistant-a-${REPLY.length}`]);
  assert.deepEqual(pendingAskers(toRun, ["b"]).map((a) => a.run), [null]);
  const toOwn = [...own, ...run, message("user", answer)];
  assert.deepEqual([...answeredQuestions(toOwn, [])], [`assistant-${REPLY.length}`]);
  assert.deepEqual(pendingAskers(toOwn, []).map((a) => a.run), ["a"]);
});

test("a question answered from the island is told from one answered in own words", () => {
  const answer = message("user", answersText(QUESTIONS, [["React"], ["Filters"]]));
  const reply = message("assistant", REPLY);
  assert.deepEqual([...answeredQuestions([reply, message("activity", "Stopped"), answer], [])], [`assistant-${REPLY.length}`]);
  assert.equal(answeredQuestions([reply, message("user", "React")], []).size, 0);
});

test("the answer names each question and what was picked", () => {
  const text = answersText(QUESTIONS, [["Svelte"], ["Dark mode", "Filters"]]);
  assert.equal(text, "Which framework?\n→ Svelte\n\nWhich extras?\n→ Filters\n→ Dark mode");
  assert.ok(isAnswers(text));
  assert.ok(!isAnswers("Build it\nwith React"));
});
