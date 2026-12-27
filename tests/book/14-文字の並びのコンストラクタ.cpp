struct S { int n = 0; S(const char* s = "") : n(strlen(s)) {} };
struct U { int n = 0; U(const char* s) : n(strlen(s)) {} U(const U& o) : n(o.n + 100) {} };
void f(const char* s) { cout << strlen(s) << " "; }
int main() { S a("abc"); U b("abcd"); S c; f("xy"); vector<U> v; v.emplace_back("q"); U d = U("zz"); cout << a.n << b.n << c.n << v[0].n << d.n << endl; }
