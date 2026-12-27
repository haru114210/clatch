// = default の比べ方・if と switch の中の宣言・ranges・generate・部分的な並べかえ
struct Version { int major = 0; int minor = 0; auto operator<=>(const Version&) const = default; };
struct Person { string name; int age = 0; bool operator==(const Person&) const = default; };
int classify(int x) { switch (int r = x % 4; r) { case 0: return 100; case 1: case 2: return r * 10; default: break; } return -x; }
int main() {
  cout << (Version{1, 2} < Version{1, 10}) << (Version{2, 0} >= Version{1, 9}) << (Version{} == Version{0, 0}) << (Person{"a", 1} == Person{"a", 2}) << endl; for (int i = 4; i < 8; i++) cout << classify(i) << " "; cout << endl;
  vector<Person> p{{"Mio", 30}, {"Ken", 25}, {"Ai", 30}, {"Yu", 19}}; ranges::sort(p, {}, [](const Person& x) { return x.age; }); for (const auto& x : p) cout << x.name << x.age << " "; cout << endl; auto it = ranges::find_if(p, [](const Person& x) { return x.name == "Ai"; }); if (it != p.end()) cout << it - p.begin() << endl;
  vector<int> v(8); int seed = 7; generate(v.begin(), v.end(), [&] { return seed = seed * 13 % 31; }); for (int x : v) cout << x << " "; cout << endl; nth_element(v.begin(), v.begin() + 4, v.end()); cout << v[4] << " "; partial_sort(v.begin(), v.begin() + 3, v.end()); cout << v[0] << v[1] << v[2] << endl;
  sort(v.rbegin(), v.rend()); cout << is_sorted(v.begin(), v.end(), greater<>()) << *lower_bound(v.begin(), v.end(), 10, greater<int>()) << endl; auto q = partition(v.begin(), v.end(), [](int x) { return x > 9; }); cout << distance(v.begin(), q) << endl; vector<int> d(v.size()); adjacent_difference(v.begin(), v.end(), d.begin()); cout << d[1] << inner_product(v.begin(), v.end(), d.begin(), 0) << endl;
  v.erase(remove_if(v.begin(), v.end(), [](int x) { return x % 2; }), v.end()); cout << v.size() << any_of(v.begin(), v.end(), [](int x) { return x > 100; }) << endl; int x = 5; int old = exchange(x, 8); cout << old << x << clamp(x, 1, 6) << midpoint(2, 8) << endl; set<int> s1{1, 2, 3}, s2{2, 3, 4}; vector<int> u; set_intersection(s1.begin(), s1.end(), s2.begin(), s2.end(), back_inserter(u)); cout << u.size() << u[0] << endl;
}
