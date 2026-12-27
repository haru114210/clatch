class Money { private: int yen; public: Money(int y) : yen(y) {} int get() const { return yen; } Money operator+(const Money& o) const { return Money(yen + o.yen); } friend bool operator<(const Money& a, const Money& b); };
bool operator<(const Money& a, const Money& b) { return a.yen < b.yen; }
class Name { private: string s; public: Name(const string& t) : s(t) {} Name(const char* t) : s(string("c:") + t) {} const string& str() const { return s; } };
struct Holder { Money m = 5; Name n = "init"; };
void show(const Money& m) { cout << m.get() << " "; }
void hello(Name n) { cout << n.str() << " "; }
Money twice(int x) { return x * 2; }
int main() { show(100); Money a = 30; a = 40; show(a); show(a + 1); show(a + 2 + 3); hello("bob"); string al = "al"; hello(al); show(twice(4)); vector<Money> v; v.push_back(7); v.push_back(a); show(v[0]); cout << (a < 50) << endl; Holder h; show(h.m); hello(h.n); map<string, Money> m; m.emplace("x", 3); show(m.at("x")); double d = 2.9; show(d); vector<Money> w{1, 2, a}; show(w[1]); cout << endl; }
