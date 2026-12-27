enum class Color { Red, Green = 5, Blue };
ostream& operator<<(ostream& os, Color c) { switch (c) { case Color::Red: return os << "Red"; case Color::Green: return os << "Green"; default: return os << "Blue"; } }
struct Item { string name; int price = 100; vector<Color> colors; };
constexpr int SIZE = 3;
int counter() { static int n = 0; return ++n; }
void change(int& a, int* b, int c) { a = 1; *b = 2; c = 3; }
int f(int x) { return x; }
double f(double x) { return x * 2; }
string f(const string& s) { return s + s; }
int sum() { return 0; }
template <typename T, typename... R> auto sum(T a, R... r) { return a + sum(r...); }
int main() { cout << Color::Green << (int)Color::Blue << static_cast<int>(Color::Red) << endl; Item a{"pen", 50, {Color::Red, Color::Blue}}, b{"cap"}; cout << a.name << a.price << a.colors[1] << b.price << b.colors.size() << endl; counter(); counter(); cout << counter() << endl; int x = 0, y = 0, z = 0; change(x, &y, z); cout << x << y << z << endl; cout << f(1) << f(1.5) << f("ab") << endl; cout << sum(1, 2, 3.5) << endl; auto [n, p, c] = a; cout << n << p << c.size() << endl; int arr[SIZE] = {1}; cout << arr[0] << arr[2] << endl; int k = 3; switch (k) { case 1: cout << "one"; case 3: cout << "three"; case 4: cout << "four"; break; default: cout << "?"; } cout << endl; do { cout << k--; } while (k > 0); cout << endl; for (int i = 0, j = 10; i < j; i += 3, j--) cout << i << "," << j << " "; cout << endl; int q = 5; q = q++ + 1; cout << q << endl; if (int h = q % 4; h == 2) cout << "h" << h << endl; else cout << "no" << h << endl; cout << (q > 3 ? "big" : "small") << endl; }
