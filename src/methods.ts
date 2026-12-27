// リスト・配列・文字列・辞書・集合・スマートポインタなどのメソッド (C++ と同じ名前)。
// 空のリストの front() など、C++ では壊れる操作は、ランタイムで確かめてエラーにする。
import type { Type } from "./ir.ts";
import { T, itemOf } from "./types.ts";

export interface Method {
  args: Type[];
  opt?: number; // 省略できる引数の数 (後ろから)
  ret?: Type;
  mut?: boolean; // 中身を書き換える
  range?: number; // この番号の引数から2つは、同じ入れ物の始まりと終わりのイテレータ
  make?: Type; // 引数から、この型の値を作って入れる (emplace_back(1, 2) など)。数と型は make の作り方で決まる
  cpp: (o: string, a: string[], bid: string) => string;
}
export type Methods = Record<string, Method | Method[]>;
const int = (s: string) => `static_cast<int>(${s})`;
const idx = (s: string) => `static_cast<std::size_t>(${s})`;
const plain = (name: string, args: Type[], ret?: Type, o: Partial<Method> = {}): Method => ({ args, ret, cpp: (x, a) => `${x}.${name}(${a.join(", ")})`, ...o });
const size: Method = { args: [], ret: T.int, cpp: (o) => int(`${o}.size()`) };
const empty = plain("empty", [], T.bool);
const clear = plain("clear", [], undefined, { mut: true });
const checked = (name: string, ret?: Type, mut?: boolean): Method => ({ args: [], ret, mut, cpp: (o, _a, b) => `rt_${name}(${o}, ${b})` });

export function methodsOf(t: Type): Methods | null {
  const It: Type = { k: "iter", of: t }, Rit: Type = { k: "iter", of: t, rev: true };
  const iters: Methods = { begin: plain("begin", [], It), end: plain("end", [], It), cbegin: plain("begin", [], It), cend: plain("end", [], It) };
  const rev: Methods = { rbegin: plain("rbegin", [], Rit), rend: plain("rend", [], Rit) };
  const swap = plain("swap", [{ k: "ref", elem: t }], undefined, { mut: true });
  switch (t.k) {
    case "list": {
      const E = t.elem;
      return {
        size, empty, clear, swap, ...iters, ...rev,
        at: plain("at", [T.int], E),
        front: checked("front", E),
        back: checked("back", E),
        push_back: plain("push_back", [E], undefined, { mut: true }),
        emplace_back: plain("emplace_back", [], undefined, { mut: true, make: E }),
        pop_back: checked("pop_back", undefined, true),
        insert: [
          { args: [T.int, E], mut: true, cpp: (o, [i, v], b) => `rt_insert(${o}, ${i}, ${v}, ${b})` },
          plain("insert", [It, E], It, { mut: true }),
          plain("insert", [It, T.raw, T.raw], It, { mut: true, range: 1 }),
          ...(["list", "struct", "pair", "tuple", "array", "raw"].includes(E.k) ? [] : [{ args: [It, t], ret: It, mut: true, cpp: (o: string, [i, l]: string[]) => `${o}.insert(${i}, ${l.replace(/^std::[^{]*(?=\{)/, "")})` }]), // v.insert(v.end(), {1, 2})
        ],
        erase: [
          { args: [T.int], mut: true, cpp: (o, [i], b) => `rt_erase(${o}, ${i}, ${b})` },
          plain("erase", [It], It, { mut: true }),
          plain("erase", [It, It], It, { mut: true }),
        ],
        resize: [
          { args: [T.int], mut: true, cpp: (o, [n], b) => `rt_resize(${o}, ${n}, ${b})` },
          { args: [T.int, E], mut: true, cpp: (o, [n, v]) => `${o}.resize(${idx(n)}, ${v})` },
        ],
        assign: [
          { args: [T.int, E], mut: true, cpp: (o, [n, v]) => `${o}.assign(${idx(n)}, ${v})` },
          plain("assign", [T.raw, T.raw], undefined, { mut: true, range: 0 }),
        ],
        ...(t.deque ? { push_front: plain("push_front", [E], undefined, { mut: true }), emplace_front: plain("emplace_front", [], undefined, { mut: true, make: E }), pop_front: checked("pop_front", undefined, true) } as Methods
          : { reserve: { args: [T.int], mut: true, cpp: (o: string, [n]: string[]) => `${o}.reserve(${idx(n)})` }, capacity: { args: [], ret: T.int, cpp: (o: string) => int(`${o}.capacity()`) }, data: plain("data", [], { k: "ptr", elem: E }), shrink_to_fit: plain("shrink_to_fit", [], undefined, { mut: true }) } as Methods),
      };
    }
    case "array": {
      if (t.c) return null; // C の配列にはメソッドがない
      const E = t.elem;
      return { size, empty, swap, ...iters, ...rev, at: plain("at", [T.int], E), front: plain("front", [], E), back: plain("back", [], E), fill: plain("fill", [E], undefined, { mut: true }), data: plain("data", [], { k: "ptr", elem: E }) };
    }
    case "string": {
      const find = (name: string): Method[] => [T.string, T.char].map((A) => ({ args: [A, T.int], opt: 1, ret: T.int, cpp: (o: string, a: string[]) => int(`${o}.${name}(${a.join(", ")})`) })); // 見つからないと -1
      return {
        size, length: size, empty, clear, swap, ...iters, ...rev,
        at: plain("at", [T.int], T.char),
        front: checked("front", T.char),
        back: checked("back", T.char),
        substr: plain("substr", [T.int, T.int], T.string, { opt: 1 }),
        find: find("find"), rfind: find("rfind"), find_first_of: find("find_first_of"), find_last_of: find("find_last_of"), find_first_not_of: find("find_first_not_of"), find_last_not_of: find("find_last_not_of"),
        contains: { args: [T.string], ret: T.bool, cpp: (o, [s]) => `(${o}.find(${s}) != std::string::npos)` },
        starts_with: plain("starts_with", [T.string], T.bool),
        ends_with: plain("ends_with", [T.string], T.bool),
        compare: [plain("compare", [T.string], T.int), plain("compare", [T.int, T.int, T.string], T.int)],
        push_back: plain("push_back", [T.char], undefined, { mut: true }),
        pop_back: checked("pop_back", undefined, true),
        append: [plain("append", [T.string], T.string, { mut: true }), { args: [T.int, T.char], ret: T.string, mut: true, cpp: (o, [n, c]) => `${o}.append(${idx(n)}, ${c})` }],
        insert: [{ args: [T.int, T.string], mut: true, cpp: (o, a) => `${o}.insert(${idx(a[0])}, ${a[1]})` }, plain("insert", [It, T.char], It, { mut: true })],
        erase: [
          { args: [T.int, T.int], opt: 1, mut: true, cpp: (o, a) => `${o}.erase(${a.map(idx).join(", ")})` },
          plain("erase", [It], It, { mut: true }), plain("erase", [It, It], It, { mut: true }),
        ],
        replace: { args: [T.int, T.int, T.string], mut: true, cpp: (o, [i, n, s]) => `${o}.replace(${idx(i)}, ${idx(n)}, ${s})` },
        resize: { args: [T.int, T.char], opt: 1, mut: true, cpp: (o, [n, ...r]) => `${o}.resize(${[idx(n), ...r].join(", ")})` },
        c_str: plain("c_str", [], T.cstr),
        reserve: { args: [T.int], mut: true, cpp: (o, [n]) => `${o}.reserve(${idx(n)})` },
      };
    }
    case "dict": {
      const P = itemOf(t)!, done: Type = { k: "pair", a: It, b: T.bool };
      return {
        size, empty, clear, swap, ...iters, ...(t.hash ? {} : rev),
        at: plain("at", [t.key], t.value),
        contains: plain("contains", [t.key], T.bool),
        count: { args: [t.key], ret: T.int, cpp: (o, [k]) => int(`${o}.count(${k})`) },
        find: plain("find", [t.key], It),
        erase: [{ args: [t.key], ret: T.int, mut: true, cpp: (o, [k]) => int(`${o}.erase(${k})`) }, plain("erase", [It], It, { mut: true }), plain("erase", [It, It], It, { mut: true })],
        insert: plain("insert", [P], done, { mut: true }),
        insert_or_assign: plain("insert_or_assign", [t.key, t.value], done, { mut: true }),
        emplace: plain("emplace", [t.key, t.value], done, { mut: true }),
        try_emplace: plain("try_emplace", [t.key, t.value], done, { mut: true, opt: 1 }),
        ...(t.hash ? {} : { lower_bound: plain("lower_bound", [t.key], It), upper_bound: plain("upper_bound", [t.key], It) }),
      };
    }
    case "set": {
      const E = t.elem;
      const done: Type = t.multi ? It : { k: "pair", a: It, b: T.bool }, ins: Method = plain("insert", [E], done, { mut: true }); // 入った場所と、新しく入ったか
      return {
        size, empty, clear, swap, ...iters, ...(t.hash ? {} : rev),
        insert: [ins, plain("insert", [T.raw, T.raw], undefined, { mut: true, range: 0 })],
        emplace: plain("emplace", [], undefined, { mut: true, make: E }),
        erase: [{ args: [E], ret: T.int, mut: true, cpp: (o, [k]) => int(`${o}.erase(${k})`) }, plain("erase", [It], It, { mut: true }), plain("erase", [It, It], It, { mut: true })],
        contains: plain("contains", [E], T.bool),
        count: { args: [E], ret: T.int, cpp: (o, [k]) => int(`${o}.count(${k})`) },
        find: plain("find", [E], It),
        ...(t.hash ? {} : { lower_bound: plain("lower_bound", [E], It), upper_bound: plain("upper_bound", [E], It) }),
      };
    }
    case "queue": {
      const E = t.elem;
      const out: Methods = { size, empty, swap, push: plain("push", [E], undefined, { mut: true }), emplace: plain("emplace", [], undefined, { mut: true, make: E }), pop: checked("pop", undefined, true) };
      return t.kind === "queue" ? { ...out, front: checked("front", E), back: checked("back", E) } : { ...out, top: checked("top", E) };
    }
    case "opt": return {
      has_value: plain("has_value", [], T.bool),
      value: plain("value", [], t.elem),
      value_or: { args: [t.elem], ret: t.elem, cpp: (o, [v]) => `${o}.value_or(${v})` },
      reset: plain("reset", [], undefined, { mut: true }),
      emplace: plain("emplace", [], undefined, { mut: true, make: t.elem }),
    };
    case "pair": case "tuple": return { swap };
    case "ptr": {
      if (!t.smart) return null;
      if (t.smart === "weak") return { lock: plain("lock", [], { k: "ptr", elem: t.elem, smart: "shared" }), expired: plain("expired", [], T.bool), use_count: { args: [], ret: T.int, cpp: (o) => int(`${o}.use_count()`) }, reset: plain("reset", [], undefined, { mut: true }) };
      return {
        get: plain("get", [], { k: "ptr", elem: t.elem }),
        reset: { args: [{ k: "ptr", elem: t.elem }], opt: 1, mut: true, cpp: (o, a) => `${o}.reset(${a[0] === "nullptr" ? "" : a.join("")})` },
        ...(t.smart === "shared" ? { use_count: { args: [], ret: T.int, cpp: (o: string) => int(`${o}.use_count()`) } } : { release: plain("release", [], { k: "ptr", elem: t.elem }, { mut: true }) }),
      } as Methods;
    }
    default: return null;
  }
}
