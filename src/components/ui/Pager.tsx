import { ChevronLeft, ChevronRight } from "lucide-react";
import { IconButton } from "./IconButton";

interface PagerProps {
  /** Counted from 0. */
  page: number;
  pages: number;
  onTurn: (page: number) => void;
}

/** The page before and the one after. At an end its button stays, so the focus is not lost. */
export function Pager({ page, pages, onTurn }: PagerProps) {
  const isFirst = page === 0;
  const isLast = page >= pages - 1;
  return (
    <nav className="pager" aria-label="Pages">
      <IconButton label="Previous page" size="sm" aria-disabled={isFirst} onClick={() => !isFirst && onTurn(page - 1)}>
        <ChevronLeft size={14} />
      </IconButton>
      <span className="pager-count" aria-live="polite">
        {page + 1} / {pages}
      </span>
      <IconButton label="Next page" size="sm" aria-disabled={isLast} onClick={() => !isLast && onTurn(page + 1)}>
        <ChevronRight size={14} />
      </IconButton>
    </nav>
  );
}
