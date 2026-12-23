import { Button } from "./Button";

interface ReadErrorProps {
  /** What could not be read. */
  message: string;
  onRetry: () => void;
}

/** In the place of what could not be read, with the button that reads it again. */
export function ReadError({ message, onRetry }: ReadErrorProps) {
  return (
    <div className="read-error" role="alert">
      <span className="field-error">{message}</span>
      <Button className="btn btn-sm" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}
