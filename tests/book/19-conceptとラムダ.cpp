template <typename T> concept Num = is_arithmetic_v<T>;
template <Num T> T sq(T x) { return x * x; }
template <typename T> struct Traits { static string name() { return "?"; } };
template <typename... A> void out(const A&... a) { ((cout << a << ' '), ...); cout << endl; }
template <typename F> int twice(F f, int x) { return f(f(x)); }
constexpr int fact(int n) { return n <= 1 ? 1 : n * fact(n - 1); }
int main() { cout << sq(3) << sq(1.5) << endl; out(1, "a", 2.5, 'c'); int k = 3; auto add = [k](int x) { return x + k; }; cout << twice(add, 1) << twice([](int x) { return x * x; }, 3) << endl; cout << fact(5) << endl; function<int(int)> f = [&f](int n) { return n < 2 ? n : f(n - 1) + f(n - 2); }; cout << f(10) << endl; auto counter = [n = 0]() mutable { return ++n; }; counter(); cout << counter() << endl; vector<function<void()>> fs; for (int i = 0; i < 3; i++) fs.push_back([i] { cout << i; }); for (auto& g : fs) g(); cout << endl; auto cmp = [](auto a, auto b) { return a > b; }; vector<int> v{1, 3, 2}; sort(v.begin(), v.end(), cmp); cout << v[0] << v[2] << endl; }
