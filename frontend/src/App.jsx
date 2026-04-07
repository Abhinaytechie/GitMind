import { useState, useRef, useEffect } from "react";
import { PieChart, Pie, Cell, BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import './index.css';
import './tree.css';

const LANG_COLORS = {
  JavaScript: "#f1e05a", TypeScript: "#3178c6", Python: "#3572A5",
  Java: "#b07219", CSS: "#563d7c", HTML: "#e34c26", Go: "#00ADD8",
  Rust: "#dea584", Shell: "#89e051", Vue: "#41b883", Ruby: "#701516",
  PHP: "#4F5D95", Swift: "#F05138", Kotlin: "#A97BFF", Dart: "#00B4AB",
  "C++": "#f34b7d", C: "#555555", "Jupyter Notebook": "#DA5B0B",
};

const fmt = (n) => n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
const timeAgo = (dateStr) => {
  const diff = (Date.now() - new Date(dateStr)) / 1000;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 2592000) return `${Math.floor(diff / 86400)}d ago`;
  return new Date(dateStr).toLocaleDateString();
};

export default function GitMind() {
  const [token, setToken] = useState("");
  const [geminiKey, setGeminiKey] = useState("");
  const [showHelp, setShowHelp] = useState(null); // 'github' or 'gemini'
  const [authed, setAuthed] = useState(false);
  const [user, setUser] = useState(null);
  const [repos, setRepos] = useState([]);
  const [selected, setSelected] = useState(null);
  const [repoCache, setRepoCache] = useState({});
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState("overview");
  const [msgs, setMsgs] = useState([]);
  const [chatInput, setChatInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [chatLoading, setChatLoading] = useState(false);
  const [err, setErr] = useState("");
  const [insights, setInsights] = useState(null);
  const [insightsLoading, setInsightsLoading] = useState(false);
  const [treeLoading, setTreeLoading] = useState(false);
  const [repoLoading, setRepoLoading] = useState(false);
  const [structureData, setStructureData] = useState(null);
  const [fileCount, setFileCount] = useState(0);
  const [endpoints, setEndpoints] = useState([]);
  const chatRef = useRef(null);

  const gh = async (path) => {
    const r = await fetch(`https://api.github.com${path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github.v3+json" },
    });
    if (!r.ok) { const body = await r.json().catch(() => ({})); throw new Error(`${r.status} - ${body.message || r.statusText}`); }
    return r.json();
  };

  const login = async () => {
    if (!token.trim()) return;
    setLoading(true); setErr("");
    try {
      const u = await gh("/user");
      let all = [], page = 1;
      while (true) {
        const b = await gh(`/user/repos?per_page=100&page=${page}&sort=updated`);
        all = [...all, ...b];
        if (b.length < 100) break;
        page++;
      }
      setUser(u); setRepos(all); setAuthed(true);
    } catch (e) { setErr(`Error: ${e.message}. Check your PAT scopes (needs 'repo' + 'read:user').`); }
    setLoading(false);
  };

  const pickRepo = async (repo) => {
    setSelected(repo); setTab("overview"); setMsgs([]);
    if (repoCache[repo.full_name]) return;
    setRepoLoading(true);
    const [langs, contribs, commits, pulls] = await Promise.all([
      gh(`/repos/${repo.full_name}/languages`).catch(() => ({})),
      gh(`/repos/${repo.full_name}/contributors?per_page=8`).catch(() => []),
      gh(`/repos/${repo.full_name}/commits?per_page=50`).catch(() => []),
      gh(`/repos/${repo.full_name}/pulls?state=all&per_page=1`).catch(() => []),
    ]);
    setRepoCache((p) => ({ ...p, [repo.full_name]: { langs, contribs, commits, pulls } }));
    setRepoLoading(false);
    fetchTree(repo, commits[0]?.sha);
  };

  const fetchTree = async (repo, sha) => {
    if (!sha) return;
    setTreeLoading(true);
    try {
      const { tree } = await gh(`/repos/${repo.full_name}/git/trees/${sha}?recursive=1`);

      const root = { name: "root", type: "tree", children: {} };
      const eps = [];

      for (const item of tree) {
        const parts = item.path.split("/");
        let current = root;
        for (let i = 0; i < parts.length; i++) {
          const p = parts[i];
          if (!current.children[p]) {
            current.children[p] = { name: p, type: i === parts.length - 1 ? item.type : "tree", path: item.path, children: {} };
          }
          current = current.children[p];
        }

        if (item.type === "blob" && /\.(js|ts|py|java|go|rb|php)$/i.test(item.path)) {
          if (/(api|routes|controller|handler)/i.test(item.path)) {
            eps.push({ file: item.path, possible: true });
          }
        }
      }

      setStructureData(root);
      setFileCount(tree.filter(i => i.type === "blob").length);
      setEndpoints(eps);
    } catch (e) { console.error("Tree map error:", e); }
    setTreeLoading(false);
  };

  useEffect(() => {
    if (chatRef.current) chatRef.current.scrollTop = chatRef.current.scrollHeight;
  }, [msgs]);

  const doChat = async (overrideInput) => {
    const text = overrideInput || chatInput;
    if (!text.trim() || chatLoading) return;
    const um = { role: "user", content: text };
    setMsgs((p) => [...p, um]); setChatInput(""); setChatLoading(true);

    const d = repoCache[selected?.full_name];
    const ctx = selected ? `Repository: ${selected.full_name}
Description: ${selected.description || "none"}
Language: ${selected.language || "unknown"} | Stars: ${selected.stargazers_count} | Forks: ${selected.forks_count} | Issues: ${selected.open_issues_count}
Recent commits: ${d ? d.commits.slice(0, 5).map((c) => c.commit?.message?.split("\n")[0]).join(" | ") : ""}` : "No repo selected.";

    try {
      const payload = {
        context: ctx,
        repo_full_name: selected?.full_name,
        token: token,
        gemini_key: geminiKey,
        messages: [...msgs, um].map((m) => ({ role: m.role, content: m.content })),
      };

      const res = await fetch("http://localhost:8000/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || "Backend API Error.");
      }

      const data = await res.json();
      setMsgs((p) => [...p, { role: "assistant", content: data.content || "No response." }]);
    } catch (err) {
      setMsgs((p) => [...p, { role: "assistant", content: `API Error: ${err.message}\nEnsure your local Python backend is running on port 8000.` }]);
    }
    setChatLoading(false);
  };

  const filtered = repos.filter((r) => r.name.toLowerCase().includes(search.toLowerCase()) || (r.description || "").toLowerCase().includes(search.toLowerCase()));
  const cdata = selected && repoCache[selected.full_name];
  const langData = cdata?.langs ? Object.entries(cdata.langs).map(([name, bytes]) => ({ name, bytes, color: LANG_COLORS[name] || "#8b949e" })) : [];
  const totalBytes = langData.reduce((s, l) => s + l.bytes, 0);

  const commitData = (cdata && cdata.commits) ? (() => {
    const map = {};
    cdata.commits.forEach((c) => {
      const d = new Date(c.commit.author.date);
      const key = `${d.getMonth() + 1}/${d.getDate()}`;
      map[key] = (map[key] || 0) + 1;
    });
    return Object.entries(map).slice(-14).map(([date, count]) => ({ date, count }));
  })() : [];

  const SUGGESTIONS = ["What does this repo do?", "What's the main tech stack?", "Review the code quality", "Explain the architecture"];

  if (!authed) return (
    <div style={{ height: "100vh", display: "flex", alignItems: "center", justifyContent: "center", position: "relative", overflow: "hidden" }}>
      <div className="fade-in glass" style={{ width: 480, padding: 40, textAlign: "center", borderRadius: 32, zIndex: 10, position: "relative" }}>
        <div className="hexagon floating" style={{ width: 72, height: 72, borderRadius: 20, fontSize: 38, margin: "0 auto 28px" }}>⬡</div>
        <h1 style={{ fontFamily: "'Syne', sans-serif", fontSize: 40, fontWeight: 800, margin: "0 0 6px", letterSpacing: -1 }}>GitMind</h1>
        <p style={{ color: "var(--text-muted)", margin: "0 0 36px", fontFamily: "'Fira Code', monospace", fontSize: 13 }}>// initialize your intelligence layer</p>

        <div style={{ textAlign: "left", marginBottom: 24 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
            <label style={{ fontSize: 12, fontWeight: 600, color: "var(--text-dim)", textTransform: "uppercase" }}>GitHub PAT</label>
            <span onClick={() => setShowHelp(showHelp === 'gh' ? null : 'gh')} style={{ fontSize: 11, color: "var(--accent-blue)", cursor: "pointer", textDecoration: "underline" }}>How to get?</span>
          </div>
          {showHelp === 'gh' && (
            <div className="fade-in" style={{ padding: 12, background: "rgba(56,139,253,0.1)", borderRadius: 8, fontSize: 11, lineHeight: 1.5, marginBottom: 12, border: "1px solid var(--accent-blue)" }}>
              1. Go to <b>GitHub Settings</b> → <b>Developer Settings</b> → <b>Personal Access Tokens</b> → <b>Tokens (classic)</b>.<br />
              2. Generate a new token with <code style={{ color: "var(--blue)" }}>repo</code> and <code style={{ color: "var(--blue)" }}>read:user</code> scopes.
            </div>
          )}
          <input value={token} onChange={(e) => setToken(e.target.value)}
            placeholder="ghp_xxxxxxxxxxxxxxxxxxxx" type="password"
            style={{ width: "100%", padding: "14px 18px", background: "rgba(0,0,0,0.3)", border: "1px solid var(--border-light)", borderRadius: 12, color: "var(--text-primary)", fontFamily: "'Fira Code', monospace", fontSize: 14, transition: "border 0.2s" }}
            onFocus={(e) => e.target.style.borderColor = "var(--accent-blue)"} onBlur={(e) => e.target.style.borderColor = "var(--border-light)"} />
        </div>

        <div style={{ textAlign: "left", marginBottom: 32 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
            <label style={{ fontSize: 12, fontWeight: 600, color: "var(--text-dim)", textTransform: "uppercase" }}>Gemini API Key</label>
            <span onClick={() => setShowHelp(showHelp === 'gemini' ? null : 'gemini')} style={{ fontSize: 11, color: "var(--orange)", cursor: "pointer", textDecoration: "underline" }}>How to get?</span>
          </div>
          {showHelp === 'gemini' && (
            <div className="fade-in" style={{ padding: 12, background: "rgba(210,153,34,0.1)", borderRadius: 8, fontSize: 11, lineHeight: 1.5, marginBottom: 12, border: "1px solid var(--orange)" }}>
              1. Visit <b>Google AI Studio</b> (aistudio.google.com).<br />
              2. Click on <b>"Get API key"</b> in the sidebar and create a new key.
            </div>
          )}
          <input value={geminiKey} onChange={(e) => setGeminiKey(e.target.value)} onKeyDown={(e) => e.key === "Enter" && login()}
            placeholder="AIzaSyXXXXXXXXXXXXXXXXXXXX" type="password"
            style={{ width: "100%", padding: "14px 18px", background: "rgba(0,0,0,0.3)", border: "1px solid var(--border-light)", borderRadius: 12, color: "var(--text-primary)", fontFamily: "'Fira Code', monospace", fontSize: 14, transition: "border 0.2s" }}
            onFocus={(e) => e.target.style.borderColor = "var(--orange)"} onBlur={(e) => e.target.style.borderColor = "var(--border-light)"} />
        </div>

        {err && <p className="fade-in" style={{ color: "var(--red)", fontSize: 13, margin: "-12px 0 20px" }}>{err}</p>}

        <button className="btn-primary" onClick={login} disabled={loading} style={{ width: "100%", padding: 16, borderRadius: 14, fontSize: 16, letterSpacing: 0.5, background: "linear-gradient(135deg, var(--accent-blue), #58a6ff)" }}>
          {loading ? "Authenticating Layers..." : "Enter GitMind Explorer →"}
        </button>
      </div>
    </div>
  );

  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column", position: "relative" }}>
      <div className="glass" style={{ padding: "14px 24px", display: "flex", alignItems: "center", gap: 14, flexShrink: 0, zIndex: 10, borderTop: "none", borderLeft: "none", borderRight: "none", borderRadius: 0 }}>
        <div className="hexagon" style={{ width: 32, height: 32, borderRadius: 8, fontSize: 18 }}>⬡</div>
        <span style={{ fontFamily: "'Syne', sans-serif", fontWeight: 800, fontSize: 19, letterSpacing: -0.5 }}>GitMind</span>
        <div style={{ width: 1, height: 22, background: "var(--border-light)", margin: "0 8px" }} />
        <img src={user?.avatar_url} style={{ width: 28, height: 28, borderRadius: "50%", border: "1px solid var(--border-light)" }} alt="user" />
        <span style={{ color: "var(--text-muted)", fontSize: 15, fontWeight: 500 }}>{user?.login}</span>
        <span style={{ marginLeft: "auto", color: "var(--text-dim)", fontFamily: "'Fira Code', monospace", fontSize: 12 }}>{repos.length} repos loaded</span>
      </div>

      <div style={{ display: "flex", flex: 1, overflow: "hidden", zIndex: 5 }}>
        <div className="glass" style={{ width: 280, display: "flex", flexDirection: "column", flexShrink: 0, borderTop: "none", borderBottom: "none", borderLeft: "none", borderRadius: 0 }}>
          <div style={{ padding: "16px 14px 12px" }}>
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search repositories..."
              style={{ width: "100%", padding: "10px 14px", background: "rgba(0,0,0,0.2)", border: "1px solid var(--border-light)", borderRadius: 10, color: "var(--text-primary)", fontSize: 13, transition: "border 0.2s" }}
              onFocus={(e) => e.target.style.borderColor = "var(--accent-blue)"} onBlur={(e) => e.target.style.borderColor = "var(--border-light)"} />
          </div>
          <div style={{ overflow: "auto", flex: 1, paddingBottom: 20 }}>
            {filtered.map((repo, idx) => {
              const active = selected?.id === repo.id;
              return (
                <div key={repo.id} onClick={() => pickRepo(repo)} className={`repo-btn ${active ? "active" : ""} fade-in`}
                  style={{ padding: "12px 16px", cursor: "pointer", animationDelay: `${Math.min(idx * 0.02, 0.5)}s` }}>
                  <div style={{ fontSize: 14, fontWeight: 600, color: active ? "var(--accent-blue)" : "var(--text-primary)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", transition: "color 0.2s" }}>{repo.name}</div>
                  <div style={{ display: "flex", gap: 10, marginTop: 6, alignItems: "center", flexWrap: "wrap" }}>
                    {repo.language && <span style={{ fontSize: 12, color: LANG_COLORS[repo.language] || "var(--text-muted)", display: "flex", alignItems: "center", gap: 5 }}><span style={{ width: 8, height: 8, borderRadius: '50%', background: LANG_COLORS[repo.language] || "var(--text-muted)" }}></span>{repo.language}</span>}
                    {repo.stargazers_count > 0 && <span style={{ fontSize: 12, color: "var(--text-muted)" }}>★ {fmt(repo.stargazers_count)}</span>}
                    <span style={{ fontSize: 11, color: "var(--text-dim)", marginLeft: "auto" }}>{timeAgo(repo.updated_at)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {!selected ? (
          <div className="fade-in" style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", flexDirection: "column", gap: 16 }}>
            <div className="hexagon floating" style={{ width: 80, height: 80, fontSize: 42, borderRadius: 20, opacity: 0.15, filter: "grayscale(1)", animationDuration: "8s" }}>⬡</div>
            <p style={{ color: "var(--text-dim)", fontFamily: "'Fira Code', monospace", fontSize: 14 }}>// select a repository to begin</p>
          </div>
        ) : (
          <div className="fade-in" key={selected.id} style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
            <div className="glass" style={{ padding: "24px 32px", flexShrink: 0, borderTop: "none", borderLeft: "none", borderRight: "none", borderRadius: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 6 }}>
                <span style={{ fontFamily: "'Syne', sans-serif", fontSize: 26, fontWeight: 800 }}>{selected.name}</span>
                {selected.private && <span style={{ fontSize: 12, color: "var(--text-muted)", background: "rgba(255,255,255,0.05)", padding: "4px 12px", borderRadius: 12, border: "1px solid var(--border-light)", fontWeight: 500 }}>Private</span>}
                {selected.fork && <span style={{ fontSize: 12, color: "var(--text-muted)", background: "rgba(255,255,255,0.05)", padding: "4px 12px", borderRadius: 12, border: "1px solid var(--border-light)", fontWeight: 500 }}>Fork</span>}
                <a href={selected.html_url} target="_blank" rel="noreferrer" style={{ color: "var(--accent-blue)", fontSize: 14, marginLeft: "auto", textDecoration: "none", fontWeight: 500, border: "1px solid var(--border-color)", padding: "6px 14px", borderRadius: 20, background: "rgba(255,255,255,0.02)", transition: "background 0.2s" }} onMouseOver={(e) => e.currentTarget.style.background = "rgba(255,255,255,0.08)"} onMouseOut={(e) => e.currentTarget.style.background = "rgba(255,255,255,0.02)"}>↗ GitHub</a>
              </div>
              {selected.description && <p style={{ margin: "10px 0 0", color: "var(--text-muted)", fontSize: 15, lineHeight: 1.6, maxWidth: 900 }}>{selected.description}</p>}
              <div style={{ display: "flex", gap: 20, marginTop: 16, alignItems: "center", flexWrap: "wrap" }}>
                {[["★", selected.stargazers_count, "var(--orange)"], ["⑂", selected.forks_count, "var(--blue)"], ["●", selected.open_issues_count, "var(--red)"]].map(([icon, val, color]) => (
                  <span key={icon} style={{ color, fontSize: 14, fontFamily: "'Fira Code', monospace", display: "flex", alignItems: "center", gap: 6 }}>
                    <span style={{ fontSize: 16 }}>{icon}</span> {fmt(val)}
                  </span>
                ))}
                {(selected.topics?.length || 0) > 0 && <div style={{ width: 1, height: 16, background: "var(--border-light)", margin: "0 4px" }} />}
                {selected.topics?.slice(0, 6).map((t) => (
                  <span key={t} style={{ fontSize: 12, color: "var(--blue)", background: "var(--tag-bg)", padding: "4px 12px", borderRadius: 14, fontWeight: 500 }}>{t}</span>
                ))}
              </div>
            </div>

            <div className="glass" style={{ display: "flex", flexShrink: 0, padding: "0 24px", borderTop: "none", borderLeft: "none", borderRight: "none", borderRadius: 0 }}>
              {[["overview", "📊", "Overview"], ["visualize", "📈", "Visualize"], ["structure", "🗂️", "Structure & APIs"], ["chat", "🤖", "Chat AI"]].map(([t, icon, label]) => (
                <button key={t} onClick={() => setTab(t)} className={`tab-btn ${tab === t ? "active" : ""}`}
                  style={{ padding: "16px 22px", fontSize: 15, fontFamily: "'DM Sans', sans-serif" }}>
                  <span style={{ marginRight: 6 }}>{icon}</span> {label}
                </button>
              ))}
            </div>

            <div style={{ flex: 1, overflow: tab === "chat" ? "hidden" : "auto", padding: tab === "chat" ? 0 : 32, display: "flex", flexDirection: "column" }}>
              {/* OVERVIEW */}
              {tab === "overview" && (
                <div className="fade-in">
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: 18, marginBottom: 24 }}>
                    {[
                      ["Primary Language", selected.language || "—", "var(--blue)"],
                      ["Homepage", selected.homepage ? <a href={selected.homepage} target="_blank" rel="noreferrer" style={{ color: "inherit", textDecoration: "underline" }}>{selected.homepage.replace(/^https?:\/\//, "")}</a> : "—", "var(--accent-blue)"],
                      ["Total Commits (Fetched)", cdata?.commits?.length || 0, "var(--green)"],
                      ["Stars", fmt(selected.stargazers_count), "var(--orange)"],
                      ["Forks", fmt(selected.forks_count), "var(--blue)"],
                      ["Open Issues", selected.open_issues_count, "var(--red)"],
                      ["Default Branch", selected.default_branch, "var(--text-muted)"],
                      ["Size", `${fmt(selected.size)} KB`, "var(--text-muted)"],
                    ].map(([label, val, color], i) => (
                      <div key={label} className="glass stat-card fade-in" style={{ borderRadius: 16, padding: "18px 20px", animationDelay: `${i * 0.05}s` }}>
                        <div style={{ color: "var(--text-dim)", fontSize: 11, marginBottom: 8, textTransform: "uppercase", letterSpacing: 0.8, fontWeight: 600 }}>{label}</div>
                        <div style={{ color, fontSize: 18, fontWeight: 700, fontFamily: "'Fira Code', monospace", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{val}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* VISUALIZE */}
              {tab === "visualize" && repoLoading && (
                <div className="fade-in" style={{ textAlign: "center", color: "var(--text-muted)", padding: 80 }}>
                  <div className="hexagon floating" style={{ width: 48, height: 48, fontSize: 24, margin: "0 auto 16px", filter: "grayscale(1)" }}>⬡</div>
                  <p style={{ fontFamily: "'Fira Code', monospace", fontSize: 14 }}>// loading visualization data...</p>
                </div>
              )}
              {tab === "visualize" && !repoLoading && cdata && (
                <div className="fade-in" style={{ display: "flex", flexDirection: "column", gap: 24 }}>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1.5fr", gap: 24 }}>
                    {langData.length > 0 && (
                      <div className="glass fade-in" style={{ borderRadius: 16, padding: 24 }}>
                        <div style={{ color: "var(--text-dim)", fontSize: 11, marginBottom: 18, textTransform: "uppercase", letterSpacing: 0.8, fontWeight: 600 }}>Language Breakdown</div>
                        <div style={{ display: "flex", gap: 24, alignItems: "center" }}>
                          <PieChart width={160} height={160}>
                            <Pie data={langData} dataKey="bytes" cx={80} cy={80} innerRadius={45} outerRadius={75} paddingAngle={3} strokeWidth={0}>
                              {langData.map((l, i) => <Cell key={i} fill={l.color} />)}
                            </Pie>
                            <Tooltip contentStyle={{ background: "#0d1117", border: "1px solid var(--border-color)", borderRadius: 8 }} />
                          </PieChart>
                          <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 8 }}>
                            {langData.slice(0, 5).map(l => (
                              <div key={l.name} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                <div style={{ width: 10, height: 10, borderRadius: "50%", background: l.color }} />
                                <span style={{ fontSize: 13, fontWeight: 600 }}>{l.name}</span>
                                <span style={{ fontSize: 12, color: "var(--text-dim)", marginLeft: "auto" }}>{((l.bytes / totalBytes) * 100).toFixed(1)}%</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="glass fade-in" style={{ borderRadius: 16, padding: 24 }}>
                      <div style={{ color: "var(--text-dim)", fontSize: 11, marginBottom: 18, textTransform: "uppercase", letterSpacing: 0.8, fontWeight: 600 }}>Commit Activity (Recent)</div>
                      <div style={{ height: 220 }}>
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={commitData}>
                            <XAxis dataKey="date" stroke="var(--text-dim)" fontSize={10} axisLine={false} tickLine={false} />
                            <Tooltip cursor={{ fill: "rgba(255,255,255,0.05)" }} contentStyle={{ background: "#0d1117", border: "1px solid var(--border-color)", borderRadius: 8 }} />
                            <Bar dataKey="count" fill="var(--accent-blue)" radius={[4, 4, 0, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 24 }}>
                    <div className="glass fade-in" style={{ borderRadius: 16, padding: 24, display: "flex", flexDirection: "column", maxHeight: 400 }}>
                      <div style={{ color: "var(--text-dim)", fontSize: 11, marginBottom: 18, textTransform: "uppercase", letterSpacing: 0.8, fontWeight: 600 }}>Commit History</div>
                      <div style={{ overflowY: "auto", flex: 1, paddingRight: 8 }}>
                        {cdata?.commits?.map((c, idx) => (
                          <div key={idx} style={{ padding: "10px 0", borderBottom: idx === (cdata.commits.length - 1) ? "none" : "1px solid var(--border-color)", display: "flex", gap: 12, alignItems: "flex-start" }}>
                            <code style={{ fontSize: 11, color: "var(--accent-blue)", background: "rgba(56,139,253,0.1)", padding: "2px 6px", borderRadius: 4, flexShrink: 0 }}>{c.sha.substring(0, 7)}</code>
                            <div style={{ flex: 1 }}>
                              <div style={{ fontSize: 13, color: "var(--text-primary)", fontWeight: 500, lineHeight: 1.4 }}>{c.commit.message.split('\n')[0]}</div>
                              <div style={{ fontSize: 11, color: "var(--text-dim)", marginTop: 4 }}>{c.commit.author.name} • {timeAgo(c.commit.author.date)}</div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="glass fade-in" style={{ borderRadius: 16, padding: 24, display: "flex", flexDirection: "column" }}>
                      <div style={{ color: "var(--text-dim)", fontSize: 11, marginBottom: 18, textTransform: "uppercase", letterSpacing: 0.8, fontWeight: 600 }}>Top Contributors</div>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(100px, 1fr))", gap: 16, flex: 1, alignContent: "start" }}>
                        {cdata?.contribs?.map(c => (
                          <div key={c.id} style={{ textAlign: "center" }}>
                            <img src={c.avatar_url} style={{ width: 44, height: 44, borderRadius: "50%", border: "2px solid var(--border-light)", marginBottom: 8 }} alt={c.login} />
                            <div style={{ fontSize: 12, color: "var(--text-primary)", fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{c.login}</div>
                            <div style={{ fontSize: 10, color: "var(--text-dim)" }}>{c.contributions} commits</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* STRUCTURE */}
              {tab === "structure" && treeLoading && (
                <div className="fade-in" style={{ textAlign: "center", color: "var(--text-muted)", padding: 80 }}>
                  <div className="hexagon floating" style={{ width: 48, height: 48, fontSize: 24, margin: "0 auto 16px", filter: "grayscale(1)" }}>⬡</div>
                  <p style={{ fontFamily: "'Fira Code', monospace", fontSize: 14 }}>// scanning tree...</p>
                </div>
              )}
              {tab === "structure" && !treeLoading && structureData && (
                <div className="fade-in" style={{ display: "flex", gap: 32, alignItems: "flex-start", minHeight: 0 }}>
                  <div className="glass" style={{ flex: 1, padding: 20, borderRadius: 16, maxHeight: "calc(100vh - 200px)", overflowY: "auto" }}>
                    <div style={{ color: "var(--text-dim)", fontSize: 11, marginBottom: 18, textTransform: "uppercase", letterSpacing: 0.8, fontWeight: 600 }}>Structure</div>
                    <FileTree data={structureData} />
                  </div>
                </div>
              )}

              {/* CHAT */}
              {tab === "chat" && (
                <div className="fade-in" style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
                  <div ref={chatRef} style={{ flex: 1, overflow: "auto", padding: "24px 32px", display: "flex", flexDirection: "column", gap: 20 }}>
                    {msgs.length === 0 && (
                      <div className="fade-in" style={{ textAlign: "center", marginTop: 40 }}>
                        <div className="hexagon floating" style={{ width: 64, height: 64, borderRadius: 18, fontSize: 32, margin: "0 auto 16px" }}>⬡</div>
                        <p style={{ color: "var(--text-muted)", fontFamily: "'Fira Code', monospace", fontSize: 14, margin: "0 0 24px" }}>// technical project walkthrough for <span style={{ color: "var(--accent-blue)" }}>{selected.name}</span></p>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, justifyContent: "center", maxWidth: 600, margin: "0 auto" }}>
                          {SUGGESTIONS.map((q) => (
                            <button key={q} onClick={() => { setChatInput(q); setTimeout(() => doChat(q), 10); }}
                              className="suggestion-btn">{q}</button>
                          ))}
                        </div>
                      </div>
                    )}
                    {msgs.map((m, i) => (
                      <div key={i} className="fade-in" style={{ display: "flex", gap: 14, justifyContent: m.role === "user" ? "flex-end" : "flex-start", alignItems: "flex-start" }}>
                        {m.role === "assistant" && (
                          <div className="hexagon" style={{ width: 32, height: 32, borderRadius: 8, fontSize: 16, flexShrink: 0, marginTop: 4 }}>⬡</div>
                        )}
                        <div className={m.role === "user" ? "chat-bubble-user" : "chat-bubble-ai"}>
                          {m.role === "user" ? (
                            m.content
                          ) : (
                            <div className="markdown-content">
                              <ReactMarkdown remarkPlugins={[remarkGfm]}>
                                {m.content}
                              </ReactMarkdown>
                            </div>
                          )}
                        </div>
                        {m.role === "user" && (
                          <img src={user?.avatar_url} style={{ width: 32, height: 32, borderRadius: "50%", flexShrink: 0, border: "1px solid var(--border-light)", marginTop: 4 }} alt="user" />
                        )}
                      </div>
                    ))}
                    {chatLoading && <div className="thinking">Thinking...</div>}
                  </div>
                  <div className="chat-input-wrapper">
                    <input
                      className="chat-input"
                      value={chatInput}
                      onChange={(e) => setChatInput(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && doChat()}
                      placeholder="Ask anything..."
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const FileTree = ({ data }) => {
  const [open, setOpen] = useState(false);
  if (!data) return null;
  const nodes = Object.values(data.children || {}).sort((a,b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "tree" ? -1 : 1));
  return (
    <div>
      <div className={`file-tree-node ${data.type}`} onClick={() => setOpen(!open)}>
        <span>{data.type === "tree" ? (open ? "📂" : "📁") : "📄"}</span>
        <span>{data.name}</span>
      </div>
      {data.type === "tree" && open && (
        <div style={{ paddingLeft: 16 }}>
          {nodes.map(n => <FileTree key={n.path} data={n} />)}
        </div>
      )}
    </div>
  );
};
