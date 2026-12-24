import { create } from "zustand";
import { persist } from "zustand/middleware";

/** A dismissed reply is remembered until this many came after it. */
const KEPT = 200;

/** What the user is doing with the questions of a reply, by its message's id. What is picked is kept in
 *  memory, so opening another thread, or an answer that could not be sent, loses nothing. */
interface QuestionAnswersState {
  /** The options picked and not sent, for each question. */
  picked: Record<string, string[][]>;
  setPicked: (id: string, picked: string[][]) => void;
  /** The replies whose questions the user folded into their chip, in memory. */
  folded: string[];
  setFolded: (id: string, folded: boolean) => void;
  /** The replies whose questions the user won't answer, the latest last. Saved: an old run's question
   *  would else come back at each launch. */
  dismissed: string[];
  dismiss: (id: string) => void;
}

export const useQuestionAnswers = create<QuestionAnswersState>()(
  persist(
    (set) => ({
      picked: {},
      setPicked: (id, picked) => set((s) => ({ picked: { ...s.picked, [id]: picked } })),
      folded: [],
      setFolded: (id, folded) =>
        set((s) => ({ folded: folded ? [...s.folded.filter((f) => f !== id), id] : s.folded.filter((f) => f !== id) })),
      dismissed: [],
      dismiss: (id) => set((s) => ({ dismissed: [...s.dismissed.filter((d) => d !== id), id].slice(-KEPT) })),
    }),
    { name: "tiny-coder:questions", version: 1, partialize: ({ dismissed }) => ({ dismissed }) },
  ),
);
