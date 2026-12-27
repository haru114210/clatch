// ハノイ・順列・N クイーン・二分探索・整列を自分で書く・部分和
int moves = 0;
void hanoi(int n, char a, char b, char c) { if (n == 0) return; hanoi(n - 1, a, c, b); ++moves; hanoi(n - 1, c, b, a); }
void permute(string s, size_t k, vector<string>& out) { if (k == s.size()) { out.push_back(s); return; } for (size_t i = k; i < s.size(); i++) { swap(s[k], s[i]); permute(s, k + 1, out); } }
int queens(int n, int y, vector<int>& c) { if (y == n) return 1; int r = 0; for (int x = 0; x < n; x++) { bool ok = true; for (int i = 0; i < y && ok; i++) ok = c[i] != x && abs(c[i] - x) != y - i; if (ok) { c[y] = x; r += queens(n, y + 1, c); } } return r; }
template <typename T> void quick(vector<T>& a, int l, int r) { if (l >= r) return; T p = a[(l + r) / 2]; int i = l, j = r; while (i <= j) { while (a[i] < p) i++; while (p < a[j]) j--; if (i <= j) swap(a[i++], a[j--]); } quick(a, l, j); quick(a, i, r); }
void mergeSort(int* a, int n) { if (n < 2) return; int m = n / 2; mergeSort(a, m); mergeSort(a + m, n - m); vector<int> t; int i = 0, j = m; while (i < m || j < n) t.push_back(j >= n || (i < m && a[i] <= a[j]) ? a[i++] : a[j++]); copy(t.begin(), t.end(), a); }
int bin(const int a[], int n, int x) { int lo = 0, hi = n; while (lo < hi) { int m = lo + (hi - lo) / 2; if (a[m] < x) lo = m + 1; else hi = m; } return lo < n && a[lo] == x ? lo : -1; }
unsigned long long fib(int n) { static map<int, unsigned long long> memo; if (n < 2) return n; if (auto it = memo.find(n); it != memo.end()) return it->second; return memo[n] = fib(n - 1) + fib(n - 2); }
int gcd2(int a, int b) { return b ? gcd2(b, a % b) : a; }
int main() {
  hanoi(5, 'A', 'B', 'C'); cout << moves << endl; vector<string> p; permute("abc", 0, p); for (const auto& s : p) cout << s << " "; cout << endl; vector<int> c(6); cout << queens(6, 0, c) << endl;
  vector<int> a{5, 2, 9, 1, 5, 6}; quick(a, 0, (int)a.size() - 1); for (int x : a) cout << x; vector<string> w{"pear", "fig", "apple"}; quick(w, 0, 2); for (auto& s : w) cout << s; cout << endl;
  int b[] = {8, 3, 7, 1, 9, 2}; const int n = sizeof(b) / sizeof(b[0]); mergeSort(b, n); for (int i = 0; i < n; ++i) cout << b[i] << (i + 1 < n ? "," : "\n"); cout << bin(b, n, 7) << bin(b, n, 4) << endl; cout << fib(90) << " " << gcd2(84, 36) << endl;
  int bits = 0; int s[] = {3, 5, 9, 14}; for (int m = 0; m < (1 << 4); m++) { int t = 0; for (int i = 0; i < 4; i++) if (m >> i & 1) t += s[i]; if (t == 17) bits = m; } cout << bits << endl; do { cout << a[0]; } while (--a[0] > 0); cout << endl;
}
