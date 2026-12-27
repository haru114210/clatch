// クロージャ・カリー化・合成・自分を呼ぶラムダ・ムーブで受けるラムダ
function<int()> counter(int from) { return [n = from]() mutable { return n++; }; }
auto adder(int a) { return [a](int b) { return a + b; }; }
template <typename F, typename G> auto compose(F f, G g) { return [f, g](auto x) { return g(f(x)); }; }
template <typename T, typename F> vector<T> filter(const vector<T>& v, F keep) { vector<T> r; copy_if(v.begin(), v.end(), back_inserter(r), keep); return r; }
template <typename T, typename F> vector<string> mapAll(const vector<T>& v, F f) { vector<string> r; for (const auto& x : v) r.push_back(f(x)); return r; }
template <typename... Ts> auto sumAll(Ts... xs) { return (xs + ... + 0); }
template <typename... Ts> void show(const Ts&... xs) { ((cout << xs << ' '), ...); cout << endl; }
int main() {
  auto a = counter(3), b = counter(10); a(); a(); b(); cout << a() << b() << endl; cout << adder(3)(4) << compose(adder(1), [](int x) { return x * 10; })(5) << endl;
  vector<int> v{1, 2, 3, 4, 5, 6}; auto e = filter(v, [](int x) { return x % 2 == 0; }); for (int x : e) cout << x; for (const auto& s : mapAll(e, [](int x) { return string(x, '#'); })) cout << s << ","; cout << endl;
  auto fact = [](auto self, int n) -> long long { return n <= 1 ? 1 : n * self(self, n - 1); }; cout << fact(fact, 15) << endl; auto p = make_unique<int>(9); auto own = [q = std::move(p)] { return *q + 1; }; cout << own() << (p == nullptr) << endl;
  cout << sumAll(1, 2, 3.5) << endl; show(1, "two", 3.5, '4'); map<char, function<double(double, double)>> ops{{'+', [](double x, double y) { return x + y; }}, {'/', [](double x, double y) { return x / y; }}, {'^', [](double x, double y) { return pow(x, y); }}}; for (const auto& [c, f] : ops) cout << c << f(2, 8) << " "; cout << endl;
  int calls = 0; auto once = [&calls, done = false]() mutable { if (!done) { ++calls; done = true; } }; once(); once(); cout << calls << endl; sort(v.begin(), v.end(), [](int x, int y) { return x % 3 != y % 3 ? x % 3 < y % 3 : x > y; }); for (int x : v) cout << x; cout << endl;
}
