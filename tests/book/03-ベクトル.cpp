struct Vec { double x = 0; double y = 0; };
Vec operator+(const Vec& a, const Vec& b) { return {a.x + b.x, a.y + b.y}; }
Vec operator*(double k, const Vec& a) { return {k * a.x, k * a.y}; }
bool operator<(const Vec& a, const Vec& b) { return tie(a.x, a.y) < tie(b.x, b.y); }
ostream& operator<<(ostream& os, const Vec& v) { return os << "(" << v.x << ", " << v.y << ")"; }
istream& operator>>(istream& is, Vec& v) { return is >> v.x >> v.y; }
int main() { Vec a{1, 2}, b{3, 0.5}; cout << a + 2 * b << endl; set<Vec> s{b, a, {1, 1}}; for (auto& v : s) cout << v << " "; cout << endl; map<Vec, string> m; m[a] = "A"; m[b] = "B"; for (auto& [k, v] : m) cout << k << "=" << v << " "; cout << endl; stringstream ss("4 5"); Vec c; ss >> c; cout << c << endl; vector<Vec> v{b, a}; sort(v.begin(), v.end()); cout << v[0] << v.back() << endl; }
