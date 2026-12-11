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
  role: "view" | "trade" | "admin";
  active: boolean;
  createdAt: string;
  version: number;
}

const ROLE_OPTIONS = [
  { value: "view", label: "view" },
  { value: "trade", label: "trade" },
  { value: "admin", label: "admin" },
];

export default function Users() {
  const me = useCurrentUser();
  const { data, updatedAt, error, reload } = useApi<{ users: UserRecord[] }>("/api/users");
  useWindowStatus({ source: "users", rows: data?.users.length ?? null, updatedAt });

  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [initials, setInitials] = useState("");
  const [role, setRole] = useState("view");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const add = async () => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const r = await api.post<{ user: UserRecord }>("/api/users", { email, username, initials, role });
      setMessage({ kind: "success", text: `Added ${r.user.username} as ${r.user.role}.` });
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
      await api.patch<{ user: UserRecord }>(`/api/users/${encodeURIComponent(u.userId)}`, { version: u.version, ...patch });
      setMessage({ kind: "success", text: `Updated ${u.username}.` });
      reload();
    } catch (err) {
      setMessage({ kind: "error", text: errorText(err, { versioned: true }) });
    } finally {
      setBusy(false);
    }
  };

  const columns: Column<UserRecord>[] = [
    { key: "initials", header: "Initials", render: (u) => u.initials, sortValue: (u) => u.initials },
    { key: "username", header: "Name", render: (u) => u.username, sortValue: (u) => u.username },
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
        <Button disabled={busy || u.userId === me?.userId} onClick={() => void change(u, { active: !u.active })}>
          {u.active ? "Deactivate" : "Reactivate"}
        </Button>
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
        <TextField label="Username" value={username} onChange={setUsername} maxLength={32} />
        <TextField label="Initials" value={initials} onChange={setInitials} maxLength={4} />
        <Select label="Role" value={role} onChange={setRole} options={ROLE_OPTIONS} />
        <Button primary type="submit" disabled={busy}>
          Add person
        </Button>
      </form>
      <p>Also add their email to the Cloudflare Access allow list, or they cannot sign in.</p>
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
