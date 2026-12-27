class Shape { public: virtual ~Shape() = default; virtual double area() const = 0; virtual string name() const { return "shape"; } };
class Circle : public Shape { private: double r; public: explicit Circle(double r) : r(r) {} double area() const override { return 3.14159 * r * r; } string name() const override { return "circle"; } };
class Rect : public Shape { protected: double w; double h; public: Rect(double w, double h) : w(w), h(h) {} double area() const override { return w * h; } };
class Square : public Rect { public: Square(double a) : Rect(a, a) {} string name() const override { return "square"; } };
int main() {
  vector<unique_ptr<Shape>> v;
  v.push_back(make_unique<Circle>(2)); v.push_back(make_unique<Rect>(3, 4)); v.push_back(make_unique<Square>(5));
  for (const auto& s : v) cout << s->name() << " " << fixed << setprecision(3) << s->area() << "\n";
  double sum = 0; for (auto& s : v) sum += s->area();
  cout << sum << endl; cout << defaultfloat << sum << endl;
  if (auto* c = dynamic_cast<Circle*>(v[0].get())) cout << "is circle " << c->area() << endl;
}
