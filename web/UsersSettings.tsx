import { t } from "./i18n";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "./api";
type User = {
  id: number;
  username: string;
  role: "admin" | "user";
  enabled: boolean;
  oidcSubject?: string | null;
};
export function UsersSettings() {
  const [users, setUsers] = useState<User[]>([]),
    [issuer, setIssuer] = useState<string>(),
    [editing, setEditing] = useState<User | null>(null),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [loaded, setLoaded] = useState(false);
  async function refresh() {
    const data = await api<{ items: User[]; oidcIssuer?: string }>(
      "/settings/users",
    );
    setUsers(data.items);
    setIssuer(data.oidcIssuer);
    setLoaded(true);
  }
  useEffect(() => {
    refresh().catch((e) => setError(e.message));
  }, []);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget,
      data = new FormData(form);
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const subject = String(data.get("oidcSubject") ?? "").trim() || null;
      const payload = {
        ...(editing && issuer && subject !== editing.oidcSubject
          ? { oidcSubject: subject }
          : {}),
        username: data.get("username"),
        role: data.get("role"),
        enabled: data.get("enabled") === "on",
        ...(!editing || data.get("password")
          ? { password: data.get("password") }
          : {}),
      };
      await api(editing ? `/settings/users/${editing.id}` : "/settings/users", {
        method: editing ? "PUT" : "POST",
        body: JSON.stringify(payload),
      });
      const me = await api<{ id: number }>("/session").catch(() => null);
      if (!me) {
        window.location.reload();
        return;
      }
      setEditing(null);
      form.reset();
      await refresh();
      setMessage(
        "User saved. Existing sessions for an edited user are signed out.",
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="settings-card">
      <h2>{t("Users")}</h2>
      <p className="muted">
        {t(
          "Admins manage users and server settings. Users browse, download, and manage their own account and API keys.",
        )}
      </p>
      <ul className="api-key-list">
        {users.map((user) => (
          <li key={user.id}>
            <span>
              <strong>{user.username}</strong> ·{" "}
              {user.role === "admin" ? t("Administrator") : t("User")} ·{" "}
              {user.enabled ? t("Active") : t("Disabled")}
              {user.oidcSubject && " · SSO"}
            </span>
            <button
              className="text-button"
              disabled={busy}
              onClick={() => {
                setEditing(user);
                setError("");
                setMessage("");
              }}
            >
              {t("Edit")}
            </button>
          </li>
        ))}
      </ul>
      <h3>
        {editing ? t("Edit {0}", { 0: editing.username }) : t("Create user")}
      </h3>
      <form key={editing?.id ?? "new"} onSubmit={submit}>
        <fieldset className="nntp-fields" disabled={busy || !loaded}>
          <label>
            {t("Username")}
            <input
              name="username"
              defaultValue={editing?.username ?? ""}
              required
              maxLength={200}
              autoComplete="off"
            />
          </label>
          <label>
            {editing ? t("New password (optional)") : t("Password")}
            <input
              type="password"
              name="password"
              required={!editing}
              minLength={16}
              maxLength={1024}
              autoComplete="new-password"
            />
            <small>{t("At least 16 characters.")}</small>
          </label>
          <label>
            {t("Role")}
            <select name="role" defaultValue={editing?.role ?? "user"}>
              <option value="user">{t("User")}</option>
              <option value="admin">{t("Administrator")}</option>
            </select>
          </label>
          {editing && issuer && (
            <label>
              {t("SSO ID (sub)")}
              <input
                name="oidcSubject"
                defaultValue={editing.oidcSubject ?? ""}
                maxLength={255}
                autoComplete="off"
                spellCheck={false}
              />
              <small>
                {t("Enter the exact subject from {issuer}. Clear to unlink.", {
                  issuer,
                })}
              </small>
            </label>
          )}
          <label className="checkbox-field">
            <input
              name="enabled"
              type="checkbox"
              defaultChecked={editing?.enabled ?? true}
            />
            {t("Active account")}
          </label>
          {editing && (
            <p className="field-help">
              {t(
                "Disabling an account signs out its sessions and revokes its API keys. It can be enabled again later.",
              )}
            </p>
          )}
          <div className="settings-actions">
            <button className="primary">
              {busy
                ? t("Saving…")
                : editing
                  ? t("Save user")
                  : t("Create user")}
            </button>
            {editing && (
              <button
                type="button"
                className="secondary"
                onClick={() => setEditing(null)}
              >
                {t("Cancel")}
              </button>
            )}
          </div>
        </fieldset>
      </form>
      {error && (
        <p role="alert" className="error">
          {t(error)}
        </p>
      )}
      {message && (
        <p role="status" className="success">
          {t(message)}
        </p>
      )}
    </section>
  );
}
