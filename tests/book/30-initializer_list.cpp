// initializer_list を受け取るコンストラクタと関数
class Bag { private: vector<string> v; string how; public: Bag() : how("空") {} Bag(int n) : v(n, "x"), how("数") {} Bag(initializer_list<string> l) : v(l), how("並び") {} Bag(string a, int n) : v(n, a), how("2つ") {} void show() const { cout << how << ":"; for (const auto& s : v) cout << s << ","; cout << endl; } Bag& operator+=(initializer_list<string> l) { for (const auto& s : l) v.push_back(s); return *this; } };
struct Mat { vector<vector<double>> a; Mat(initializer_list<vector<double>> l) : a(l) {} double sum() const { double s = 0; for (const auto& r : a) for (double x : r) s += x; return s; } };
class IntSet { private: set<int> s; public: explicit IntSet(initializer_list<int> l) { for (int x : l) s.insert(x); } size_t size() const { return s.size(); } bool has(int x) const { return s.count(x) > 0; } };
int total(initializer_list<int> l) { int s = 0; for (int x : l) s += x; return s; }
double biggest(initializer_list<double> l) { return *max_element(l.begin(), l.end()); }
Bag make() { return {"r", "s", "t"}; }
void take(const Bag& b) { b.show(); }
int main() {
  Bag a; a.show(); Bag b(3); b.show(); Bag c{"p", "q"}; c.show(); Bag d = {"one"}; d.show(); Bag e("z", 2); e.show(); Bag f{"w", 2}; f.show(); Bag g{4}; g.show();
  make().show(); take({"k", "l"}); take(Bag{"m"}); c += {"added", "more"}; c.show();
  Mat m{{1, 2}, {3, 4.5}}; cout << m.sum() << endl; IntSet s{3, 1, 3}; cout << s.size() << s.has(1) << s.has(2) << endl;
  cout << total({1, 2, 3}) << " " << total({}) << " " << biggest({1.5, 9.25, 3}) << endl; vector<Bag> bags; bags.push_back({"u", "v"}); bags[0].show(); auto p = make_unique<Bag>("y", 1); p->show();
  for (const char* w : {"ab", "c"}) cout << w << strlen(w) << " "; vector<const char*> ws{"d", "ef"}; for (const char* w : ws) cout << w; cout << endl;
}
