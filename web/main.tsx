import { version } from "../package.json";
import { UserStyle } from "./Appearance";
import { NotificationsPage } from "./NotificationsPage";
import { PublishSpotPage } from "./PublishSpotPage";
import { DownloadQueue } from "./DownloadQueue";
import { DownloadHistory } from "./DownloadHistory";
import { StatisticsPage } from "./StatisticsPage";
import { useUnreadCounts, UnreadBadge, MarkAllRead } from "./UnreadNavigation";
import { t } from "./i18n";
import { LanguagePicker } from "./LanguagePicker";
import {
  useLanguage,
  setLanguage,
  browserLanguage,
  getLanguage,
  locale,
} from "./i18n";
import type { Language } from "../src/languages";
import { LibraryTools, type SavedQuery } from "./LibraryTools";
import { ModerationPage } from "./ModerationPage";
import { SpotList, emptyListFilters, type ListFilters } from "./SpotList";
import { SyncStatus } from "./SyncStatus";
import { SetupPage } from "./SetupPage";
import type { GeneralSettings } from "../src/installation";
import {
  StrictMode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import type { FormEvent } from "react";
import { categories } from "../src/types";
import type { SpotPage, RetrievalState, SpotSort } from "../src/types";
import { categoryTree } from "../src/categories";
import { api } from "./api";

import { SettingsPage } from "./SettingsPage";
import { PostPage } from "./PostPage";
import "./style.css";

function Brand() {
  return (
    <a className="brand" href="#">
      <span className="brand-mark">
        S<span>↗</span>
      </span>
      <span>
        SWeb<span className="brand-next">Next</span>
        <small>{t("AN MKVibe.app PRODUCT")}</small>
      </span>
    </a>
  );
}
function readRoute() {
  try {
    return decodeURIComponent(window.location.hash.slice(1));
  } catch {
    return "";
  }
}
function App() {
  useLanguage();
  const [route, setRoute] = useState(readRoute);
  const [postBackHref, setPostBackHref] = useState("#");
  const [dark, setDark] = useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }, [dark]);
  const [sso, setSso] = useState(false);
  const [setupRequired, setSetupRequired] = useState(false);
  const [role, setRole] = useState<"admin" | "user">("user");
  const [username, setUsername] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<number | undefined>();
  const [type, setType] = useState("");
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [libraryView, setLibraryView] = useState<"list" | "posters">("list");
  const [viewSaving, setViewSaving] = useState(false);
  const [viewReady, setViewReady] = useState(false);
  useEffect(() => {
    if (!username) return;
    const controller = new AbortController();
    setViewReady(false);
    setLibraryView("list");
    api<{ view: "list" | "posters" }>("/settings/library", {
      signal: controller.signal,
    })
      .then((value) => {
        if (!controller.signal.aborted) {
          setLibraryView(value.view);
          setViewReady(true);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [username]);
  async function changeLibraryView(view: "list" | "posters") {
    setViewSaving(true);
    setError("");
    try {
      await api("/settings/library", {
        method: "PUT",
        body: JSON.stringify({ view }),
      });
      listPosition.current = null;
      setLibraryView(view);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setViewSaving(false);
    }
  }
  const [sort, setSort] = useState<SpotSort>("date");
  const [direction, setDirection] = useState<"asc" | "desc">("desc");
  const [listFilters, setListFilters] = useState<ListFilters>(emptyListFilters);
  function applyListFilters(value: ListFilters) {
    setListFilters(value);
    setOffset(0);
  }
  function sortList(value: SpotSort) {
    setDirection(
      sort === value
        ? direction === "asc"
          ? "desc"
          : "asc"
        : value === "date"
          ? "desc"
          : "asc",
    );
    setSort(value);
    setOffset(0);
  }
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [unreadRevision, setUnreadRevision] = useState(0);
  const unread = useUnreadCounts(username, unreadRevision, refresh);
  const [page, setPage] = useState<SpotPage | null>(null);
  const [states, setStates] = useState<RetrievalState[]>([]);
  useEffect(() => {
    const change = () => {
      setRoute(readRoute());
    };
    const previousRestoration = window.history.scrollRestoration;
    window.history.scrollRestoration = "manual";
    window.addEventListener("hashchange", change);
    return () => {
      window.removeEventListener("hashchange", change);
      window.history.scrollRestoration = previousRestoration;
    };
  }, []);
  useEffect(() => {
    api<{ required: boolean; sso?: boolean }>("/setup")
      .then(async (setup) => {
        setSetupRequired(setup.required);
        setSso(Boolean(setup.sso));
        const url = new URL(window.location.href);
        if (url.searchParams.get("sso") === "failed") {
          setError(
            "SSO sign-in failed. Check your account link with an administrator.",
          );
          url.searchParams.delete("sso");
          window.history.replaceState(null, "", url);
        }
        if (!setup.required) {
          const user = await api<{
            username: string;
            role: "admin" | "user";
            language: Language | null;
          }>("/session");
          setLanguage(user.language ?? getLanguage());
          setUsername(user.username);
          setRole(user.role);
        }
      })
      .catch((error) => {
        if (error.status !== 401) setError(error.message);
      })
      .finally(() => setChecking(false));
  }, []);
  useEffect(() => {
    if (username)
      api<Pick<GeneralSettings, "theme">>("/settings/theme")
        .then((value) =>
          setDark(
            value.theme === "system"
              ? window.matchMedia("(prefers-color-scheme: dark)").matches
              : value.theme === "dark",
          ),
        )
        .catch((error) => setError(error.message));
  }, [username]);
  async function toggleTheme() {
    const next = !dark;
    try {
      await api("/settings/theme", {
        method: "PUT",
        body: JSON.stringify({ theme: next ? "dark" : "light" }),
      });
      setDark(next);
    } catch (error) {
      setError((error as Error).message);
    }
  }
  const subcategories = [type, ...Object.values(filters)]
    .filter(Boolean)
    .join(",");
  const [classic, setClassic] = useState("");
  function currentQuery(): SavedQuery {
    const params = new URLSearchParams();
    if (classic) params.set("classic", classic);
    if (search) params.set("q", search);
    if (category !== undefined) params.set("category", String(category));
    if (subcategories) params.set("subcategories", subcategories);
    params.set("sort", sort);
    params.set("direction", direction);
    for (const key of [
      "poster",
      "genre",
      "from",
      "until",
      "minComments",
      "state",
    ] as const)
      if (listFilters[key]) params.set(key, listFilters[key]);
    if (listFilters.minMiB)
      params.set(
        "minSize",
        BigInt(Math.round(Number(listFilters.minMiB) * 1048576)).toString(),
      );
    if (listFilters.maxMiB)
      params.set(
        "maxSize",
        BigInt(Math.round(Number(listFilters.maxMiB) * 1048576)).toString(),
      );
    return Object.fromEntries(params);
  }
  function applySavedQuery(value: SavedQuery) {
    setClassic(String(value.classic ?? ""));
    const categoryId =
      value.category === undefined ? undefined : Number(value.category);
    setCategory(categoryId);
    const codes = String(value.subcategories ?? "").split(",");
    const tree = categoryTree.find((c) => c.id === categoryId);
    setType(tree?.types.find((t) => codes.includes(t.code))?.code ?? "");
    setFilters(
      Object.fromEntries(
        (tree?.facets ?? []).map((f) => [
          f.code,
          f.options.find((o) => codes.includes(o.code))?.code ?? "",
        ]),
      ),
    );
    setSearch(String(value.q ?? ""));
    setQ(String(value.q ?? ""));
    setSort((value.sort ?? "date") as SpotSort);
    setDirection(value.direction === "asc" ? "asc" : "desc");
    const next = { ...emptyListFilters };
    for (const key of [
      "poster",
      "genre",
      "from",
      "until",
      "minComments",
      "state",
    ] as const) {
      if (value[key] !== undefined)
        Object.assign(next, { [key]: String(value[key]) });
    }
    if (value.minSize !== undefined)
      next.minMiB = String(Number(value.minSize) / 1048576);
    if (value.maxSize !== undefined)
      next.maxMiB = String(Number(value.maxSize) / 1048576);
    setListFilters(next);
    setOffset(0);
  }
  const listKey = JSON.stringify([
    classic,
    username,
    role,
    search,
    category,
    subcategories,
    sort,
    direction,
    listFilters,
    offset,
    refresh,
  ]);
  const loadedListKey = useRef<string | null>(null);
  const listPosition = useRef<{ key: string; x: number; y: number } | null>(
    null,
  );
  function rememberListPosition() {
    listPosition.current = {
      key: listKey,
      x: window.scrollX,
      y: window.scrollY,
    };
  }
  // Restore only after the cached results are mounted, so the document has its
  // original height. Keep the same results when returning from a post.
  const lastScrollView = useRef("");
  useLayoutEffect(() => {
    const view = JSON.stringify(
      route ? [route] : [route, listKey, libraryView],
    );
    if (lastScrollView.current === view) return;
    lastScrollView.current = view;
    if (route) {
      window.scrollTo({ left: 0, top: 0, behavior: "instant" });
      return;
    }
    const saved = listPosition.current;
    if (saved?.key === listKey && loadedListKey.current === listKey)
      window.scrollTo({ left: saved.x, top: saved.y, behavior: "instant" });
    else window.scrollTo({ left: 0, top: 0, behavior: "instant" });
  }, [route, listKey, page, libraryView]);
  useEffect(() => {
    if (!username || route || loadedListKey.current === listKey) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const params = new URLSearchParams(
      Object.entries(currentQuery()).map(([k, v]) => [k, String(v)]),
    );
    params.set("limit", "50");
    params.set("offset", String(offset));
    Promise.all([
      classic
        ? api<SpotPage>("/spots/search", {
            method: "POST",
            body: JSON.stringify(Object.fromEntries(params)),
            signal: controller.signal,
          })
        : api<SpotPage>(`/spots?${params}`, { signal: controller.signal }),
      role === "admin"
        ? api<{ states: RetrievalState[] }>("/retrieval", {
            signal: controller.signal,
          })
        : Promise.resolve({ states: [] as RetrievalState[] }),
    ])
      .then(([result, retrieval]) => {
        if (controller.signal.aborted) return;
        loadedListKey.current = listKey;
        setPage(result);
        setStates(retrieval.states);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setPage(null);
        if (error.status === 401) setUsername(null);
        else setError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [
    username,
    role,
    route,
    search,
    category,
    subcategories,
    offset,
    refresh,
    listKey,
    sort,
    direction,
    listFilters,
  ]);
  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setLoading(true);
    try {
      const user = await api<{
        username: string;
        role: "admin" | "user";
        language: Language | null;
      }>("/session", {
        method: "POST",
        body: JSON.stringify(
          Object.fromEntries(new FormData(event.currentTarget)),
        ),
      });
      setLanguage(user.language ?? getLanguage());
      setUsername(user.username);
      setRole(user.role);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setLoading(false);
    }
  }
  async function logout() {
    try {
      await api("/logout", { method: "POST" });
      setUsername(null);
      setLanguage(browserLanguage());
      setPage(null);
      loadedListKey.current = null;
      listPosition.current = null;
      setError("");
    } catch (error) {
      setError((error as Error).message);
    }
  }
  function chooseCategory(id: number | undefined, code = "") {
    setCategory(id);
    setType(code);
    setFilters({});
    setOffset(0);
    window.location.hash = "";
  }
  const currentCategory = categoryTree.find((item) => item.id === category);
  const currentType = currentCategory?.types.find((item) => item.code === type);
  if (checking)
    return (
      <div className="boot" role="status">
        <Brand />
        <p>{t("Opening your library…")}</p>
      </div>
    );
  if (setupRequired)
    return (
      <SetupPage
        onComplete={() => {
          setSetupRequired(false);
          setError("");
        }}
      />
    );
  if (!username)
    return (
      <main className="login">
        <section className="login-form">
          <Brand />
          <div className="login-inner">
            <LanguagePicker />
            <p className="eyebrow">{t("YOUR NEXT DISCOVERY STARTS HERE")}</p>
            <h1>
              {t("Welcome to")}
              <br />
              {t("your corner")}
              <br />
              {t("of Usenet")}
              <span className="accent">.</span>
            </h1>
            <p className="muted">{t("Discover what’s new on Usenet.")}</p>
            <form onSubmit={login}>
              <label>
                {t("Username")}
                <input
                  name="username"
                  autoComplete="username"
                  required
                  autoFocus
                />
              </label>
              <label>
                {t("Password")}
                <input
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                />
              </label>
              {error && (
                <p role="alert" className="error">
                  {t(error)}
                </p>
              )}
              <button className="primary" disabled={loading}>
                {loading ? t("Signing in…") : t("Open my library →")}
              </button>
              {sso && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => window.location.assign("/api/oidc/login")}
                >
                  {t("Sign in with SSO")}
                </button>
              )}
            </form>
          </div>
          <p className="login-footer">
            {t("Built for discovery. Made by")}{" "}
            <a
              href="https://mkvibe.app"
              target="_blank"
              rel="noopener noreferrer"
            >
              MKVibe.app ↗
            </a>
          </p>
        </section>
        <section className="login-art" aria-hidden="true">
          <div className="art-grid" />
          <div className="art-orb" />
          <div className="art-word">
            {t("DISCOVER")}
            <br />
            <span>{t("WHAT’S NEXT.")}</span>
          </div>
          <div className="art-bottom">
            <span>{t("YOUR SERVER. YOUR LIBRARY.")}</span>
            <span>SW / NEXT</span>
          </div>
        </section>
      </main>
    );
  return (
    <div className="shell">
      <UserStyle username={username ?? ""} route={route} />
      <aside className="sidebar">
        <Brand />
        <div className="workspace-label">
          <span className="status-dot" />
          {t("PERSONAL LIBRARY")}
        </div>
        <nav aria-label={t("Categories")}>
          <button
            className={`nav-item ${category === undefined && !route ? "active" : ""}`}
            onClick={() => chooseCategory(undefined)}
          >
            <span className="nav-icon">▦</span>
            {t("All discoveries")}
            <UnreadBadge count={unread?.total} />
            <span className="nav-arrow">↗</span>
          </button>
          <p className="nav-label">
            {t("CATEGORIES")}
            <span className="nav-count-label">{t("Unread")}</span>
          </p>
          {categoryTree.map((item) => (
            <div key={item.id}>
              <button
                className={`nav-item ${category === item.id && !type && !route ? "active" : ""}`}
                onClick={() => chooseCategory(item.id)}
              >
                <span className="nav-icon">
                  {["▧", "♫", "◇", "⌘"][item.id]}
                </span>
                {t(item.name)}
                <UnreadBadge
                  count={unread ? (unread.categories[item.id] ?? 0) : undefined}
                />
                <span className="nav-arrow">
                  {category === item.id ? "−" : "+"}
                </span>
              </button>
              {category === item.id && (
                <div className="subnav">
                  {item.types.map((child) => (
                    <button
                      key={child.code}
                      className={type === child.code && !route ? "active" : ""}
                      onClick={() => chooseCategory(item.id, child.code)}
                    >
                      {t(child.name)}
                      <UnreadBadge
                        count={
                          unread
                            ? (unread.types[`${item.id}:${child.code}`] ?? 0)
                            : undefined
                        }
                      />
                    </button>
                  ))}
                  {item.facets.map((facet) => {
                    const options = facet.options.filter(
                      (option) => !type || option.types.includes(type),
                    );
                    if (!options.length) return null;
                    const selected = options.find(
                      (option) => option.code === filters[facet.code],
                    );
                    return (
                      <details
                        className="subcategory-group"
                        key={`${type}:${facet.code}`}
                      >
                        <summary>
                          {t(facet.name)}
                          {selected && (
                            <span className="subcategory-selection">
                              {t(selected.name)}
                            </span>
                          )}
                        </summary>
                        <div className="subcategory-options">
                          <button
                            className={!selected ? "active" : ""}
                            aria-pressed={!selected}
                            onClick={() => {
                              setFilters((previous) => ({
                                ...previous,
                                [facet.code]: "",
                              }));
                              setOffset(0);
                              window.location.hash = "";
                            }}
                          >
                            {t("All {facet}", {
                              facet: t(facet.name).toLocaleLowerCase(),
                            })}
                          </button>
                          {options.map((option) => (
                            <button
                              key={option.code}
                              className={
                                selected?.code === option.code ? "active" : ""
                              }
                              aria-pressed={selected?.code === option.code}
                              onClick={() => {
                                setFilters((previous) => ({
                                  ...previous,
                                  [facet.code]: option.code,
                                }));
                                setOffset(0);
                                window.location.hash = "";
                              }}
                            >
                              {t(option.name)}
                            </button>
                          ))}
                        </div>
                      </details>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
          <MarkAllRead key={username} onDone={() => setRefresh((n) => n + 1)} />
          <p className="nav-label">{t("WORKSPACE")}</p>
          <a
            className={`nav-item ${route === "downloads" ? "active" : ""}`}
            href="#downloads"
          >
            <span className="nav-icon" aria-hidden="true">
              ↓
            </span>
            {t("My downloads")}
          </a>
          <a
            className={`nav-item ${route === "publish" ? "active" : ""}`}
            href="#publish"
          >
            <span>＋</span>
            {t("Publish a spot")}
          </a>
          <a
            className={`nav-item ${route === "queue" ? "active" : ""}`}
            href="#queue"
          >
            <span className="nav-icon" aria-hidden="true">
              ⇣
            </span>
            {t("Download queue")}
          </a>
          <a
            className={`nav-item ${route === "statistics" ? "active" : ""}`}
            href="#statistics"
          >
            <span className="nav-icon" aria-hidden="true">
              ▥
            </span>
            {t("Statistics")}
          </a>
          <a
            className={`nav-item ${route === "settings" ? "active" : ""}`}
            href="#settings"
          >
            <span className="nav-icon">⚙</span>
            {t("Settings")}
          </a>
          <a
            className={`nav-item ${route === "notifications" ? "active" : ""}`}
            href="#notifications"
          >
            <span aria-hidden="true">♧</span>
            {t("Notifications")}
          </a>
          <a
            className={`nav-item ${route === "moderation" ? "active" : ""}`}
            href="#moderation"
          >
            {t("Blokkades")}
            {role === "admin" ? " " + t("& moderation") : ""}
          </a>
        </nav>
        <div className="sidebar-bottom">
          <div className="product-signature">
            MK<span>Vibe</span>
            <small>.app</small>
          </div>
          <p>{t("Independent by design.")}</p>
          <a
            href="https://mkvibe.app"
            target="_blank"
            rel="noopener noreferrer"
          >
            {t("Explore MKVibe.app ↗")}
          </a>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <div className="breadcrumb">
            {t("Workspace")} <span>/</span>{" "}
            <strong>
              {route === "notifications"
                ? t("Notifications")
                : route === "publish" || route.startsWith("publish=")
                  ? t("Publish a spot")
                  : route === "queue"
                    ? t("Download queue")
                    : route === "settings"
                      ? t("Settings")
                      : route === "downloads"
                        ? t("My downloads")
                        : route === "statistics"
                          ? t("Statistics")
                          : route.startsWith("post=")
                            ? t("Post")
                            : t(
                                currentType?.name ??
                                  currentCategory?.name ??
                                  "Discover",
                              )}
            </strong>
          </div>
          <div className="topbar-right">
            <LanguagePicker signedIn />
            <button
              className="theme-toggle"
              aria-label={t("Dark mode")}
              aria-pressed={dark}
              onClick={toggleTheme}
            >
              {dark ? t("☀ Light mode") : t("☾ Dark mode")}
            </button>
            <span className="version-pill">v{version}</span>
            <span className="user-avatar">
              {username.slice(0, 1).toUpperCase()}
            </span>
            <span className="user-name">{username}</span>
            <button className="text-button" onClick={logout}>
              {t("Sign out")}
            </button>
          </div>
        </header>
        <main className="content">
          <div hidden={route !== "downloads"}>
            <DownloadHistory
              key={username}
              active={route === "downloads"}
              onOpen={() => setPostBackHref("#downloads")}
            />
          </div>
          {route === "notifications" ? (
            <NotificationsPage onApply={applySavedQuery} />
          ) : route === "downloads" ? null : route === "queue" ? (
            <DownloadQueue isAdmin={role === "admin"} />
          ) : route === "publish" || route.startsWith("publish=") ? (
            <PublishSpotPage
              key={route}
              source={route.startsWith("publish=") ? route.slice(8) : undefined}
            />
          ) : route === "settings" ? (
            <SettingsPage
              isAdmin={role === "admin"}
              onLibraryChange={() => setRefresh((n) => n + 1)}
            />
          ) : route === "statistics" ? (
            <StatisticsPage />
          ) : route === "moderation" ? (
            <ModerationPage
              isAdmin={role === "admin"}
              onChange={() => setRefresh((n) => n + 1)}
            />
          ) : route.startsWith("post=") ? (
            <PostPage
              backHref={postBackHref}
              onRead={() => setUnreadRevision((n) => n + 1)}
              key={route}
              id={route.slice(5)}
              onModeration={() => setRefresh((n) => n + 1)}
            />
          ) : (
            <>
              <div className="library-toolbar">
                <h1 className="visually-hidden">
                  {t(currentType?.name ?? currentCategory?.name ?? "Library")}
                </h1>
                <button
                  className="secondary"
                  disabled={loading}
                  onClick={() => setRefresh((n) => n + 1)}
                >
                  {t("↻ Refresh library")}
                </button>
              </div>
              <div className="overview-grid library-overview">
                <div className="overview-card">
                  <div className="card-label">
                    {search || category !== undefined
                      ? t("MATCHING SPOTS")
                      : t("IN YOUR LIBRARY")}
                    <span>↗</span>
                  </div>
                  <strong>{page?.total.toLocaleString(locale()) ?? "—"}</strong>
                  <p>
                    {search || category !== undefined
                      ? t("Based on your current filters")
                      : t("Discoveries waiting to be explored")}
                  </p>
                </div>
                <SyncStatus />
              </div>
              <form
                className="search-bar"
                onSubmit={(event) => {
                  event.preventDefault();
                  setSearch(q.trim());
                  setOffset(0);
                }}
              >
                <span aria-hidden="true">⌕</span>
                <input
                  aria-label={t("Search spots")}
                  placeholder={t("Search titles, posters, or tags…")}
                  value={q}
                  onChange={(event) => setQ(event.target.value)}
                  maxLength={200}
                />
                <button className="primary">
                  {t("Search")} <span aria-hidden="true">↗</span>
                </button>
              </form>
              {currentCategory && (
                <div className="filter-bar">
                  <span>{t("Refine by")}</span>
                  {currentCategory.facets.map((facet) => {
                    const options = facet.options.filter(
                      (option) => !type || option.types.includes(type),
                    );
                    return options.length ? (
                      <select
                        aria-label={t(facet.name)}
                        key={facet.code}
                        value={filters[facet.code] ?? ""}
                        onChange={(event) => {
                          setFilters({
                            ...filters,
                            [facet.code]: event.target.value,
                          });
                          setOffset(0);
                        }}
                      >
                        <option value="">
                          {t("All {facet}", {
                            facet: t(facet.name).toLocaleLowerCase(),
                          })}
                        </option>
                        {options.map((option) => (
                          <option key={option.code} value={option.code}>
                            {t(option.name)}
                          </option>
                        ))}
                      </select>
                    ) : null;
                  })}
                  {Object.values(filters).some(Boolean) && (
                    <button
                      className="text-button"
                      onClick={() => {
                        setFilters({});
                        setOffset(0);
                      }}
                    >
                      {t("Clear filters ×")}
                    </button>
                  )}
                </div>
              )}
              {search && (
                <button
                  className="filter-pill"
                  onClick={() => {
                    setSearch("");
                    setQ("");
                    setOffset(0);
                  }}
                >
                  {t("Search:")} {search} ×
                </button>
              )}
              {error && (
                <p className="error" role="alert">
                  {t(error)}
                </p>
              )}
              <section
                className="results"
                aria-label={t("Spot results")}
                aria-busy={loading}
              >
                <div className="section-heading">
                  <h2>
                    {t("Ontdek je bibliotheek")}{" "}
                    <span className="count-badge">
                      {page?.total.toLocaleString(locale()) ?? 0}
                    </span>
                  </h2>
                  <div
                    className="library-view-switch"
                    role="group"
                    aria-label={t("Bibliotheekweergave")}
                  >
                    <button
                      type="button"
                      aria-pressed={libraryView === "list"}
                      disabled={viewSaving || !viewReady}
                      onClick={() => void changeLibraryView("list")}
                    >
                      <span aria-hidden="true">☰</span> {t("Lijst")}
                    </button>
                    <button
                      type="button"
                      aria-pressed={libraryView === "posters"}
                      disabled={viewSaving || !viewReady}
                      onClick={() => void changeLibraryView("posters")}
                    >
                      <span aria-hidden="true">▦</span> {t("Posters")}
                    </button>
                  </div>
                </div>
                <LibraryTools
                  key={username}
                  query={currentQuery()}
                  onClearClassic={() => setClassic("")}
                  onApply={applySavedQuery}
                  onRefresh={() => setRefresh((n) => n + 1)}
                />
                <SpotList
                  view={libraryView}
                  imageRevision={refresh}
                  items={page?.items ?? []}
                  sort={sort}
                  direction={direction}
                  onSort={sortList}
                  filters={listFilters}
                  onFilters={applyListFilters}
                  loading={loading}
                  onOpen={(id) => {
                    setPostBackHref("#");
                    rememberListPosition();
                    setPage((previous) =>
                      previous
                        ? {
                            ...previous,
                            items: previous.items.map((spot) =>
                              spot.messageId === id
                                ? { ...spot, read: true }
                                : spot,
                            ),
                          }
                        : null,
                    );
                  }}
                  onChange={(id, state) =>
                    setPage((previous) =>
                      previous
                        ? {
                            ...previous,
                            items: previous.items.map((spot) =>
                              spot.messageId === id
                                ? { ...spot, ...state }
                                : spot,
                            ),
                          }
                        : null,
                    )
                  }
                />
                {!loading && page?.items.length === 0 && (
                  <p className="empty">
                    {t(
                      "Geen posts gevonden. Pas de zoekopdracht of filters aan.",
                    )}
                  </p>
                )}
                <footer className="pagination">
                  <span>
                    {page?.total
                      ? t("{0}–{1} of {2}", {
                          0: offset + 1,
                          1: Math.min(offset + 50, page.total),
                          2: page.total,
                        })
                      : t("0 results")}
                  </span>
                  <div>
                    <button
                      className="secondary"
                      disabled={loading || offset === 0}
                      onClick={() => setOffset((n) => Math.max(0, n - 50))}
                    >
                      {t("← Previous")}
                    </button>
                    <button
                      className="secondary"
                      disabled={
                        loading ||
                        !page ||
                        offset + 50 >= page.total ||
                        offset >= 100000
                      }
                      onClick={() => setOffset((n) => n + 50)}
                    >
                      {t("Next →")}
                    </button>
                  </div>
                </footer>
              </section>
              <div className="preview-notice">
                <span>{t("IN DEVELOPMENT")}</span>{" "}
                {t(
                  "Browse posts, images and comments. NZB downloads and Newznab are available. Posting is coming later.",
                )}
              </div>
            </>
          )}
          <footer className="page-footer">
            <span>
              SWebNext <span className="footer-divider">/</span>{" "}
              {t("An MKVibe.app product")}
            </span>
            <span>{t("Built for the curious.")}</span>
          </footer>
        </main>
      </div>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
