import { useState } from "react";
import { initials } from "../../store/profile";

/** The picture of a GitHub account by its username, for the lists that only have names. */
export const githubAvatar = (login: string) => `https://avatars.githubusercontent.com/${encodeURIComponent(login)}?s=48`;

/** Someone's picture, or their initials without one or when it can't be read. */
export function Avatar({ name, url }: { name: string; url?: string | null }) {
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <span className="avatar" aria-hidden>
      {url && url !== failed ? <img src={url} alt="" draggable={false} onError={() => setFailed(url)} /> : initials(name)}
    </span>
  );
}
