// variant・visit・namespace・関数ポインタ・string_view・ビット
struct Circle { double r; };
struct Rect { double w; double h; };
namespace geo { double area(const Circle& c) { return 3 * c.r * c.r; } double area(const Rect& r) { return r.w * r.h; } int level() { return 2; } }
enum class Token { Num, Plus, Star, End };
const int READ = 1;
const int WRITE = 2;
const int EXEC = 4;
const char* tokenName(Token t) { switch (t) { case Token::Num: return "Num"; case Token::Plus: return "Plus"; case Token::Star: return "Star"; default: return "End"; } }
int twice(int x) { return x * 2; }
int square(int x) { return x * x; }
int applyAll(int x, const vector<function<int(int)>>& fs) { for (auto f : fs) x = f(x); return x; }
size_t vowels(string_view s) { return count_if(s.begin(), s.end(), [](char c) { return string_view("aeiou").find(c) != string_view::npos; }); }
int main() {
  vector<variant<Circle, Rect>> v{Circle{2}, Rect{3, 4}}; double sum = 0; for (const auto& s : v) sum += visit([](const auto& x) { return geo::area(x); }, s); cout << sum << " " << geo::level() << endl;
  variant<int, string> x = 5; cout << holds_alternative<int>(x) << get<int>(x); x = string("hi"); cout << x.index() << get<string>(x) << endl;
  for (Token t : {Token::Num, Token::Star, Token::End}) cout << tokenName(t) << static_cast<int>(t) << " "; cout << endl;
  int f = READ | EXEC; f &= ~READ; f ^= WRITE; cout << f << ((f & EXEC) ? "x" : "-") << (f << 3) << (f >> 1) << endl;
  int (*fp)(int) = twice; cout << fp(4); fp = &square; cout << fp(4) << applyAll(3, {twice, square}) << endl;
  cout << vowels("education") << " " << string_view("hello world").substr(6) << endl; bitset<8> b(37); cout << b << " " << b.count() << " " << popcount(37u) << endl;
}
