class Observer { public: virtual void notify(int v) = 0; virtual ~Observer() {} };
class Subject { private: vector<Observer*> obs; int value = 0; public: void attach(Observer* o) { obs.push_back(o); } void detach(Observer* o) { obs.erase(remove(obs.begin(), obs.end(), o), obs.end()); } void set(int v) { value = v; for (Observer* o : obs) o->notify(v); } };
class Printer : public Observer { private: string id; public: Printer(string i) : id(i) {} void notify(int v) override { cout << id << v << " "; } };
class Sum : public Observer { public: int total = 0; void notify(int v) override { total += v; } };
class Singleton { private: Singleton() { cout << "made "; } int n = 0; public: Singleton(const Singleton&) = delete; Singleton& operator=(const Singleton&) = delete; static Singleton& get() { static Singleton s; return s; } int next() { return ++n; } };
enum class Kind { Circle, Square }; 
struct Shape { virtual double area() const = 0; virtual ~Shape() = default; };
struct Circle : public Shape { double r; Circle(double r) : r(r) {} double area() const override { return 3 * r * r; } };
struct Square : public Shape { double a; Square(double a) : a(a) {} double area() const override { return a * a; } };
unique_ptr<Shape> make(Kind k, double x) { switch (k) { case Kind::Circle: return make_unique<Circle>(x); case Kind::Square: return make_unique<Square>(x); } return nullptr; }
int main() { Subject s; Printer a("a"), b("b"); Sum t; s.attach(&a); s.attach(&b); s.attach(&t); s.set(5); s.detach(&a); s.set(6); cout << t.total << endl; Singleton::get().next(); cout << Singleton::get().next() << endl; auto p = make(Kind::Circle, 2); cout << p->area() << make(Kind::Square, 3)->area() << endl; Shape* raw = p.get(); if (dynamic_cast<Square*>(raw) == nullptr) cout << "not square" << endl; }
