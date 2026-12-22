import { useEffect, useState } from "react";
import * as api from "../../lib/commands";
import { toAppError } from "../../lib/ipc";
import { initials, useProfile } from "../../store/profile";
import { Button } from "../ui/Button";

export function AccountSection() {
  const profile = useProfile((s) => s.profile);
  const setProfile = useProfile((s) => s.set);
  const [name, setName] = useState(profile?.name ?? "");
  const [email, setEmail] = useState(profile?.email ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // The profile can load after the dialog opens; fill the fields once, when it arrives.
  const loaded = profile !== null;
  useEffect(() => {
    if (!profile) return;
    setName(profile.name);
    setEmail(profile.email);
  }, [loaded]);

  if (!profile) return null;

  const dirty = name.trim() !== profile.name || email.trim() !== profile.email;

  const save = async () => {
    if (!dirty || saving) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateProfile(name, email);
      setProfile(updated);
      setName(updated.name);
      setEmail(updated.email);
    } catch (e) {
      setError(toAppError(e).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="settings-section">
      <h2>Account</h2>

      <div className="settings-identity">
        <span className="avatar avatar-lg" aria-hidden>
          {initials(name || profile.name)}
        </span>
        <div className="settings-identity-text">
          <span className="settings-identity-name">{profile.name}</span>
          <span className="text-3">{profile.email || "No email"}</span>
        </div>
      </div>

      <form
        className="settings-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="field">
          <span>Name</span>
          <input value={name} maxLength={60} placeholder="Default user" onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span>Email</span>
          <input
            type="email"
            value={email}
            placeholder="you@example.com"
            spellCheck={false}
            aria-invalid={error !== null}
            onChange={(e) => {
              setEmail(e.target.value);
              setError(null);
            }}
          />
          {error && <span className="field-error">{error}</span>}
        </label>
        <div className="settings-actions">
          <Button type="submit" className="btn btn-primary" busy={saving} disabled={!dirty}>
            Save
          </Button>
        </div>
      </form>
    </section>
  );
}
