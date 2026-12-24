import { useState } from "react";
import { MessageCircleQuestion } from "lucide-react";
import type { Asker } from "../../lib/questions";
import { useQuestionAnswers } from "../../store/questionAnswers";
import type { IslandFace, IslandItem, IslandView } from "./islandTypes";
import { QuestionForm } from "./QuestionForm";

/**
 * The oldest question waiting. Its form opens by itself; the chip folds and opens it, and while
 * folded the sub-agents at work fan out of it, so none is hidden.
 */
export function useQuestionView(
  threadId: string,
  askers: Asker[],
  agents: { cards: IslandItem[]; more: IslandView["more"] },
): IslandView | null {
  const folded = useQuestionAnswers((s) => s.folded);
  const setFolded = useQuestionAnswers((s) => s.setFolded);
  /** The one the user opened with the chip: the keyboard and Esc are its own then. */
  const [byUser, setByUser] = useState<string | null>(null);
  const asker = askers[0];
  if (!asker) return null;

  const { id, run, questions } = asker;
  const open = !folded.includes(id);
  const count = askers.length > 1 ? `1 of ${askers.length}` : null;
  const face: IslandFace = {
    key: id,
    icon: <MessageCircleQuestion size={12} />,
    title: run ? "Sub-agent asks" : questions.length === 1 ? "Question" : `${questions.length} questions`,
    detail: count ?? questions[0]!.question,
  };

  return {
    label: "Agent questions",
    face,
    hint: "Show",
    press: {
      off: false,
      opens: true,
      onClick: () => {
        setFolded(id, false);
        setByUser(id);
      },
    },
    items: agents.cards,
    more: agents.more,
    panel: open
      ? {
          id: `question:${id}`,
          label: face.title,
          face: { ...face, detail: count },
          room: "flow",
          width: 780,
          content: <QuestionForm asker={asker} threadId={threadId} />,
          onClose: () => setFolded(id, true),
          byUser: byUser === id,
          outside: false,
        }
      : undefined,
  };
}
