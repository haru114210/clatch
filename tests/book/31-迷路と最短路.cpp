// 幅優先・ダイクストラ・union-find・トポロジカルソート・動的計画法
using ll = long long;
struct Edge { int to; ll cost; };
class DSU { private: vector<int> p; vector<int> sz; public: explicit DSU(int n) : p(n), sz(n, 1) { iota(p.begin(), p.end(), 0); } int find(int x) { return p[x] == x ? x : p[x] = find(p[x]); } bool unite(int a, int b) { a = find(a); b = find(b); if (a == b) return false; if (sz[a] < sz[b]) swap(a, b); p[b] = a; sz[a] += sz[b]; return true; } int size(int x) { return sz[find(x)]; } };
vector<ll> dijkstra(const vector<vector<Edge>>& g, int s) { const ll INF = numeric_limits<ll>::max(); vector<ll> d(g.size(), INF); using P = pair<ll, int>; priority_queue<P, vector<P>, greater<P>> q; d[s] = 0; q.push({0, s}); while (!q.empty()) { auto [c, v] = q.top(); q.pop(); if (c > d[v]) continue; for (const auto& e : g[v]) if (d[v] + e.cost < d[e.to]) { d[e.to] = d[v] + e.cost; q.push({d[e.to], e.to}); } } return d; }
int bfs(const vector<string>& m) { int h = m.size(), w = m[0].size(); vector<vector<int>> d(h, vector<int>(w, -1)); queue<pair<int, int>> q; q.emplace(0, 0); d[0][0] = 0; const int dx[] = {1, 0, -1, 0}, dy[] = {0, 1, 0, -1}; while (!q.empty()) { auto [y, x] = q.front(); q.pop(); for (int k = 0; k < 4; k++) { int ny = y + dy[k], nx = x + dx[k]; if (ny < 0 || nx < 0 || ny >= h || nx >= w || m[ny][nx] == '#' || d[ny][nx] != -1) continue; d[ny][nx] = d[y][x] + 1; q.emplace(ny, nx); } } return d[h - 1][w - 1]; }
int lcs(const string& a, const string& b) { vector<vector<int>> t(a.size() + 1, vector<int>(b.size() + 1)); for (size_t i = 1; i <= a.size(); i++) for (size_t j = 1; j <= b.size(); j++) t[i][j] = a[i - 1] == b[j - 1] ? t[i - 1][j - 1] + 1 : max(t[i - 1][j], t[i][j - 1]); return t.back().back(); }
int main() {
  vector<vector<Edge>> g(5); auto add = [&](int a, int b, ll c) { g[a].push_back({b, c}); g[b].push_back({a, c}); }; add(0, 1, 4); add(0, 2, 1); add(2, 1, 2); add(1, 3, 5);
  for (ll x : dijkstra(g, 0)) cout << (x == numeric_limits<ll>::max() ? -1 : x) << " "; cout << endl;
  cout << bfs({"..#.", ".#..", "....", "#.#."}) << " " << bfs({".#", "#."}) << endl; cout << lcs("ABCBDAB", "BDCABA") << endl;
  DSU u(6); cout << u.unite(0, 1) << u.unite(1, 2) << u.unite(0, 2) << u.size(2) << endl;
  map<string, vector<string>> dep{{"c", {"a", "b"}}, {"b", {"a"}}, {"a", {}}}; vector<string> order; set<string> seen; function<void(const string&)> visit = [&](const string& n) { if (!seen.insert(n).second) return; for (const auto& d : dep[n]) visit(d); order.push_back(n); }; for (const auto& [k, v] : dep) visit(k); for (const auto& s : order) cout << s; cout << endl;
  int n = 10; vector<bool> prime(n + 1, true); prime[0] = prime[1] = false; for (int i = 2; i * i <= n; i++) if (prime[i]) for (int j = i * i; j <= n; j += i) prime[j] = false; cout << count(prime.begin(), prime.end(), true) << endl;
}
