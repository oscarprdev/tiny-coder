import { type FormEvent, type ReactNode, useEffect, useId, useLayoutEffect, useState } from "react";
import { ExternalLink, Trash2 } from "lucide-react";
import { openLink } from "../../lib/commands";
import { toAppError } from "../../lib/ipc";
import { KNOWN_SERVERS, type KnownServerId } from "../../lib/mcp";
import type { McpServer } from "../../lib/types";
import { useMcp } from "../../store/mcp";
import { reportError } from "../../store/toasts";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { IconButton } from "../ui/IconButton";
import { ReadError } from "../ui/ReadError";
import { Loading, SkeletonText } from "../ui/Skeleton";
import {
  ConnectionBadge,
  type ConnectorState,
  ProviderConnectionCard,
  SettingList,
  SettingRow,
  SettingsPage,
  SettingsPanel,
  SettingsSheet,
} from "./parts";

const KNOWN_IDS = Object.keys(KNOWN_SERVERS) as KnownServerId[];

const stateOf = ({ state }: McpServer): ConnectorState => (state === "disconnected" ? "loggedOut" : state);

const hostOf = (url: string) => new URL(url).host;

/** The MCP servers agents can use: those the app knows, and the user's own. */
export function McpSection() {
  const servers = useMcp((s) => s.servers);
  const failed = useMcp((s) => s.failed);
  const load = useMcp((s) => s.load);
  const [adding, setAdding] = useState(false);

  // What is known shows at once; then each connected one is asked whether it still takes its key.
  // Before the first paint, so it starts as a skeleton.
  useLayoutEffect(() => {
    void load().then(() => useMcp.getState().checkAll());
  }, [load]);

  const custom = servers?.filter((server) => server.custom);

  return (
    <SettingsPage
      title="MCP servers"
      lead="Tools for your agents. Type @ in a chat to use one. Works with Claude Code and OpenAI, not with Cursor."
    >
      {failed ? (
        <ReadError message="Couldn't read your MCP servers" onRetry={() => void load()} />
      ) : (
        <>
          {KNOWN_IDS.map((id) => (
            <KnownCard key={id} id={id} server={servers?.find((server) => server.id === id) ?? null} />
          ))}
          <SettingsPanel title="Custom">
            {!custom ? (
              <CustomSkeleton />
            ) : custom.length > 0 ? (
              <SettingList>
                {custom.map((server) => (
                  <CustomRow key={server.id} server={server} />
                ))}
              </SettingList>
            ) : (
              <p className="settings-note">Any other server, by its URL.</p>
            )}
            <div className="settings-actions">
              <button type="button" className="btn btn-primary btn-sm" disabled={!custom} onClick={() => setAdding(true)}>
                Add server
              </button>
            </div>
          </SettingsPanel>
        </>
      )}
      {adding && (
        <SettingsSheet title="Add server" onClose={() => setAdding(false)}>
          {(close) => <AddForm close={close} />}
        </SettingsSheet>
      )}
    </SettingsPage>
  );
}

function KnownCard({ id, server }: { id: KnownServerId; server: McpServer | null }) {
  const { name, lead, page, steps } = KNOWN_SERVERS[id];
  const checking = useMcp((s) => s.checking.includes(id));
  const waiting = useMcp((s) => s.waiting === id);
  const check = useMcp((s) => s.check);
  const cancelGoogle = useMcp((s) => s.cancelGoogle);
  const remove = useMcp((s) => s.remove);
  const [open, setOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const saved = server !== null && server.state !== "disconnected";

  const disconnect = async () => {
    setDisconnecting(true);
    await remove(id);
    setDisconnecting(false);
  };

  return (
    <>
      <ProviderConnectionCard
        brand={id}
        name={name}
        tag={saved ? (server.signIn === "google" ? "browser" : "key") : undefined}
        state={waiting ? "waiting" : server && stateOf(server)}
        checking={checking || server === null}
        description={lead}
        account={saved ? [`@${id}`] : []}
        error={server?.detail}
        onRefresh={() => void check(id)}
        onConnect={() => setOpen(true)}
        onCancel={cancelGoogle}
        onDisconnect={saved ? () => void disconnect() : undefined}
        disconnecting={disconnecting}
      />
      {open && (
        <SettingsSheet title={`Connect ${name}`} onClose={() => setOpen(false)}>
          {(close) =>
            server?.signIn === "google" ? (
              <GoogleForm id={id} page={page} steps={steps} close={close} />
            ) : (
              <>
                <Steps steps={steps} />
                <KeyForm id={id} page={page} close={close} />
              </>
            )
          }
        </SettingsSheet>
      )}
    </>
  );
}

/** What to do to connect a server. */
function Steps({ steps }: { steps: string[] }) {
  return (
    <ol className="connect-steps">
      {steps.map((step) => (
        <li key={step}>{step}</li>
      ))}
    </ol>
  );
}

function CustomRow({ server }: { server: McpServer }) {
  const checking = useMcp((s) => s.checking.includes(server.id));
  const check = useMcp((s) => s.check);
  const remove = useMcp((s) => s.remove);
  const [reconnecting, setReconnecting] = useState(false);
  const [asking, setAsking] = useState(false);
  const [removing, setRemoving] = useState(false);

  return (
    <>
      <SettingRow label={server.name} hint={[`@${server.id}`, hostOf(server.url), server.detail].filter(Boolean).join(" · ")}>
        {() => (
          <>
            <ConnectionBadge state={stateOf(server)} />
            {server.state === "expired" && server.signIn === "key" && (
              <Button className="btn btn-primary btn-sm" onClick={() => setReconnecting(true)}>
                Reconnect
              </Button>
            )}
            {server.state === "unreachable" && (
              <Button className="btn btn-sm" busy={checking} onClick={() => void check(server.id)}>
                Try again
              </Button>
            )}
            <IconButton label={`Remove ${server.name}`} onClick={() => setAsking(true)}>
              <Trash2 size={13} />
            </IconButton>
          </>
        )}
      </SettingRow>
      {reconnecting && (
        <SettingsSheet title={`Reconnect ${server.name}`} onClose={() => setReconnecting(false)}>
          {(close) => <KeyForm id={server.id} close={close} />}
        </SettingsSheet>
      )}
      {asking && (
        <ConfirmDialog
          title="Remove server?"
          body={`Agents can't use “${server.name}” any more, and its key is deleted from this Mac.`}
          confirmLabel="Remove"
          danger
          busy={removing}
          onConfirm={() => {
            setRemoving(true);
            void remove(server.id).then(() => {
              setRemoving(false);
              setAsking(false);
            });
          }}
          onClose={() => setAsking(false)}
        />
      )}
    </>
  );
}

/** Where a key is made, on its own site. */
type KeyPage = { label: string; url: string };

interface SecretFieldProps {
  label: string;
  page?: KeyPage;
  hint?: ReactNode;
  value: string;
  onChange: (value: string) => void;
}

function SecretField({ label, page, hint, value, onChange }: SecretFieldProps) {
  const id = useId();
  return (
    <div className="field">
      <div className="field-head">
        <label htmlFor={id}>{label}</label>
        {page && <PageButton page={page} />}
      </div>
      <input
        id={id}
        type="password"
        value={value}
        autoComplete="off"
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      {hint && <span id={`${id}-hint`}>{hint}</span>}
    </div>
  );
}

function PageButton({ page }: { page: KeyPage }) {
  return (
    <button type="button" className="text-btn" onClick={() => openLink(page.url).catch(reportError)}>
      {page.label}
    </button>
  );
}

/** Runs what a form sends: busy meanwhile, then what went wrong, by its fields. */
function useSubmit(send: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await send();
    } catch (failure) {
      setError(toAppError(failure).message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, submit };
}

function FormError({ children }: { children: string | null }) {
  return (
    children && (
      <span className="field-error" role="alert">
        {children}
      </span>
    )
  );
}

function KeyForm({ id, page, close }: { id: string; page?: KeyPage; close: () => void }) {
  const connectKey = useMcp((s) => s.connectKey);
  const [key, setKey] = useState("");
  const { busy, error, submit } = useSubmit(() => connectKey(id, key).then(close));

  return (
    <form className="settings-form" onSubmit={(e) => void submit(e)}>
      <SecretField label="API key" page={page} hint="Kept in your Mac's Keychain." value={key} onChange={setKey} />
      <FormError>{error}</FormError>
      <div className="settings-actions">
        <Button type="submit" className="btn btn-primary" busy={busy} disabled={!key.trim()}>
          Connect
        </Button>
      </div>
    </form>
  );
}

interface GoogleFormProps {
  id: string;
  page: KeyPage;
  /** The last one is the sign-in itself, all that is left once there is a client. */
  steps: string[];
  close: () => void;
}

function GoogleForm({ id, page, steps, close }: GoogleFormProps) {
  const kept = useMcp((s) => s.googleClient);
  const waiting = useMcp((s) => s.waiting === id);
  const connectGoogle = useMcp((s) => s.connectGoogle);
  const cancelGoogle = useMcp((s) => s.cancelGoogle);
  const [changing, setChanging] = useState(false);
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const fieldId = useId();
  const asks = !kept || changing;
  const { error, submit } = useSubmit(async () => {
    if (await connectGoogle(id, asks ? { id: clientId, secret } : null)) close();
  });

  // Closing the dialog, or leaving the page, ends a sign-in that is still waiting.
  useEffect(() => () => useMcp.getState().cancelGoogle(), []);

  if (waiting) {
    return (
      <div className="settings-sheet-group">
        <span role="status">Finish signing in in your browser.</span>
        <div className="settings-actions">
          <Button className="btn" onClick={cancelGoogle}>
            Cancel
          </Button>
        </div>
      </div>
    );
  }
  return (
    <form className="settings-form" onSubmit={(e) => void submit(e)}>
      <Steps steps={asks ? steps : steps.slice(-1)} />
      {asks ? (
        <>
          <div className="field">
            <div className="field-head">
              <label htmlFor={fieldId}>Client ID</label>
              <PageButton page={page} />
            </div>
            <input
              id={fieldId}
              value={clientId}
              placeholder="….apps.googleusercontent.com"
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              onChange={(e) => setClientId(e.target.value)}
            />
          </div>
          <SecretField label="Client secret" hint="Kept in your Mac's Keychain." value={secret} onChange={setSecret} />
        </>
      ) : (
        <div className="field-head">
          <span>Uses the Google client you already added.</span>
          <button type="button" className="text-btn" onClick={() => setChanging(true)}>
            Use another
          </button>
        </div>
      )}
      <FormError>{error}</FormError>
      <div className="settings-actions">
        <Button
          type="submit"
          className="btn btn-primary"
          icon={<ExternalLink size={13} />}
          disabled={asks && (!clientId.trim() || !secret.trim())}
        >
          Sign in with Google
        </Button>
      </div>
    </form>
  );
}

function AddForm({ close }: { close: () => void }) {
  const add = useMcp((s) => s.add);
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");
  const { busy, error, submit } = useSubmit(() => add(title, url, key).then(close));
  const titleId = useId();
  const urlId = useId();

  return (
    <form className="settings-form" onSubmit={(e) => void submit(e)}>
      <div className="field">
        <label htmlFor={titleId}>Title</label>
        <input
          id={titleId}
          value={title}
          maxLength={40}
          placeholder="Notion"
          autoFocus
          aria-describedby={`${titleId}-hint`}
          onChange={(e) => setTitle(e.target.value)}
        />
        <span id={`${titleId}-hint`}>What you type after @ is made of it.</span>
      </div>
      <div className="field">
        <label htmlFor={urlId}>URL</label>
        <input
          id={urlId}
          value={url}
          placeholder="https://mcp.example.com/mcp"
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          onChange={(e) => setUrl(e.target.value)}
        />
      </div>
      <SecretField
        label="API key"
        hint="Sent as a Bearer token and kept in your Mac's Keychain. Leave it empty if the server needs none."
        value={key}
        onChange={setKey}
      />
      <FormError>{error}</FormError>
      <div className="settings-actions">
        <button type="button" className="btn" onClick={close}>
          Cancel
        </button>
        <Button type="submit" className="btn btn-primary" busy={busy} disabled={!title.trim() || !url.trim()}>
          Add
        </Button>
      </div>
    </form>
  );
}

function CustomSkeleton() {
  return (
    <Loading label="Loading your servers">
      <SettingList>
        <div className="setting-row">
          <span className="setting-text">
            <SkeletonText widths={["72px", "180px"]} line={18} />
          </span>
        </div>
      </SettingList>
    </Loading>
  );
}
