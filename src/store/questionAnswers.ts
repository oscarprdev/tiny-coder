import { create } from "zustand";

/** What the user is doing with the questions of a reply, by its message's id. Kept in memory, so
 *  opening another thread, or an answer that could not be sent, loses nothing. */
interface QuestionAnswersState {
  /** The options picked and not sent, for each question. */
  picked: Record<string, string[][]>;
  setPicked: (id: string, picked: string[][]) => void;
  /** The replies whose questions the user won't answer. */
  dismissed: Record<string, true>;
  dismiss: (id: string) => void;
}

export const useQuestionAnswers = create<QuestionAnswersState>((set) => ({
  picked: {},
  setPicked: (id, picked) => set((s) => ({ picked: { ...s.picked, [id]: picked } })),
  dismissed: {},
  dismiss: (id) => set((s) => ({ dismissed: { ...s.dismissed, [id]: true } })),
}));
