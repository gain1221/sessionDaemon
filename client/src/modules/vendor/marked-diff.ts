// @ts-nocheck —— 文本差异算法子集（保持原算法结构）
// sessionDae/client/src/modules/vendor/marked-diff.ts
//
// 文本差异算法（字符/词级与行级 diff）：marked 18.x 的 npm 包不再导出这两个工具，
// 而前端消息差异视图依赖它们，因此以独立模块形式保留，
// 输出结构：Array<{ value, added, removed, count }>。

var DiffBase = class {
    diff(e, t, n = {}) {
      let r;
      typeof n == `function` ? (r = n, n = {}) : `callback` in n && (r = n.callback);
      let i = this.castInput(e, n),
        a = this.castInput(t, n),
        o = this.removeEmpty(this.tokenize(i, n)),
        s = this.removeEmpty(this.tokenize(a, n));
      return this.diffWithOptionsObj(o, s, n, r);
    }
    diffWithOptionsObj(e, t, n, r) {
      let i = e => {
          if (e = this.postProcess(e, n), r) setTimeout(function () {
            r(e);
          }, 0);else return e;
        },
        a = t.length,
        o = e.length,
        s = 1,
        c = a + o;
      n.maxEditLength != null && (c = Math.min(c, n.maxEditLength));
      let l = n.timeout ?? 1 / 0,
        u = Date.now() + l,
        d = [{
          oldPos: -1,
          lastComponent: void 0
        }],
        f = this.extractCommon(d[0], t, e, 0, n);
      if (d[0].oldPos + 1 >= o && f + 1 >= a) return i(this.buildValues(d[0].lastComponent, t, e));
      let p = -1 / 0,
        m = 1 / 0,
        h = () => {
          for (let r = Math.max(p, -s); r <= Math.min(m, s); r += 2) {
            let s,
              c = d[r - 1],
              l = d[r + 1];
            c && (d[r - 1] = void 0);
            let u = !1;
            if (l) {
              let e = l.oldPos - r;
              u = l && 0 <= e && e < a;
            }
            let h = c && c.oldPos + 1 < o;
            if (!u && !h) d[r] = void 0;else {
              if (s = !h || u && c.oldPos < l.oldPos ? this.addToPath(l, !0, !1, 0, n) : this.addToPath(c, !1, !0, 1, n), f = this.extractCommon(s, t, e, r, n), s.oldPos + 1 >= o && f + 1 >= a) return i(this.buildValues(s.lastComponent, t, e)) || !0;
              d[r] = s, s.oldPos + 1 >= o && (m = Math.min(m, r - 1)), f + 1 >= a && (p = Math.max(p, r + 1));
            }
          }
          s++;
        };
      if (r) (function e() {
        setTimeout(function () {
          if (s > c || Date.now() > u) return r(void 0);
          h() || e();
        }, 0);
      })();else for (; s <= c && Date.now() <= u;) {
        let e = h();
        if (e) return e;
      }
    }
    addToPath(e, t, n, r, i) {
      let a = e.lastComponent;
      return a && !i.oneChangePerToken && a.added === t && a.removed === n ? {
        oldPos: e.oldPos + r,
        lastComponent: {
          count: a.count + 1,
          added: t,
          removed: n,
          previousComponent: a.previousComponent
        }
      } : {
        oldPos: e.oldPos + r,
        lastComponent: {
          count: 1,
          added: t,
          removed: n,
          previousComponent: a
        }
      };
    }
    extractCommon(e, t, n, r, i) {
      let a = t.length,
        o = n.length,
        s = e.oldPos,
        c = s - r,
        l = 0;
      for (; c + 1 < a && s + 1 < o && this.equals(n[s + 1], t[c + 1], i);) c++, s++, l++, i.oneChangePerToken && (e.lastComponent = {
        count: 1,
        previousComponent: e.lastComponent,
        added: !1,
        removed: !1
      });
      return l && !i.oneChangePerToken && (e.lastComponent = {
        count: l,
        previousComponent: e.lastComponent,
        added: !1,
        removed: !1
      }), e.oldPos = s, c;
    }
    equals(e, t, n) {
      return n.comparator ? n.comparator(e, t) : e === t || !!n.ignoreCase && e.toLowerCase() === t.toLowerCase();
    }
    removeEmpty(e) {
      let t = [];
      for (let n = 0; n < e.length; n++) e[n] && t.push(e[n]);
      return t;
    }
    castInput(e, t) {
      return e;
    }
    tokenize(e, t) {
      return Array.from(e);
    }
    join(e) {
      return e.join(``);
    }
    postProcess(e, t) {
      return e;
    }
    get useLongestToken() {
      return !1;
    }
    buildValues(e, t, n) {
      let r = [],
        i;
      for (; e;) r.push(e), i = e.previousComponent, delete e.previousComponent, e = i;
      r.reverse();
      let a = r.length,
        o = 0,
        s = 0,
        c = 0;
      for (; o < a; o++) {
        let e = r[o];
        if (e.removed) e.value = this.join(n.slice(c, c + e.count)), c += e.count;else {
          if (!e.added && this.useLongestToken) {
            let r = t.slice(s, s + e.count);
            r = r.map(function (e, t) {
              let r = n[c + t];
              return r.length > e.length ? r : e;
            }), e.value = this.join(r);
          } else e.value = this.join(t.slice(s, s + e.count));
          s += e.count, e.added || (c += e.count);
        }
      }
      return r;
    }
  },
  WORD_CHAR_CLASS = `a-zA-Z0-9_\\u{AD}\\u{C0}-\\u{D6}\\u{D8}-\\u{F6}\\u{F8}-\\u{2C6}\\u{2C8}-\\u{2D7}\\u{2DE}-\\u{2FF}\\u{1E00}-\\u{1EFF}`;
RegExp(`[${WORD_CHAR_CLASS}]+|\\s+|[^${WORD_CHAR_CLASS}]`, `ug`);
var CHAR_DIFFER = new class extends DiffBase {
  tokenize(e) {
    let t = RegExp(`(\\r?\\n)|[${WORD_CHAR_CLASS}]+|[^\\S\\n\\r]+|[^${WORD_CHAR_CLASS}]`, `ug`);
    return e.match(t) || [];
  }
}();
function diffCharsImpl(e, t, n) {
  return CHAR_DIFFER.diff(e, t, n);
}
var LINE_DIFFER = new class extends DiffBase {
  constructor() {
    super(...arguments), this.tokenize = tokenizeLines;
  }
  equals(e, t, n) {
    return n.ignoreWhitespace ? (n.newlineIsToken && e.includes(`
`) || (e = e.trim()), n.newlineIsToken && t.includes(`
`) || (t = t.trim())) : n.ignoreNewlineAtEof && !n.newlineIsToken && (e.endsWith(`
`) && (e = e.slice(0, -1)), t.endsWith(`
`) && (t = t.slice(0, -1))), super.equals(e, t, n);
  }
}();
function diffLinesImpl(e, t, n) {
  return LINE_DIFFER.diff(e, t, n);
}
function tokenizeLines(e, t) {
  t.stripTrailingCr && (e = e.replace(/\r\n/g, `
`));
  let n = [],
    r = e.split(/(\n|\r\n)/);
  r[r.length - 1] || r.pop();
  for (let e = 0; e < r.length; e++) {
    let i = r[e];
    e % 2 && !t.newlineIsToken ? n[n.length - 1] += i : n.push(i);
  }
  return n;
}
new class extends DiffBase {
  constructor() {
    super(...arguments), this.tokenize = tokenizeLines;
  }
  get useLongestToken() {
    return !0;
  }
  castInput(e, t) {
    let {
      undefinedReplacement: n,
      stringifyReplacer: r = (e, t) => t === void 0 ? n : t
    } = t;
    return typeof e == `string` ? e : JSON.stringify(cloneForJsonDiff(e, null, null, r), null, `  `);
  }
  equals(e, t, n) {
    return super.equals(e.replace(/,([\r\n])/g, `$1`), t.replace(/,([\r\n])/g, `$1`), n);
  }
}();
function cloneForJsonDiff(e, t, n, r, i) {
  t ||= [], n ||= [], r && (e = r(i === void 0 ? `` : i, e));
  let a = 0,
    o;
  for (; a < t.length; a += 1) if (t[a] === e) return n[a];
  if (Object.prototype.toString.call(e) === `[object Array]`) {
    for (t.push(e), o = Array(e.length), n.push(o), a = 0; a < e.length; a += 1) o[a] = cloneForJsonDiff(e[a], t, n, r, String(a));
    return t.pop(), n.pop(), o;
  }
  if (e && e.toJSON && (e = e.toJSON()), typeof e == `object` && e) {
    t.push(e), o = {}, n.push(o);
    let i = [],
      s;
    for (s in e) Object.prototype.hasOwnProperty.call(e, s) && i.push(s);
    for (i.sort(), a = 0; a < i.length; a += 1) s = i[a], o[s] = cloneForJsonDiff(e[s], t, n, r, s);
    t.pop(), n.pop();
  } else o = e;
  return o;
}

/** 字符/词级 diff：按 换行 / 词字符 / 空白 / 其它 切分后求最短编辑脚本。 */
export function diffChars(oldStr: string, newStr: string, options: any = {}): any[] {
  return (CHAR_DIFFER as any).diff(oldStr, newStr, options);
}

/** 行级 diff：按行切分，支持 ignoreWhitespace / newlineIsToken / ignoreNewlineAtEof / stripTrailingCr。 */
export function diffLines(oldStr: string, newStr: string, options: any = {}): any[] {
  return (LINE_DIFFER as any).diff(oldStr, newStr, options);
}

export { DiffBase };
