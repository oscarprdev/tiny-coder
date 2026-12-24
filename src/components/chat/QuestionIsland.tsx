import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { MessageCircleQuestion } from "lucide-react";
import { answersText, type AgentQuestion } from "../../lib/questions";
import { useLeave } from "../../lib/useLeave";
import { useWorkspace } from "../../store/workspace";
import { Button } from "../ui/Button";
import { FadeScroll } from "../ui/FadeScroll";
import { ActionIsland } from "./ActionIsland";

interface QuestionIslandProps {
  questions: AgentQuestion[];
  /** What has the island's place once it is dismissed. */
  children: ReactNode;
}

/** The questions the agent's last reply asks: a form over its chip, right over the composer. */
export function QuestionIsland({ questions, children }: QuestionIslandProps) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return children;
  return <Questions questions={questions} onDismiss={() => setDismissed(true)} />;
}

function Questions({ questions, onDismiss }: { questions: AgentQuestion[]; onDismiss: () => void }) {
  const [open, setOpen] = useState(true);
  const [picked, setPicked] = useState<string[][]>(() => questions.map(() => []));
  const dock = useRef<HTMLDivElement>(null);
  const name = useId();
  useLeave(dock);

  const pick = (index: number, option: string, on: boolean) =>
    setPicked((all) =>
      all.map((picks, i) => {
        if (i !== index) return picks;
        if (!questions[i]!.multiple) return [option];
        return on ? [...picks, option] : picks.filter((o) => o !== option);
      }),
    );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void useWorkspace.getState().sendMessage(answersText(questions, picked));
  };

  return (
    <div ref={dock} className="agent-dock question-dock">
      {open && (
        <form className="question-card" aria-label="Agent questions" onSubmit={submit}>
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
                        checked={picked[index]?.includes(option) ?? false}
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
            <Button className="btn btn-sm" onClick={onDismiss}>
              Dismiss
            </Button>
            <Button type="submit" className="btn btn-sm btn-primary" disabled={picked.some((picks) => picks.length === 0)}>
              Submit
            </Button>
          </div>
        </form>
      )}
      <ActionIsland
        label="Agent questions"
        icon={<MessageCircleQuestion size={12} />}
        title={questions.length === 1 ? "Question" : `${questions.length} questions`}
        detail={open ? "" : questions[0]!.question}
        items={[]}
        more={() => null}
        press={{ off: false, onClick: () => setOpen((v) => !v) }}
        hint={open ? "Hide" : "Show"}
      />
    </div>
  );
}
