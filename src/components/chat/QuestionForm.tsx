import { useId, type FormEvent } from "react";
import { answersText, type Asker } from "../../lib/questions";
import { useQuestionAnswers } from "../../store/questionAnswers";
import { useReferences } from "../../store/references";
import { useWorkspace } from "../../store/workspace";
import { Button } from "../ui/Button";
import { FadeScroll } from "../ui/FadeScroll";

/** The questions a reply asks, in the island. */
export function QuestionForm({ asker: { id, run, questions }, threadId }: { asker: Asker; threadId: string }) {
  const saved = useQuestionAnswers((s) => s.picked[id]);
  const picked = questions.map((_, i) => saved?.[i] ?? []);
  const name = useId();
  const { focusComposer } = useReferences.getState();

  const pick = (index: number, option: string, on: boolean) => {
    const others = questions[index]!.multiple ? picked[index]!.filter((o) => o !== option) : [];
    const next = on ? [...others, option] : others;
    useQuestionAnswers.getState().setPicked(id, picked.map((picks, i) => (i === index ? next : picks)));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const { sendMessage, answerRun } = useWorkspace.getState();
    const text = answersText(questions, picked);
    void (run ? answerRun(threadId, run, text) : sendMessage(text));
    focusComposer();
  };

  const dismiss = () => {
    useQuestionAnswers.getState().dismiss(id);
    focusComposer();
  };

  return (
    <form className="question-form" aria-label="Agent questions" onSubmit={submit}>
      <FadeScroll className="question-list">
        {questions.map(({ question, options, multiple }, index) => (
          <fieldset key={index} className="question">
            <legend className="question-title">{question}</legend>
            <div className="question-options">
              {options.map((option, at) => (
                <label key={option} className="question-option">
                  <input
                    type={multiple ? "checkbox" : "radio"}
                    name={`${name}-${index}`}
                    data-autofocus={index === 0 && at === 0 ? true : undefined}
                    checked={picked[index]!.includes(option)}
                    onChange={(e) => pick(index, option, e.target.checked)}
                  />
                  <span>{option}</span>
                </label>
              ))}
            </div>
          </fieldset>
        ))}
      </FadeScroll>
      {/* Only buttons here: the composer keeps the focus. */}
      <div className="question-actions" onMouseDown={(e) => e.preventDefault()}>
        <Button className="btn btn-sm" onClick={dismiss}>
          Dismiss
        </Button>
        <Button type="submit" className="btn btn-sm btn-primary" disabled={picked.some((picks) => picks.length === 0)}>
          Submit
        </Button>
      </div>
    </form>
  );
}
