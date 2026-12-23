import { useId, useRef, useState } from "react";
import * as api from "../../lib/commands";
import { type AppError, toAppError } from "../../lib/ipc";
import type { Profile } from "../../lib/types";
import { initials, useProfile } from "../../store/profile";
import { useToasts } from "../../store/toasts";
import { Button } from "../ui/Button";
import { ReadError } from "../ui/ReadError";
import { Loading, Skeleton, SkeletonText } from "../ui/Skeleton";
import { SettingsPage } from "./parts";

export function AccountSection() {
  const profile = useProfile((s) => s.profile);
  const failed = useProfile((s) => s.failed);
  const load = useProfile((s) => s.load);

  return (
    <SettingsPage title="Account" lead="Your name shows in the sidebar. Both stay on this Mac.">
      {profile ? (
        <ProfileForm profile={profile} />
      ) : failed ? (
        <ReadError message="Couldn't read your profile" onRetry={() => void load()} />
      ) : (
        <ProfileSkeleton />
      )}
    </SettingsPage>
  );
}

function ProfileForm({ profile }: { profile: Profile }) {
  const setProfile = useProfile((s) => s.set);
  const [name, setName] = useState(profile.name);
  const [email, setEmail] = useState(profile.email);
  const [error, setError] = useState<AppError | null>(null);
  const [saving, setSaving] = useState(false);
  const emailField = useRef<HTMLInputElement>(null);
  const emailId = useId();

  const dirty = name.trim() !== profile.name || email.trim() !== profile.email;
  // The email is the only field that can be refused.
  const badEmail = error?.kind === "invalidInput";

  const refuse = (failure: AppError) => {
    setError(failure);
    if (failure.kind === "invalidInput") emailField.current?.focus();
  };

  const save = async () => {
    if (!dirty || saving) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await api.updateProfile(name, email);
      setProfile(updated);
      setName(updated.name);
      setEmail(updated.email);
      useToasts.getState().show("Profile saved");
    } catch (e) {
      refuse(toAppError(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="settings-identity">
        <span className="avatar avatar-lg" aria-hidden>
          {initials(name || profile.name)}
        </span>
        <div className="settings-identity-text">
          <span className="settings-identity-name truncate" title={profile.name}>
            {profile.name}
          </span>
          <span className="text-2 truncate" title={profile.email || undefined}>
            {profile.email || "No email"}
          </span>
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
        <div className="field">
          <label htmlFor={emailId}>Email</label>
          <input
            ref={emailField}
            id={emailId}
            type="email"
            value={email}
            placeholder="you@example.com"
            spellCheck={false}
            aria-invalid={badEmail}
            aria-describedby={badEmail ? `${emailId}-error` : undefined}
            onInvalid={(e) => {
              // The browser's message would float over the field instead of under it.
              e.preventDefault();
              refuse({ kind: "invalidInput", message: "Enter a valid email" });
            }}
            onChange={(e) => {
              setEmail(e.target.value);
              setError(null);
            }}
          />
          {badEmail && (
            <span id={`${emailId}-error`} className="field-error" role="alert">
              {error.message}
            </span>
          )}
        </div>
        <div className="settings-actions">
          {error && !badEmail && (
            <span className="field-error" role="alert">
              {error.message}
            </span>
          )}
          <Button type="submit" className="btn btn-primary" busy={saving} disabled={!dirty}>
            Save
          </Button>
        </div>
      </form>
    </>
  );
}

function ProfileSkeleton() {
  return (
    <Loading label="Loading your profile" className="settings-panel">
      <div className="settings-identity">
        <Skeleton width={44} height={44} round />
        <div className="settings-identity-text">
          <SkeletonText widths={["96px", "148px"]} line={19} />
        </div>
      </div>
      <div className="settings-form">
        {["Name", "Email"].map((label) => (
          <div key={label} className="field">
            <span>{label}</span>
            <Skeleton width="100%" height={32} />
          </div>
        ))}
      </div>
    </Loading>
  );
}
