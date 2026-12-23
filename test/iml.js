'use strict';

// A small evaluator for the part of Make's IML (the {{...}} expressions) that this app uses, so the
// request and the output mapping of every module can be checked offline against API fixtures.
//
// It is NOT Make's runtime. It knows plain paths (parameters.x, item.a.b, body.data[1] with Make's
// 1-based index, headers.`retry-after`), strings, numbers, true/false, = != and >, and exactly these
// functions: ifempty, if, join, switch, toCollection, and for dates addHours and formatDate (UTC) with `now` (scope.now, so a test can fix the clock). Anything else throws, so the app files cannot quietly grow
// logic this file does not model. What Make itself does with the result (see README) is not tested here.

const isEmpty = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
const truthy = (v) => !isEmpty(v) && v !== false;

const tokenize = (src) => {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '"') {
      let j = i + 1;
      let s = '';
      while (src[j] !== '"') {
        if (j >= src.length) throw new Error(`unterminated string in {{${src}}}`);
        if (src[j] === '\\') j++;
        s += src[j++];
      }
      out.push({ t: 'str', v: s });
      i = j + 1;
    } else if ('();'.includes(c)) {
      out.push({ t: c });
      i++;
    } else if (c === '>') {
      out.push({ t: 'op', v: '>' });
      i++;
    } else if (c === '=' || (c === '!' && src[i + 1] === '=')) {
      out.push({ t: 'op', v: c === '=' ? '=' : '!=' });
      i += c === '=' ? 1 : 2;
    } else if (/[0-9]/.test(c) || (c === '-' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^-?[0-9]+(\.[0-9]+)?/.exec(src.slice(i));
      out.push({ t: 'num', v: Number(m[0]) });
      i += m[0].length;
    } else {
      // a path or a function name: letters, digits, dots, [n], `quoted segments`
      let j = i;
      let tick = false;
      while (j < src.length && (tick || !/[\s();=!>]/.test(src[j]))) {
        if (src[j] === '`') tick = !tick;
        j++;
      }
      out.push({ t: 'id', v: src.slice(i, j) });
      i = j;
    }
  }
  return out;
};

const segments = (id) => {
  const segs = [];
  const re = /`([^`]*)`|([^.[\]`]+)|\[(\d+)\]/g;
  let m;
  while ((m = re.exec(id))) segs.push(m[3] !== undefined ? { index: Number(m[3]) } : m[1] !== undefined ? m[1] : m[2]);
  return segs;
};

const lookup = (id, scope) => {
  if (id === 'true') return true;
  if (id === 'false') return false;
  if (id === 'now') return scope.now ?? new Date();
  let cur = scope;
  for (const seg of segments(id)) {
    if (cur === undefined || cur === null) return undefined;
    cur = typeof seg === 'object' ? (Array.isArray(cur) ? cur[seg.index - 1] : undefined) : cur[seg];
  }
  return cur;
};

// Dates: `now` is scope.now (a Date, so a test can fix the clock); addHours and formatDate work in UTC.
const FUNCTIONS = {
  addHours: (d, n) => new Date(new Date(d).getTime() + n * 3600 * 1000),
  formatDate: (d, format, zone) => {
    if (zone !== undefined && zone !== 'UTC') throw new Error(`formatDate time zone ${zone} is not modelled by test/iml.js`);
    if (format !== 'YYYY-MM-DDTHH:mm:ss') throw new Error(`formatDate format ${format} is not modelled by test/iml.js`);
    return new Date(d).toISOString().slice(0, 19);
  },
  encodeURL: (v) => encodeURIComponent(String(v ?? '')),
  contains: (text, search) => String(text ?? '').includes(String(search)),
  ifempty: (a, b) => (isEmpty(a) ? b : a),
  if: (c, a, b) => (truthy(c) ? a : b),
  join: (arr, sep) => (Array.isArray(arr) ? arr.join(sep) : ''),
  // An array of {key, value} rows as one collection ({ key: value }). Make's standard way to send a list of rows as
  // headers or a query. Anything that is not an array is an empty collection.
  toCollection: (arr, keyName, valueName) => Object.fromEntries((Array.isArray(arr) ? arr : []).map((row) => [row?.[keyName], row?.[valueName]])),
  switch: (v, ...rest) => {
    for (let i = 0; i + 1 < rest.length; i += 2) if (rest[i] === v) return rest[i + 1];
    return rest.length % 2 === 1 ? rest[rest.length - 1] : undefined;
  },
};

const evaluate = (src, scope) => {
  const tokens = tokenize(src);
  let p = 0;
  const peek = () => tokens[p];
  const eat = (t) => {
    if (!tokens[p] || tokens[p].t !== t) throw new Error(`expected ${t} in {{${src}}}`);
    return tokens[p++];
  };
  const term = () => {
    const tok = tokens[p++];
    if (!tok) throw new Error(`unexpected end of {{${src}}}`);
    if (tok.t === 'str' || tok.t === 'num') return tok.v;
    if (tok.t !== 'id') throw new Error(`unexpected ${tok.t} in {{${src}}}`);
    if (peek() && peek().t === '(') {
      eat('(');
      const args = [];
      if (peek() && peek().t !== ')') {
        args.push(expr());
        while (peek() && peek().t === ';') { eat(';'); args.push(expr()); }
      }
      eat(')');
      if (!Object.hasOwn(FUNCTIONS, tok.v)) throw new Error(`IML function ${tok.v}() is not modelled by test/iml.js`);
      return FUNCTIONS[tok.v](...args);
    }
    return lookup(tok.v, scope);
  };
  const expr = () => {
    const left = term();
    if (peek() && peek().t === 'op') {
      const op = tokens[p++].v;
      const right = term();
      if (op === '>') return typeof left === 'string' && typeof right === 'string' ? left > right : Number(left) > Number(right);
      return op === '=' ? left === right : left !== right;
    }
    return left;
  };
  const value = expr();
  if (p !== tokens.length) throw new Error(`trailing input in {{${src}}}`);
  return value;
};

const EXPR = /\{\{([\s\S]*?)\}\}/g;

/** A string with {{...}} parts. One expression and nothing else keeps its type; otherwise text. */
const template = (str, scope) => {
  if (typeof str !== 'string') return str;
  const whole = /^\{\{([\s\S]*)\}\}$/.exec(str);
  if (whole && !whole[1].includes('}}')) return evaluate(whole[1], scope);
  return str.replace(EXPR, (_, e) => {
    const v = evaluate(e, scope);
    return v === undefined || v === null ? '' : String(v);
  });
};

/** Every expression of a value (string, array or object), as source text. */
const expressions = (value, out = []) => {
  if (typeof value === 'string') for (const m of value.matchAll(EXPR)) out.push(m[1]);
  else if (Array.isArray(value)) value.forEach((v) => expressions(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => expressions(v, out));
  return out;
};

/** The paths (no function calls) an expression reads. */
const pathsIn = (src) => tokenize(src).filter((t, i, a) => t.t === 'id' && !(a[i + 1] && a[i + 1].t === '(') && !['true', 'false'].includes(t.v)).map((t) => t.v);

/** An object with its templates resolved. Empty results are dropped, which is what Make does with empty optional fields (README: verify in Make). */
const resolveMap = (map, scope) => {
  if (typeof map !== 'object' || map === null) return template(map, scope);
  const out = {};
  for (const [k, v] of Object.entries(map || {})) {
    const r = typeof v === 'object' && v !== null && !Array.isArray(v) ? resolveMap(v, scope) : template(v, scope);
    if (!isEmpty(r) && !(typeof r === 'object' && !Array.isArray(r) && Object.keys(r).length === 0)) out[k] = r;
  }
  return out;
};

/** The request one module would send: method, URL path (under the base), query, body and headers. */
const buildRequest = (base, comm, scope) => ({
  method: template(comm.method, scope),
  path: template(comm.url, scope),
  qs: resolveMap(comm.qs, scope),
  body: resolveMap(comm.body, scope),
  // The module's own headers are added to the base's, and win over a header of the same name (the worst case for the
  // key: the tests check a user cannot name one Authorization).
  headers: resolveMap({ ...base.headers, ...(typeof comm.headers === 'string' ? template(comm.headers, scope) : comm.headers) }, scope),
});

module.exports = { evaluate, template, expressions, pathsIn, resolveMap, buildRequest, isEmpty };
