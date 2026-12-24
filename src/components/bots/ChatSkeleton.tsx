import { Loading, Skeleton } from "../ui/Skeleton";

/** While a bot's chat is being opened: where its question and composer will be. */
export function ChatSkeleton() {
  return (
    <Loading label="Loading chat" className="bot-waiting">
      <Skeleton width={220} height={14} />
      <span className="bot-waiting-composer skeleton" aria-hidden />
    </Loading>
  );
}
