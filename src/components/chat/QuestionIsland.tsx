import { useId, useRef, useState, type FormEvent } from "react";
import { MessageCircleQuestion } from "lucide-react";
import { answersText, type AgentQuestion } from "../../lib/questions";
import { useLeave } from "../../lib/useLeave";
import { useQuestionAnswers } from "../../store/questionAnswers";
import { useReferences } from "../../store/references";
import { useWorkspace } from "../../store/workspace";
import { Button } from "../ui/Button";
import { FadeScroll } from "../ui/FadeScroll";
import { ActionIsland } from "./ActionIsland";

interface QuestionIslandProps {
  /** The message that asks. */
  id: string;
  /** The parallel run that asks; null for the thread's own agent. */
  run: string | null;
  questions: AgentQuestion[];
  /** The thread it asks in. */
  threadId: string | null;
}

/** The questions a reply asks: a form over its chip, right over the composer. */
export function QuestionIsland({ id, run, questions, threadId }: QuestionIslandProps) {
  const [open, setOpen] = useState(true);
  const saved = useQuestionAnswers((s) => s.picked[id]);
  const picked = questions.map((_, i) => saved?.[i] ?? []);
  const name = useId();
  const { focusComposer } = useReferences.getState();
  const dock = useRef<HTMLDivElement>(null);
  // Another thread opening takes it at once: no bubble over that one.
  useLeave(dock, () => useWorkspace.getState().activeThreadId === threadId);

  const pick = (index: number, option: string, on: boolean) => {
    const others = questions[index]!.multiple ? picked[index]!.filter((o) => o !== option) : [];
    const next = on ? [...others, option] : others;
    useQuestionAnswers.getState().setPicked(id, picked.map((picks, i) => (i === index ? next : picks)));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const { sendMessage, answerRun } = useWorkspace.getState();
    const text = answersText(questions, picked);
    void (run && threadId ? answerRun(threadId, run, text) : sendMessage(text));
    focusComposer();
  };

  const dismiss = () => {
    useQuestionAnswers.getState().dismiss(id);
    focusComposer();
  };

  return (
    <div ref={dock} className="agent-dock question-dock">
      <div className={`question-fold${open ? " is-open" : ""}`}>
        <div className="question-fold-inner" inert={!open}>
          <form className="question-card" aria-label="Agent questions" onSubmit={submit}>
            <span className="question-bubble" aria-hidden />
            <div className="question-content">
              <FadeScroll className="question-list">
                {questions.map(({ question, options, multiple }, index) => (
                  <fieldset key={index} className="question">
                    <legend className="question-title">{question}</legend>
                    <div className="question-options">
                      {options.map((option) => (
                        <label key={option} className="question-option">
                          <input
                            type={multiple ? "checkbox" : "radio"}
                            name={`${name}-${index}`}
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
              <div className="question-actions">
                <Button className="btn btn-sm" onClick={dismiss}>
                  Dismiss
                </Button>
                <Button type="submit" className="btn btn-sm btn-primary" disabled={picked.some((picks) => picks.length === 0)}>
                  Submit
                </Button>
              </div>
            </div>
          </form>
        </div>
      </div>
      <ActionIsland
        label="Agent questions"
        icon={<MessageCircleQuestion size={12} />}
        title={run ? "Sub-agent asks" : questions.length === 1 ? "Question" : `${questions.length} questions`}
        detail={
          // Always there, so the chip grows and shrinks to it rather than jumps.
          <span className={`question-detail${open ? "" : " is-shown"}`}>
            <span className="truncate">{questions[0]!.question}</span>
          </span>
        }
        items={[]}
        more={() => null}
        press={{ off: false, expanded: open, onClick: () => setOpen((v) => !v) }}
        hint={open ? "Hide" : "Show"}
      />
    </div>
  );
}
