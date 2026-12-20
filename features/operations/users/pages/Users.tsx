import { useState } from "react";
import { api, errorText, useApi } from "@shared/api";
import { useCurrentUser } from "@shared/auth";
import { formatDate } from "@shared/format";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  FormMessage,
  LoadingRows,
  Select,
  TextField,
  useWindowStatus,
  type Column,
} from "@shared/ui";

interface UserRecord {
  userId: string;
  email: string;
  username: string;
  initials: string;
  role: "view" | "research" | "trade" | "pm" | "admin";
  active: boolean;
  createdAt: string;
  version: number;
}

interface AccessSyncConfigStatus {
  configured: boolean;
  mode: "group" | "policy" | null;
}

interface AccessSyncResult {
  configured: boolean;
  synced: boolean;
  action: string;
  message: string;
}

const ROLE_OPTIONS = [
  { value: "view", label: "view — read-only" },
  { value: "research", label: "research — shared research" },
  { value: "trade", label: "trade — propose trades" },
  { value: "pm", label: "pm — Portfolio Manager" },
  { value: "admin", label: "admin — full admin" },
];

export default function Users() {
  const me = useCurrentUser();
  const { data, updatedAt, error, reload } = useApi<{ users: UserRecord[] }>("/api/users");
  const accessStatus = useApi<AccessSyncConfigStatus>("/api/users/access-status");
  useWindowStatus({ source: "users", rows: data?.users.length ?? null, updatedAt });

  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [initials, setInitials] = useState("");
  const [role, setRole] = useState("view");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const accessConfigured = accessStatus.data?.configured === true;
  const accessMode = accessStatus.data?.mode ?? null;

  const add = async () => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const r = await api.post<{ user: UserRecord; accessSync?: AccessSyncResult }>("/api/users", { email, username, initials, role });
      const syncNote = r.accessSync?.configured
        ? r.accessSync.synced
          ? ` ${r.accessSync.message}`
          : ` Warning: Cloudflare Access sync failed (${r.accessSync.message}).`
        : "";
      setMessage({
        kind: r.accessSync?.configured && !r.accessSync.synced ? "error" : "success",
        text: `Added ${r.user.username} as ${r.user.role}.${syncNote}`,
      });
      setEmail("");
      setUsername("");
      setInitials("");
      setRole("view");
      reload();
    } catch (err) {
      setMessage({ kind: "error", text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const change = async (u: UserRecord, patch: { role?: string; active?: boolean }) => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const r = await api.patch<{ user: UserRecord; accessSync?: AccessSyncResult }>(`/api/users/${encodeURIComponent(u.userId)}`, {
        version: u.version,
        ...patch,
      });
      const syncNote = r.accessSync?.configured
        ? r.accessSync.synced
          ? ` ${r.accessSync.message}`
          : ` Warning: Cloudflare Access sync failed (${r.accessSync.message}).`
        : "";
      setMessage({
        kind: r.accessSync?.configured && !r.accessSync.synced ? "error" : "success",
        text: `Updated ${u.username}.${syncNote}`,
      });
      reload();
    } catch (err) {
      setMessage({ kind: "error", text: errorText(err, { versioned: true }) });
    } finally {
      setBusy(false);
    }
  };

  const syncAccess = async (target?: { email: string; allow: boolean }) => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const r = await api.post<{ accessSync: AccessSyncResult }>("/api/users/access-sync", target ?? {});
      setMessage({ kind: "success", text: r.accessSync.message });
    } catch (err) {
      setMessage({ kind: "error", text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const columns: Column<UserRecord>[] = [
    { key: "initials", header: "Initials", render: (u) => u.initials, sortValue: (u) => u.initials },
    { key: "username", header: "Username", render: (u) => u.username, sortValue: (u) => u.username },
    { key: "email", header: "Email", render: (u) => u.email, sortValue: (u) => u.email },
    {
      key: "role",
      header: "Role",
      render: (u) => (
        <select
          className="ui-input"
          aria-label={`Role for ${u.username}`}
          value={u.role}
          disabled={busy || u.userId === me?.userId}
          onChange={(e) => void change(u, { role: e.target.value })}
        >
          {ROLE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ),
      sortValue: (u) => u.role,
    },
    { key: "status", header: "Status", render: (u) => (u.active ? "Active" : "Inactive"), sortValue: (u) => (u.active ? 0 : 1) },
    { key: "added", header: "Added", render: (u) => formatDate(u.createdAt), sortValue: (u) => u.createdAt },
    {
      key: "actions",
      header: "",
      render: (u) => (
        <div className="rs-actions">
          {accessConfigured && u.active && (
            <Button disabled={busy} onClick={() => void syncAccess({ email: u.email, allow: true })}>
              Allow in Access
            </Button>
          )}
          <Button disabled={busy || u.userId === me?.userId} onClick={() => void change(u, { active: !u.active })}>
            {u.active ? "Deactivate" : "Reactivate"}
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="page">
      <h2 className="page__subheading">Add person</h2>
      <form
        className="ui-form"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <TextField label="Email" value={email} onChange={setEmail} />
        <TextField
          label="Username"
          value={username}
          onChange={setUsername}
          maxLength={32}
          hint="Unique short handle shown in trade logs (a-z, 0-9, . _ -), e.g. jayden or j.smith."
        />
        <TextField label="Initials" value={initials} onChange={setInitials} maxLength={4} />
        <Select label="Role" value={role} onChange={setRole} options={ROLE_OPTIONS} />
        <Button primary type="submit" disabled={busy}>
          Add person
        </Button>
      </form>
      <div className="rs-card">
        {accessConfigured ? (
          <div className="rs-head">
            <span className="rs-note">
              Cloudflare Access auto-sync is <strong>active</strong> ({accessMode === "group" ? "Access Group" : "App Policy"}). Adding,
              deactivating, or reactivating users updates the allowlist automatically.
            </span>
            <Button disabled={busy} onClick={() => void syncAccess()}>
              Sync all active users to Access
            </Button>
          </div>
        ) : (
          <p className="rs-note">
            Also add their email to the Cloudflare Access allow list, or they cannot sign in. To automate this from the app (admin only), set
            Worker secrets <code>CF_ACCESS_API_TOKEN</code>, <code>CF_ACCOUNT_ID</code>, and <code>CF_ACCESS_GROUP_ID</code> (or{" "}
            <code>CF_ACCESS_APP_ID</code> + <code>CF_ACCESS_POLICY_ID</code>) via <code>wrangler secret put</code>.
          </p>
        )}
      </div>
      <FormMessage kind={message?.kind ?? "info"}>{message?.text ?? ""}</FormMessage>
      {error && !data ? (
        <ErrorState message="Could not load users." details={error.message} onRetry={reload} />
      ) : !data ? (
        <LoadingRows />
      ) : data.users.length === 0 ? (
        <EmptyState>No users yet. Add the first person above.</EmptyState>
      ) : (
        <DataTable label="Users" columns={columns} rows={data.users} rowKey={(u) => u.userId} />
      )}
    </div>
  );
}
