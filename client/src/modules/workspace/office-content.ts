// sessionDae/client/src/modules/workspace/office-content.ts
// @ts-nocheck —— 模块内部使用宽松类型。
//
// 工作区 Office 文档预览（懒加载 chunk）：内嵌 inflate 解压与 xlsx/office 文本提取。

import { BUBBLE_COLOR_TOKENS } from "../transcript/part-1.ts";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";


var Const_0 = Uint8Array,
  Const_1 = Uint16Array,
  Const_2 = Int32Array,
  Const_3 = new Const_0([0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0, 0, 0, 0]),
  Const_4 = new Const_0([0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13, 0, 0]),
  Const_5 = new Const_0([16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]),
  Const_6 = function (e, t) {
    for (var n = new Const_1(31), r = 0; r < 31; ++r) n[r] = t += 1 << e[r - 1];
    for (var i = new Const_2(n[30]), r = 1; r < 30; ++r) for (var a = n[r]; a < n[r + 1]; ++a) i[a] = a - n[r] << 5 | r;
    return {
      b: n,
      r: i
    };
  },
  Const_7 = Const_6(Const_3, 2),
  Const_8 = Const_7.b,
  Const_9 = Const_7.r;
Const_8[28] = 258, Const_9[258] = 28;
var Const_10 = Const_6(Const_4, 0),
  Const_11 = Const_10.b;
Const_10.r;
for (var _ = new Const_1(32768), v = 0; v < 32768; ++v) {
  var y = (v & 43690) >> 1 | (v & 21845) << 1;
  y = (y & 52428) >> 2 | (y & 13107) << 2, y = (y & 61680) >> 4 | (y & 3855) << 4, _[v] = ((y & 65280) >> 8 | (y & 255) << 8) >> 1;
}
for (var b = function (e, t, n) {
    for (var r = e.length, i = 0, a = new Const_1(t); i < r; ++i) e[i] && ++a[e[i] - 1];
    var s = new Const_1(t);
    for (i = 1; i < t; ++i) s[i] = s[i - 1] + a[i - 1] << 1;
    var c;
    if (n) {
      c = new Const_1(1 << t);
      var l = 15 - t;
      for (i = 0; i < r; ++i) if (e[i]) for (var u = i << 4 | e[i], d = t - e[i], f = s[e[i] - 1]++ << d, p = f | (1 << d) - 1; f <= p; ++f) c[_[f] >> l] = u;
    } else for (c = new Const_1(r), i = 0; i < r; ++i) e[i] && (c[i] = _[s[e[i] - 1]++] >> 15 - e[i]);
    return c;
  }, x = new Const_0(288), v = 0; v < 144; ++v) x[v] = 8;
for (var v = 144; v < 256; ++v) x[v] = 9;
for (var v = 256; v < 280; ++v) x[v] = 7;
for (var v = 280; v < 288; ++v) x[v] = 8;
for (var S = new Const_0(32), v = 0; v < 32; ++v) S[v] = 5;
var Const_12 = b(x, 9, 1),
  Const_13 = b(S, 5, 1),
  Const_14 = function (e) {
    for (var t = e[0], n = 1; n < e.length; ++n) e[n] > t && (t = e[n]);
    return t;
  },
  Const_15 = function (e, t, n) {
    var r = t / 8 | 0;
    return (e[r] | e[r + 1] << 8) >> (t & 7) & n;
  },
  Const_16 = function (e, t) {
    var n = t / 8 | 0;
    return (e[n] | e[n + 1] << 8 | e[n + 2] << 16) >> (t & 7);
  },
  Const_17 = function (e) {
    return (e + 7) / 8 | 0;
  },
  Const_18 = function (e, t, n) {
    return (t == null || t < 0) && (t = 0), (n == null || n > e.length) && (n = e.length), new Const_0(e.subarray(t, n));
  },
  Const_19 = [`unexpected EOF`, `invalid block type`, `invalid length/literal`, `invalid distance`, `stream finished`, `no stream handler`,, `no callback`, `invalid UTF-8 data`, `invalid extra field`, `date not in range 1980-2099`, `filename too long`, `stream finishing`, `invalid zip data`, `comment too long`],
  Const_20 = function (e, t, n) {
    var r = Error(t || Const_19[e]);
    if (r.code = e, Error.captureStackTrace && Error.captureStackTrace(r, Const_20), !n) throw r;
    return r;
  },
  Const_21 = function (e, t, n, r) {
    var i = e.length,
      o = r ? r.length : 0,
      s = i * 8,
      d = !n,
      f = t.i,
      m = d || f != 2,
      h = t.f || 0,
      _ = t.p || 0,
      v = t.b || 0,
      y = t.l,
      x = t.d,
      S = t.m,
      D = t.n;
    if (!i || h && !y) return d ? new Const_0(0) : n.subarray(0, t.b || 0);
    d && (n = new Const_0(i * 3));
    var k = function (e) {
      var t = n.length;
      if (e > t) {
        var r = new Const_0(Math.max(t * 2, e));
        r.set(n), n = r;
      }
    };
    do {
      if (!y) {
        h = Const_15(e, _, 1);
        var A = Const_15(e, _ + 1, 3);
        if (_ += 3, !A) {
          var j = Const_17(_) + 4,
            M = e[j - 4] | e[j - 3] << 8,
            N = j + M;
          if (N > i) {
            f && Const_20(0);
            break;
          }
          m && k(v + M), n.set(e.subarray(j, Math.min(N, j + n.length - v)), v), t.b = v += M, t.p = _ = N * 8, t.f = h;
          continue;
        }
        if (A == 1) y = Const_12, x = Const_13, S = 9, D = 5;else if (A == 2) {
          var P = Const_15(e, _, 31) + 257,
            F = Const_15(e, _ + 10, 15) + 4,
            I = P + Const_15(e, _ + 5, 31) + 1;
          _ += 14;
          for (var L = new Const_0(I), R = new Const_0(19), z = 0; z < F; ++z) R[Const_5[z]] = Const_15(e, _ + z * 3, 7);
          _ += F * 3;
          for (var B = Const_14(R), V = (1 << B) - 1, H = b(R, B, 1), z = 0; z < I;) {
            var U = H[Const_15(e, _, V)];
            _ += U & 15;
            var j = U >> 4;
            if (j < 16) L[z++] = j;else {
              var W = 0,
                G = 0;
              for (j == 16 ? (G = 3 + Const_15(e, _, 3), _ += 2, W = L[z - 1]) : j == 17 ? (G = 3 + Const_15(e, _, 7), _ += 3) : j == 18 && (G = 11 + Const_15(e, _, 127), _ += 7); G--;) L[z++] = W;
            }
          }
          var K = L.subarray(0, P),
            q = L.subarray(P);
          S = Const_14(K), D = Const_14(q), y = b(K, S, 1), x = b(q, D, 1);
        } else Const_20(1);
        if (_ > s) {
          f && Const_20(0);
          break;
        }
      }
      m && k(v + 131072);
      for (var re = (1 << S) - 1, ie = (1 << D) - 1, J = _;; J = _) {
        var W = y[Const_16(e, _) & re],
          Y = W >> 4;
        if ((_ += W & 15) > s) {
          f && Const_20(0);
          break;
        }
        if (W || Const_20(2), Y < 256) n[v++] = Y;else if (Y == 256) {
          J = _, y = null;
          break;
        } else {
          var X = Y - 254;
          if (Y > 264) {
            var z = Y - 257,
              Z = Const_3[z];
            X = Const_15(e, _, (1 << Z) - 1) + Const_8[z], _ += Z;
          }
          var Q = x[Const_16(e, _) & ie],
            $ = Q >> 4;
          Q || Const_20(3), _ += Q & 15;
          var q = Const_11[$];
          if ($ > 3) {
            var Z = Const_4[$];
            q += Const_16(e, _) & (1 << Z) - 1, _ += Z;
          }
          if (_ > s) {
            f && Const_20(0);
            break;
          }
          m && k(v + 131072);
          var ae = v + X;
          if (v < q) {
            var oe = o - q,
              se = Math.min(q, ae);
            for (oe + v < 0 && Const_20(3); v < se; ++v) n[v] = r[oe + v];
          }
          for (; v < ae; ++v) n[v] = n[v - q];
        }
      }
      t.l = y, t.p = J, t.b = v, t.f = h, y && (h = 1, t.m = S, t.d = x, t.n = D);
    } while (!h && (m || v < n.length));
    return v != n.length && d ? Const_18(n, 0, v) : n.subarray(0, v);
  },
  Const_22 = new Const_0(0),
  Const_23 = function (e, t) {
    return e[t] | e[t + 1] << 8;
  },
  Const_24 = function (e, t) {
    return (e[t] | e[t + 1] << 8 | e[t + 2] << 16 | e[t + 3] << 24) >>> 0;
  },
  Const_25 = function (e, t) {
    return Const_24(e, t) + Const_24(e, t + 4) * 4294967296;
  };
function Helper_26(e, t) {
  return Const_21(e, {
    i: 2
  }, t && t.out, t && t.dictionary);
}
var Const_27 = typeof TextDecoder < `u` && new TextDecoder();
try {
  Const_27.decode(Const_22, {
    stream: !0
  });
} catch {}
var Const_28 = function (e) {
  for (var t = ``, n = 0;;) {
    var r = e[n++],
      i = (r > 127) + (r > 223) + (r > 239);
    if (n + i > e.length) return {
      s: t,
      r: Const_18(e, n - 1)
    };
    i ? i == 3 ? (r = ((r & 15) << 18 | (e[n++] & 63) << 12 | (e[n++] & 63) << 6 | e[n++] & 63) - 65536, t += String.fromCharCode(55296 | r >> 10, 56320 | r & 1023)) : i & 1 ? t += String.fromCharCode((r & 31) << 6 | e[n++] & 63) : t += String.fromCharCode((r & 15) << 12 | (e[n++] & 63) << 6 | e[n++] & 63) : t += String.fromCharCode(r);
  }
};
function Helper_29(e, t) {
  if (t) {
    for (var n = ``, r = 0; r < e.length; r += 16384) n += String.fromCharCode.apply(null, e.subarray(r, r + 16384));
    return n;
  }
  if (Const_27) return Const_27.decode(e);
  var i = Const_28(e),
    a = i.s,
    n = i.r;
  return n.length && Const_20(8), a;
}
var Const_30 = function (e, t) {
    return t + 30 + Const_23(e, t + 26) + Const_23(e, t + 28);
  },
  Const_31 = function (e, t, n) {
    return t ? Helper_29(e) : n ? n(e) : Helper_29(e, !0);
  },
  Const_32 = function (e) {
    return new Date((e >> 25) + 1980, (e >> 21 & 15) - 1, e >> 16 & 31, e >> 11 & 31, e >> 5 & 63, (e & 31) << 1);
  },
  Const_33 = function (e, t, n) {
    var r = Const_23(e, t + 28),
      i = Const_23(e, t + 30),
      a = Const_31(e.subarray(t + 46, t + 46 + r), Const_23(e, t + 8) & 2048, n),
      o = t + 46 + r,
      s = Const_34(e, o, i, Const_24(e, t + 20), Const_24(e, t + 24), Const_24(e, t + 42)),
      c = s[0],
      l = s[1],
      u = s[2];
    return [Const_23(e, t + 10), Const_32(Const_24(e, t + 12)), c, l, a, o + i + Const_23(e, t + 32), Const_24(e, t + 38), u];
  },
  Const_34 = function (e, t, n, r, i, a) {
    var o = r == 0xffffffff,
      s = i == 0xffffffff,
      c = a == 0xffffffff,
      l = t + n;
    if (o + s + c) {
      for (; t + 4 < l; t += 4 + Const_23(e, t + 2)) if (Const_23(e, t) == 1) return [o ? Const_25(e, t + 4 + 8 * s) : r, s ? Const_25(e, t + 4) : i, c ? Const_25(e, t + 4 + 8 * (s + o)) : a, 1];
    }
    return [r, i, a, 0];
  };
function Helper_35(e, t) {
  for (var n = Object.create(null), r = e.length, i = r - 22; Const_24(e, i) != 0x6054b50; --i) (i < 0 || r - i > 65558) && Const_20(13);
  var o = Const_23(e, i + 8),
    s = Const_24(e, i + 16);
  if (Const_24(e, i - 20) == 0x7064b50) {
    var c = Const_25(e, i - 12);
    Const_24(e, c) == 0x6064b50 && (o = Const_24(e, c + 32), s = Const_25(e, c + 48));
  }
  if (!o) return n;
  for (var l = t && t.filter, u = t && t.filenameDecoder, d = 0; d < o; ++d) {
    var f = Const_33(e, s, u),
      p = f[0],
      m = f[1],
      h = f[2],
      g = f[3],
      _ = f[4],
      v = f[5],
      y = f[6],
      b = Const_30(e, f[7]);
    ((s = v) > r || b + h > r || p == 8 && g > h * 1032) && Const_20(13), (!l || l({
      name: _,
      compression: p,
      mtime: m,
      attrs: y,
      size: h,
      originalSize: g
    })) && (p ? p == 8 ? n[_] = Helper_26(e.subarray(b, b + h), {
      out: new Const_0(g)
    }) : Const_20(14, `unknown compression type ` + p) : n[_] = Const_18(e, b, b + h));
  }
  return n;
}
function Helper_36(e, t) {
  let n = t === `DOCX` ? /^word\/document\.xml$/ : t === `PPTX` ? /^ppt\/slides\/slide\d+\.xml$/ : /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/,
    r = 0,
    i = 0,
    a = Helper_35(e, {
      filter(e) {
        if (!n.test(e.name)) return !1;
        if (r += e.originalSize, ++i > 150 || r > 5242880 || e.originalSize < 0) throw Error();
        return !0;
      }
    }),
    o = e => {
      let t = Helper_29(a[e]);
      if (/<!DOCTYPE|<!ENTITY/i.test(t)) throw Error();
      let n = new DOMParser().parseFromString(t, `application/xml`);
      if (n.querySelector(`parsererror`)) throw Error();
      return n;
    },
    s = (e, t) => Array.from(e.getElementsByTagNameNS(`*`, t)),
    c = e => s(e, `t`).map(e => e.textContent).join(``),
    l = `xl/sharedStrings.xml`,
    u = a[l] ? s(o(l), `si`).map(c) : [],
    d = 4e3,
    f = 3e5,
    p = e => {
      if ((f -= e.length) < 0) throw Error();
      return e;
    };
  return Object.keys(a).filter(e => e !== l).sort((e, t) => e.localeCompare(t, `en`, {
    numeric: !0
  })).map(e => {
    let n = o(e),
      r = e.match(/(\d+)\.xml$/)?.[1];
    if (t === `XLSX`) {
      let e = s(n, `row`).slice(0, 200).map(e => {
        let t = [];
        for (let n of s(e, `c`)) {
          let e = n.getAttribute(`r`)?.match(/^[A-Z]+/)?.[0],
            r = e ? [...e].reduce((e, t) => 26 * e + t.charCodeAt(0) - 64, 0) - 1 : t.length;
          if (r >= 32 || d <= 0) continue;
          d--;
          let i = s(n, `v`)[0]?.textContent ?? ``;
          t[r] = p(n.getAttribute(`t`) === `s` ? u[Number(i)] ?? `` : i || c(n));
        }
        return Array.from(t, e => e ?? ``);
      }).filter(e => e.length);
      return {
        title: `工作表 ` + r,
        rows: e
      };
    }
    let i = s(n, `p`).slice(0, d).map(e => p(c(e))).filter(Boolean);
    return d -= i.length, {
      title: r ? `幻灯片 ` + r : `正文`,
      paragraphs: i
    };
  });
}
function OfficeContentView({
  bytes: e,
  label: n
}) {
  let r = React.useMemo(() => {
    try {
      return Helper_36(e, n);
    } catch {
      return [];
    }
  }, [e, n]);
  return r.length ? jsxRuntime.jsxs(`div`, {
    className: `sessionDae-office-content`,
    children: [jsxRuntime.jsxs(`small`, {
      style: {
        color: BUBBLE_COLOR_TOKENS.system
      },
      children: [`内容摘要 · 不含图片和原始排版`, n === `XLSX` ? ` · 每表最多 200 行、32 列` : ``]
    }), r.map((e, t) => jsxRuntime.jsxs(`section`, {
      children: [jsxRuntime.jsx(`h3`, {
        children: e.title
      }), e.rows ? jsxRuntime.jsx(`table`, {
        children: jsxRuntime.jsx(`tbody`, {
          children: e.rows.map((e, t) => jsxRuntime.jsx(`tr`, {
            children: e.map((e, t) => jsxRuntime.jsx(`td`, {
              children: e
            }, t))
          }, t))
        })
      }) : e.paragraphs.map((e, t) => jsxRuntime.jsx(`p`, {
        children: e
      }, t))]
    }, t))]
  }) : jsxRuntime.jsx(`div`, {
    className: `file-feedback`,
    children: `无法提取内容，请用本地应用打开或下载原件`
  });
}

export default OfficeContentView;
