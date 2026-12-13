import { useEffect, useState } from "react";
import { permissions, type Permission } from "../src/permission-types";
import { api } from "./api";
import { t } from "./i18n";
type Group = {
  id: number;
  name: string;
  permissions: Permission[];
  members: number;
};
type User = {
  id: number;
  username: string;
  role: string;
  groupId: number | null;
};
export function SecurityGroups() {
  const [data, setData] = useState<{ items: Group[]; users: User[] }>({
      items: [],
      users: [],
    }),
    [id, setId] = useState<number | undefined>(),
    [name, setName] = useState(""),
    [rights, setRights] = useState<Permission[]>([...permissions]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function load() {
    setData(await api("/settings/groups"));
  }
  useEffect(() => {
    void load().catch((e) => setError(e.message));
  }, []);
  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await work();
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const labels: Record<Permission, string> = {
    browse: "Browse spots",
    download: "Download NZBs",
    queue: "Manage download queue",
    publish: "Publish spots",
    comment: "Post comments",
    report: "Report spots",
    filters: "Manage saved filters",
    api: "Use API keys",
  };
  return (
    <section className="settings-card">
      <h2>{t("Security groups")}</h2>
      <p>
        {t(
          "Groups restrict regular users. Administrators retain full access. No group means all regular-user permissions.",
        )}
      </p>
      {error && (
        <p className="error" role="alert">
          {t(error)}
        </p>
      )}
      <ul className="api-key-list">
        {data.items.map((g) => (
          <li key={g.id}>
            <strong>{g.name}</strong>
            <button
              className="secondary"
              disabled={busy}
              onClick={() => {
                setId(g.id);
                setName(g.name);
                setRights(g.permissions);
              }}
            >
              {t("Edit")}
            </button>
            <button
              className="secondary"
              disabled={busy || g.members > 0}
              onClick={() =>
                void run(() =>
                  api(`/settings/groups/${g.id}`, { method: "DELETE" }),
                )
              }
            >
              {t("Delete")}
            </button>
          </li>
        ))}
      </ul>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await api(`/settings/groups${id ? `/${id}` : ""}`, {
              method: id ? "PUT" : "POST",
              body: JSON.stringify({ name, permissions: rights }),
            });
            setId(undefined);
            setName("");
            setRights([...permissions]);
          });
        }}
      >
        <fieldset disabled={busy}>
          <label>
            {t("Group name")}
            <input
              value={name}
              maxLength={80}
              required
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          {permissions.map((p) => (
            <label className="checkbox-field" key={p}>
              <input
                type="checkbox"
                checked={rights.includes(p)}
                onChange={(e) =>
                  setRights((r) =>
                    e.target.checked ? [...r, p] : r.filter((v) => v !== p),
                  )
                }
              />
              {t(labels[p])}
            </label>
          ))}
          <div className="settings-actions">
            <button>{t("Save group")}</button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setId(undefined);
                setName("");
                setRights([...permissions]);
              }}
            >
              {t("New group")}
            </button>
          </div>
        </fieldset>
      </form>
      <h3>{t("Group membership")}</h3>
      {data.users
        .filter((u) => u.role === "user")
        .map((u) => (
          <label key={u.id}>
            {u.username}
            <select
              value={u.groupId ?? ""}
              disabled={busy}
              onChange={(e) => {
                const groupId = e.target.value ? Number(e.target.value) : null;
                void run(() =>
                  api("/settings/group-member", {
                    method: "PUT",
                    body: JSON.stringify({ userId: u.id, groupId }),
                  }),
                );
              }}
            >
              <option value="">{t("No group")}</option>
              {data.items.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
        ))}
    </section>
  );
}
