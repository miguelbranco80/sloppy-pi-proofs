// Dafny program WriterCore.dfy compiled into JavaScript
// Copyright by the contributors to the Dafny Project
// SPDX-License-Identifier: MIT

const BigNumber = require('bignumber.js');
BigNumber.config({ MODULO_MODE: BigNumber.EUCLID })
let _dafny = (function() {
  let $module = {};
  $module.areEqual = function(a, b) {
    if (typeof a === 'string' && b instanceof _dafny.Seq) {
      // Seq.equals(string) works as expected,
      // and the catch-all else block handles that direction.
      // But the opposite direction doesn't work; handle it here.
      return b.equals(a);
    } else if (typeof a === 'number' && BigNumber.isBigNumber(b)) {
      // This conditional would be correct even without the `typeof a` part,
      // but in most cases it's probably faster to short-circuit on a `typeof`
      // than to call `isBigNumber`. (But it remains to properly test this.)
      return b.isEqualTo(a);
    } else if (typeof a !== 'object' || a === null || b === null) {
      return a === b;
    } else if (BigNumber.isBigNumber(a)) {
      return a.isEqualTo(b);
    } else if (a._tname !== undefined || (Array.isArray(a) && a.constructor.name == "Array")) {
      return a === b;  // pointer equality
    } else {
      return a.equals(b);  // value-type equality
    }
  }
  $module.toString = function(a) {
    if (a === null) {
      return "null";
    } else if (typeof a === "number") {
      return a.toFixed();
    } else if (BigNumber.isBigNumber(a)) {
      return a.toFixed();
    } else if (a._tname !== undefined) {
      return a._tname;
    } else {
      return a.toString();
    }
  }
  $module.escapeCharacter = function(cp) {
    let s = String.fromCodePoint(cp.value)
    switch (s) {
      case '\n': return "\\n";
      case '\r': return "\\r";
      case '\t': return "\\t";
      case '\0': return "\\0";
      case '\'': return "\\'";
      case '\"': return "\\\"";
      case '\\': return "\\\\";
      default: return s;
    };
  }
  $module.NewObject = function() {
    return { _tname: "object" };
  }
  $module.InstanceOfTrait = function(obj, trait) {
    return obj._parentTraits !== undefined && obj._parentTraits().includes(trait);
  }
  $module.Rtd_bool = class {
    static get Default() { return false; }
  }
  $module.Rtd_char = class {
    static get Default() { return 'D'; }  // See CharType.DefaultValue in Dafny source code
  }
  $module.Rtd_codepoint = class {
    static get Default() { return new _dafny.CodePoint('D'.codePointAt(0)); }
  }
  $module.Rtd_int = class {
    static get Default() { return BigNumber(0); }
  }
  $module.Rtd_number = class {
    static get Default() { return 0; }
  }
  $module.Rtd_ref = class {
    static get Default() { return null; }
  }
  $module.Rtd_array = class {
    static get Default() { return []; }
  }
  $module.ZERO = new BigNumber(0);
  $module.ONE = new BigNumber(1);
  $module.NUMBER_LIMIT = new BigNumber(0x20).multipliedBy(0x1000000000000);  // 2^53
  $module.Tuple = class Tuple extends Array {
    constructor(...elems) {
      super(...elems);
    }
    toString() {
      return "(" + arrayElementsToString(this) + ")";
    }
    equals(other) {
      if (this === other) {
        return true;
      }
      for (let i = 0; i < this.length; i++) {
        if (!_dafny.areEqual(this[i], other[i])) {
          return false;
        }
      }
      return true;
    }
    static Default(...values) {
      return Tuple.of(...values);
    }
    static Rtd(...rtdArgs) {
      return {
        Default: Tuple.from(rtdArgs, rtd => rtd.Default)
      };
    }
  }
  $module.Set = class Set extends Array {
    constructor() {
      super();
    }
    static get Default() {
      return Set.Empty;
    }
    toString() {
      return "{" + arrayElementsToString(this) + "}";
    }
    static get Empty() {
      if (this._empty === undefined) {
        this._empty = new Set();
      }
      return this._empty;
    }
    static fromElements(...elmts) {
      let s = new Set();
      for (let k of elmts) {
        s.add(k);
      }
      return s;
    }
    contains(k) {
      for (let i = 0; i < this.length; i++) {
        if (_dafny.areEqual(this[i], k)) {
          return true;
        }
      }
      return false;
    }
    add(k) {  // mutates the Set; use only during construction
      if (!this.contains(k)) {
        this.push(k);
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.length !== other.length) {
        return false;
      }
      for (let e of this) {
        if (!other.contains(e)) {
          return false;
        }
      }
      return true;
    }
    get Elements() {
      return this;
    }
    Union(that) {
      if (this.length === 0) {
        return that;
      } else if (that.length === 0) {
        return this;
      } else {
        let s = Set.of(...this);
        for (let k of that) {
          s.add(k);
        }
        return s;
      }
    }
    Intersect(that) {
      if (this.length === 0) {
        return this;
      } else if (that.length === 0) {
        return that;
      } else {
        let s = new Set();
        for (let k of this) {
          if (that.contains(k)) {
            s.push(k);
          }
        }
        return s;
      }
    }
    Difference(that) {
      if (this.length == 0 || that.length == 0) {
        return this;
      } else {
        let s = new Set();
        for (let k of this) {
          if (!that.contains(k)) {
            s.push(k);
          }
        }
        return s;
      }
    }
    IsDisjointFrom(that) {
      for (let k of this) {
        if (that.contains(k)) {
          return false;
        }
      }
      return true;
    }
    IsSubsetOf(that) {
      if (that.length < this.length) {
        return false;
      }
      for (let k of this) {
        if (!that.contains(k)) {
          return false;
        }
      }
      return true;
    }
    IsProperSubsetOf(that) {
      if (that.length <= this.length) {
        return false;
      }
      for (let k of this) {
        if (!that.contains(k)) {
          return false;
        }
      }
      return true;
    }
    get AllSubsets() {
      return this.AllSubsets_();
    }
    *AllSubsets_() {
      // Start by putting all set elements into a list, but don't include null
      let elmts = Array.of(...this);
      let n = elmts.length;
      let which = new Array(n);
      which.fill(false);
      let a = [];
      while (true) {
        yield Set.of(...a);
        // "add 1" to "which", as if doing a carry chain.  For every digit changed, change the membership of the corresponding element in "a".
        let i = 0;
        for (; i < n && which[i]; i++) {
          which[i] = false;
          // remove elmts[i] from a
          for (let j = 0; j < a.length; j++) {
            if (_dafny.areEqual(a[j], elmts[i])) {
              // move the last element of a into slot j
              a[j] = a[-1];
              a.pop();
              break;
            }
          }
        }
        if (i === n) {
          // we have cycled through all the subsets
          break;
        }
        which[i] = true;
        a.push(elmts[i]);
      }
    }
  }
  $module.MultiSet = class MultiSet extends Array {
    constructor() {
      super();
    }
    static get Default() {
      return MultiSet.Empty;
    }
    toString() {
      let s = "multiset{";
      let sep = "";
      for (let e of this) {
        let [k, n] = e;
        let ks = _dafny.toString(k);
        while (!n.isZero()) {
          n = n.minus(1);
          s += sep + ks;
          sep = ", ";
        }
      }
      s += "}";
      return s;
    }
    static get Empty() {
      if (this._empty === undefined) {
        this._empty = new MultiSet();
      }
      return this._empty;
    }
    static fromElements(...elmts) {
      let s = new MultiSet();
      for (let e of elmts) {
        s.add(e, _dafny.ONE);
      }
      return s;
    }
    static FromArray(arr) {
      let s = new MultiSet();
      for (let e of arr) {
        s.add(e, _dafny.ONE);
      }
      return s;
    }
    cardinality() {
      let c = _dafny.ZERO;
      for (let e of this) {
        let [k, n] = e;
        c = c.plus(n);
      }
      return c;
    }
    clone() {
      let s = new MultiSet();
      for (let e of this) {
        let [k, n] = e;
        s.push([k, n]);  // make sure to create a new array [k, n] here
      }
      return s;
    }
    findIndex(k) {
      for (let i = 0; i < this.length; i++) {
        if (_dafny.areEqual(this[i][0], k)) {
          return i;
        }
      }
      return this.length;
    }
    get(k) {
      let i = this.findIndex(k);
      if (i === this.length) {
        return _dafny.ZERO;
      } else {
        return this[i][1];
      }
    }
    contains(k) {
      return !this.get(k).isZero();
    }
    add(k, n) {
      let i = this.findIndex(k);
      if (i === this.length) {
        this.push([k, n]);
      } else {
        let m = this[i][1];
        this[i] = [k, m.plus(n)];
      }
    }
    update(k, n) {
      let i = this.findIndex(k);
      if (i < this.length && this[i][1].isEqualTo(n)) {
        return this;
      } else if (i === this.length && n.isZero()) {
        return this;
      } else if (i === this.length) {
        let m = this.slice();
        m.push([k, n]);
        return m;
      } else {
        let m = this.slice();
        m[i] = [k, n];
        return m;
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      }
      for (let e of this) {
        let [k, n] = e;
        let m = other.get(k);
        if (!n.isEqualTo(m)) {
          return false;
        }
      }
      return this.cardinality().isEqualTo(other.cardinality());
    }
    get Elements() {
      return this.Elements_();
    }
    *Elements_() {
      for (let i = 0; i < this.length; i++) {
        let [k, n] = this[i];
        while (!n.isZero()) {
          yield k;
          n = n.minus(1);
        }
      }
    }
    get UniqueElements() {
      return this.UniqueElements_();
    }
    *UniqueElements_() {
      for (let e of this) {
        let [k, n] = e;
        if (!n.isZero()) {
          yield k;
        }
      }
    }
    Union(that) {
      if (this.length === 0) {
        return that;
      } else if (that.length === 0) {
        return this;
      } else {
        let s = this.clone();
        for (let e of that) {
          let [k, n] = e;
          s.add(k, n);
        }
        return s;
      }
    }
    Intersect(that) {
      if (this.length === 0) {
        return this;
      } else if (that.length === 0) {
        return that;
      } else {
        let s = new MultiSet();
        for (let e of this) {
          let [k, n] = e;
          let m = that.get(k);
          if (!m.isZero()) {
            s.push([k, m.isLessThan(n) ? m : n]);
          }
        }
        return s;
      }
    }
    Difference(that) {
      if (this.length === 0 || that.length === 0) {
        return this;
      } else {
        let s = new MultiSet();
        for (let e of this) {
          let [k, n] = e;
          let d = n.minus(that.get(k));
          if (d.isGreaterThan(0)) {
            s.push([k, d]);
          }
        }
        return s;
      }
    }
    IsDisjointFrom(that) {
      let intersection = this.Intersect(that);
      return intersection.cardinality().isZero();
    }
    IsSubsetOf(that) {
      for (let e of this) {
        let [k, n] = e;
        let m = that.get(k);
        if (!n.isLessThanOrEqualTo(m)) {
          return false;
        }
      }
      return true;
    }
    IsProperSubsetOf(that) {
      return this.IsSubsetOf(that) && this.cardinality().isLessThan(that.cardinality());
    }
  }
  $module.CodePoint = class CodePoint {
    constructor(value) {
      this.value = value
    }
    equals(other) {
      if (this === other) {
        return true;
      }
      return this.value === other.value
    }
    isLessThan(other) {
      return this.value < other.value
    }
    isLessThanOrEqual(other) {
      return this.value <= other.value
    }
    toString() {
      return "'" + $module.escapeCharacter(this) + "'";
    }
    static isCodePoint(i) {
      return (
        (_dafny.ZERO.isLessThanOrEqualTo(i) && i.isLessThan(new BigNumber(0xD800))) ||
        (new BigNumber(0xE000).isLessThanOrEqualTo(i) && i.isLessThan(new BigNumber(0x11_0000))))
    }
  }
  $module.Seq = class Seq extends Array {
    constructor(...elems) {
      super(...elems);
    }
    static get Default() {
      return Seq.of();
    }
    static Create(n, init) {
      return Seq.from({length: n}, (_, i) => init(new BigNumber(i)));
    }
    static UnicodeFromString(s) {
      return new Seq(...([...s].map(c => new _dafny.CodePoint(c.codePointAt(0)))))
    }
    toString() {
      return "[" + arrayElementsToString(this) + "]";
    }
    toVerbatimString(asLiteral) {
      if (asLiteral) {
        return '"' + this.map(c => _dafny.escapeCharacter(c)).join("") + '"';
      } else {
        return this.map(c => String.fromCodePoint(c.value)).join("");
      }
    }
    static update(s, i, v) {
      if (typeof s === "string") {
        let p = s.slice(0, i);
        let q = s.slice(i.toNumber() + 1);
        return p.concat(v, q);
      } else {
        let t = s.slice();
        t[i] = v;
        return t;
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.length !== other.length) {
        return false;
      }
      for (let i = 0; i < this.length; i++) {
        if (!_dafny.areEqual(this[i], other[i])) {
          return false;
        }
      }
      return true;
    }
    static contains(s, k) {
      if (typeof s === "string") {
        return s.includes(k);
      } else {
        for (let x of s) {
          if (_dafny.areEqual(x, k)) {
            return true;
          }
        }
        return false;
      }
    }
    get Elements() {
      return this;
    }
    get UniqueElements() {
      return _dafny.Set.fromElements(...this);
    }
    static Concat(a, b) {
      if (typeof a === "string" || typeof b === "string") {
        // string concatenation, so make sure both operands are strings before concatenating
        if (typeof a !== "string") {
          // a must be a Seq
          a = a.join("");
        }
        if (typeof b !== "string") {
          // b must be a Seq
          b = b.join("");
        }
        return a + b;
      } else {
        // ordinary concatenation
        let r = Seq.of(...a);
        r.push(...b);
        return r;
      }
    }
    static JoinIfPossible(x) {
      try { return x.join(""); } catch(_error) { return x; }
    }
    static IsPrefixOf(a, b) {
      if (b.length < a.length) {
        return false;
      }
      for (let i = 0; i < a.length; i++) {
        if (!_dafny.areEqual(a[i], b[i])) {
          return false;
        }
      }
      return true;
    }
    static IsProperPrefixOf(a, b) {
      if (b.length <= a.length) {
        return false;
      }
      for (let i = 0; i < a.length; i++) {
        if (!_dafny.areEqual(a[i], b[i])) {
          return false;
        }
      }
      return true;
    }
  }
  $module.Map = class Map extends Array {
    constructor() {
      super();
    }
    static get Default() {
      return Map.of();
    }
    toString() {
      return "map[" + this.map(maplet => _dafny.toString(maplet[0]) + " := " + _dafny.toString(maplet[1])).join(", ") + "]";
    }
    static get Empty() {
      if (this._empty === undefined) {
        this._empty = new Map();
      }
      return this._empty;
    }
    findIndex(k) {
      for (let i = 0; i < this.length; i++) {
        if (_dafny.areEqual(this[i][0], k)) {
          return i;
        }
      }
      return this.length;
    }
    get(k) {
      let i = this.findIndex(k);
      if (i === this.length) {
        return undefined;
      } else {
        return this[i][1];
      }
    }
    contains(k) {
      return this.findIndex(k) < this.length;
    }
    update(k, v) {
      let m = this.slice();
      m.updateUnsafe(k, v);
      return m;
    }
    // Similar to update, but make the modification in-place.
    // Meant to be used in the map constructor.
    updateUnsafe(k, v) {
      let m = this;
      let i = m.findIndex(k);
      m[i] = [k, v];
      return m;
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.length !== other.length) {
        return false;
      }
      for (let e of this) {
        let [k, v] = e;
        let w = other.get(k);
        if (w === undefined || !_dafny.areEqual(v, w)) {
          return false;
        }
      }
      return true;
    }
    get Keys() {
      let s = new _dafny.Set();
      for (let e of this) {
        let [k, v] = e;
        s.push(k);
      }
      return s;
    }
    get Values() {
      let s = new _dafny.Set();
      for (let e of this) {
        let [k, v] = e;
        s.add(v);
      }
      return s;
    }
    get Items() {
      let s = new _dafny.Set();
      for (let e of this) {
        let [k, v] = e;
        s.push(_dafny.Tuple.of(k, v));
      }
      return s;
    }
    Merge(that) {
      let m = that.slice();
      for (let e of this) {
        let [k, v] = e;
        let i = m.findIndex(k);
        if (i == m.length) {
          m[i] = [k, v];
        }
      }
      return m;
    }
    Subtract(keys) {
      if (this.length === 0 || keys.length === 0) {
        return this;
      }
      let m = new Map();
      for (let e of this) {
        let [k, v] = e;
        if (!keys.contains(k)) {
          m[m.length] = e;
        }
      }
      return m;
    }
  }
  $module.newArray = function(initValue, ...dims) {
    return { dims: dims, elmts: buildArray(initValue, ...dims) };
  }
  $module.BigOrdinal = class BigOrdinal {
    static get Default() {
      return _dafny.ZERO;
    }
    static IsLimit(ord) {
      return ord.isZero();
    }
    static IsSucc(ord) {
      return ord.isGreaterThan(0);
    }
    static Offset(ord) {
      return ord;
    }
    static IsNat(ord) {
      return true;  // at run time, every ORDINAL is a natural number
    }
  }
  $module.BigRational = class BigRational {
    static get ZERO() {
      if (this._zero === undefined) {
        this._zero = new BigRational(_dafny.ZERO);
      }
      return this._zero;
    }
    constructor (n, d) {
      // requires d === undefined || 1 <= d
      this.num = n;
      this.den = d === undefined ? _dafny.ONE : d;
      // invariant 1 <= den || (num == 0 && den == 0)
    }
    static get Default() {
      return _dafny.BigRational.ZERO;
    }
    // We need to deal with the special case `num == 0 && den == 0`, because
    // that's what C#'s default struct constructor will produce for BigRational. :(
    // To deal with it, we ignore `den` when `num` is 0.
    toString() {
      if (this.num.isZero() || this.den.isEqualTo(1)) {
        return this.num.toFixed() + ".0";
      }
      let answer = this.dividesAPowerOf10(this.den);
      if (answer !== undefined) {
        let n = this.num.multipliedBy(answer[0]);
        let log10 = answer[1];
        let sign, digits;
        if (this.num.isLessThan(0)) {
          sign = "-"; digits = n.negated().toFixed();
        } else {
          sign = ""; digits = n.toFixed();
        }
        if (log10 < digits.length) {
          let digitCount = digits.length - log10;
          return sign + digits.slice(0, digitCount) + "." + digits.slice(digitCount);
        } else {
          return sign + "0." + "0".repeat(log10 - digits.length) + digits;
        }
      } else {
        return "(" + this.num.toFixed() + ".0 / " + this.den.toFixed() + ".0)";
      }
    }
    isPowerOf10(x) {
      if (x.isZero()) {
        return undefined;
      }
      let log10 = 0;
      while (true) {  // invariant: x != 0 && x * 10^log10 == old(x)
        if (x.isEqualTo(1)) {
          return log10;
        } else if (x.mod(10).isZero()) {
          log10++;
          x = x.dividedToIntegerBy(10);
        } else {
          return undefined;
        }
      }
    }
    dividesAPowerOf10(i) {
      let factor = _dafny.ONE;
      let log10 = 0;
      if (i.isLessThanOrEqualTo(_dafny.ZERO)) {
        return undefined;
      }

      // invariant: 1 <= i && i * 10^log10 == factor * old(i)
      while (i.mod(10).isZero()) {
        i = i.dividedToIntegerBy(10);
       log10++;
      }

      while (i.mod(5).isZero()) {
        i = i.dividedToIntegerBy(5);
        factor = factor.multipliedBy(2);
        log10++;
      }
      while (i.mod(2).isZero()) {
        i = i.dividedToIntegerBy(2);
        factor = factor.multipliedBy(5);
        log10++;
      }

      if (i.isEqualTo(_dafny.ONE)) {
        return [factor, log10];
      } else {
        return undefined;
      }
    }
    toBigNumber() {
      if (this.num.isZero() || this.den.isEqualTo(1)) {
        return this.num;
      } else if (this.num.isGreaterThan(0)) {
        return this.num.dividedToIntegerBy(this.den);
      } else {
        return this.num.minus(this.den).plus(1).dividedToIntegerBy(this.den);
      }
    }
    isInteger() {
      return this.equals(new _dafny.BigRational(this.toBigNumber(), _dafny.ONE));
    }
    // Returns values such that aa/dd == a and bb/dd == b.
    normalize(b) {
      let a = this;
      let aa, bb, dd;
      if (a.num.isZero()) {
        aa = a.num;
        bb = b.num;
        dd = b.den;
      } else if (b.num.isZero()) {
        aa = a.num;
        dd = a.den;
        bb = b.num;
      } else {
        let gcd = BigNumberGcd(a.den, b.den);
        let xx = a.den.dividedToIntegerBy(gcd);
        let yy = b.den.dividedToIntegerBy(gcd);
        // We now have a == a.num / (xx * gcd) and b == b.num / (yy * gcd).
        aa = a.num.multipliedBy(yy);
        bb = b.num.multipliedBy(xx);
        dd = a.den.multipliedBy(yy);
      }
      return [aa, bb, dd];
    }
    compareTo(that) {
      // simple things first
      let asign = this.num.isZero() ? 0 : this.num.isLessThan(0) ? -1 : 1;
      let bsign = that.num.isZero() ? 0 : that.num.isLessThan(0) ? -1 : 1;
      if (asign < 0 && 0 <= bsign) {
        return -1;
      } else if (asign <= 0 && 0 < bsign) {
        return -1;
      } else if (bsign < 0 && 0 <= asign) {
        return 1;
      } else if (bsign <= 0 && 0 < asign) {
        return 1;
      }
      let [aa, bb, dd] = this.normalize(that);
      if (aa.isLessThan(bb)) {
        return -1;
      } else if (aa.isEqualTo(bb)){
        return 0;
      } else {
        return 1;
      }
    }
    equals(that) {
      return this.compareTo(that) === 0;
    }
    isLessThan(that) {
      return this.compareTo(that) < 0;
    }
    isAtMost(that) {
      return this.compareTo(that) <= 0;
    }
    plus(b) {
      let [aa, bb, dd] = this.normalize(b);
      return new BigRational(aa.plus(bb), dd);
    }
    minus(b) {
      let [aa, bb, dd] = this.normalize(b);
      return new BigRational(aa.minus(bb), dd);
    }
    negated() {
      return new BigRational(this.num.negated(), this.den);
    }
    multipliedBy(b) {
      return new BigRational(this.num.multipliedBy(b.num), this.den.multipliedBy(b.den));
    }
    dividedBy(b) {
      let a = this;
      // Compute the reciprocal of b
      let bReciprocal;
      if (b.num.isGreaterThan(0)) {
        bReciprocal = new BigRational(b.den, b.num);
      } else {
        // this is the case b.num < 0
        bReciprocal = new BigRational(b.den.negated(), b.num.negated());
      }
      return a.multipliedBy(bReciprocal);
    }
  }
  $module.EuclideanDivisionNumber = function(a, b) {
    if (0 <= a) {
      if (0 <= b) {
        // +a +b: a/b
        return Math.floor(a / b);
      } else {
        // +a -b: -(a/(-b))
        return -Math.floor(a / -b);
      }
    } else {
      if (0 <= b) {
        // -a +b: -((-a-1)/b) - 1
        return -Math.floor((-a-1) / b) - 1;
      } else {
        // -a -b: ((-a-1)/(-b)) + 1
        return Math.floor((-a-1) / -b) + 1;
      }
    }
  }
  $module.EuclideanDivision = function(a, b) {
    if (a.isGreaterThanOrEqualTo(0)) {
      if (b.isGreaterThanOrEqualTo(0)) {
        // +a +b: a/b
        return a.dividedToIntegerBy(b);
      } else {
        // +a -b: -(a/(-b))
        return a.dividedToIntegerBy(b.negated()).negated();
      }
    } else {
      if (b.isGreaterThanOrEqualTo(0)) {
        // -a +b: -((-a-1)/b) - 1
        return a.negated().minus(1).dividedToIntegerBy(b).negated().minus(1);
      } else {
        // -a -b: ((-a-1)/(-b)) + 1
        return a.negated().minus(1).dividedToIntegerBy(b.negated()).plus(1);
      }
    }
  }
  $module.EuclideanModuloNumber = function(a, b) {
    let bp = Math.abs(b);
    if (0 <= a) {
      // +a: a % bp
      return a % bp;
    } else {
      // c = ((-a) % bp)
      // -a: bp - c if c > 0
      // -a: 0 if c == 0
      let c = (-a) % bp;
      return c === 0 ? c : bp - c;
    }
  }
  $module.ShiftLeft = function(b, n) {
    return b.multipliedBy(new BigNumber(2).exponentiatedBy(n));
  }
  $module.ShiftRight = function(b, n) {
    return b.dividedToIntegerBy(new BigNumber(2).exponentiatedBy(n));
  }
  $module.RotateLeft = function(b, n, w) {  // truncate(b << n) | (b >> (w - n))
    let x = _dafny.ShiftLeft(b, n).mod(new BigNumber(2).exponentiatedBy(w));
    let y = _dafny.ShiftRight(b, w - n);
    return x.plus(y);
  }
  $module.RotateRight = function(b, n, w) {  // (b >> n) | truncate(b << (w - n))
    let x = _dafny.ShiftRight(b, n);
    let y = _dafny.ShiftLeft(b, w - n).mod(new BigNumber(2).exponentiatedBy(w));;
    return x.plus(y);
  }
  $module.BitwiseAnd = function(a, b) {
    let r = _dafny.ZERO;
    const m = _dafny.NUMBER_LIMIT;  // 2^53
    let h = _dafny.ONE;
    while (!a.isZero() && !b.isZero()) {
      let a0 = a.mod(m);
      let b0 = b.mod(m);
      r = r.plus(h.multipliedBy(a0 & b0));
      a = a.dividedToIntegerBy(m);
      b = b.dividedToIntegerBy(m);
      h = h.multipliedBy(m);
    }
    return r;
  }
  $module.BitwiseOr = function(a, b) {
    let r = _dafny.ZERO;
    const m = _dafny.NUMBER_LIMIT;  // 2^53
    let h = _dafny.ONE;
    while (!a.isZero() && !b.isZero()) {
      let a0 = a.mod(m);
      let b0 = b.mod(m);
      r = r.plus(h.multipliedBy(a0 | b0));
      a = a.dividedToIntegerBy(m);
      b = b.dividedToIntegerBy(m);
      h = h.multipliedBy(m);
    }
    r = r.plus(h.multipliedBy(a | b));
    return r;
  }
  $module.BitwiseXor = function(a, b) {
    let r = _dafny.ZERO;
    const m = _dafny.NUMBER_LIMIT;  // 2^53
    let h = _dafny.ONE;
    while (!a.isZero() && !b.isZero()) {
      let a0 = a.mod(m);
      let b0 = b.mod(m);
      r = r.plus(h.multipliedBy(a0 ^ b0));
      a = a.dividedToIntegerBy(m);
      b = b.dividedToIntegerBy(m);
      h = h.multipliedBy(m);
    }
    r = r.plus(h.multipliedBy(a | b));
    return r;
  }
  $module.BitwiseNot = function(a, bits) {
    let r = _dafny.ZERO;
    let h = _dafny.ONE;
    for (let i = 0; i < bits; i++) {
      let bit = a.mod(2);
      if (bit.isZero()) {
        r = r.plus(h);
      }
      a = a.dividedToIntegerBy(2);
      h = h.multipliedBy(2);
    }
    return r;
  }
  $module.Quantifier = function(vals, frall, pred) {
    for (let u of vals) {
      if (pred(u) !== frall) { return !frall; }
    }
    return frall;
  }
  $module.PlusChar = function(a, b) {
    return String.fromCharCode(a.charCodeAt(0) + b.charCodeAt(0));
  }
  $module.UnicodePlusChar = function(a, b) {
    return new _dafny.CodePoint(a.value + b.value);
  }
  $module.MinusChar = function(a, b) {
    return String.fromCharCode(a.charCodeAt(0) - b.charCodeAt(0));
  }
  $module.UnicodeMinusChar = function(a, b) {
    return new _dafny.CodePoint(a.value - b.value);
  }
  $module.AllBooleans = function*() {
    yield false;
    yield true;
  }
  $module.AllChars = function*() {
    for (let i = 0; i < 0x10000; i++) {
      yield String.fromCharCode(i);
    }
  }
  $module.AllUnicodeChars = function*() {
    for (let i = 0; i < 0xD800; i++) {
      yield new _dafny.CodePoint(i);
    }
    for (let i = 0xE0000; i < 0x110000; i++) {
      yield new _dafny.CodePoint(i);
    }
  }
  $module.AllIntegers = function*() {
    yield _dafny.ZERO;
    for (let j = _dafny.ONE;; j = j.plus(1)) {
      yield j;
      yield j.negated();
    }
  }
  $module.IntegerRange = function*(lo, hi) {
    if (lo === null) {
      while (true) {
        hi = hi.minus(1);
        yield hi;
      }
    } else if (hi === null) {
      while (true) {
        yield lo;
        lo = lo.plus(1);
      }
    } else {
      while (lo.isLessThan(hi)) {
        yield lo;
        lo = lo.plus(1);
      }
    }
  }
  $module.SingleValue = function*(v) {
    yield v;
  }
  $module.HaltException = class HaltException extends Error {
    constructor(message) {
      super(message)
    }
  }
  $module.HandleHaltExceptions = function(f) {
    try {
      f()
    } catch (e) {
      if (e instanceof _dafny.HaltException) {
        process.stdout.write("[Program halted] " + e.message + "\n")
        process.exitCode = 1
      } else {
        throw e
      }
    }
  }
  $module.FromMainArguments = function(args) {
    var a = [...args];
    a.splice(0, 2, args[0] + " " + args[1]);
    return a;
  }
  $module.UnicodeFromMainArguments = function(args) {
    return $module.FromMainArguments(args).map(_dafny.Seq.UnicodeFromString);
  }
  return $module;

  // What follows are routines private to the Dafny runtime
  function buildArray(initValue, ...dims) {
    if (dims.length === 0) {
      return initValue;
    } else {
      let a = Array(dims[0].toNumber());
      let b = Array.from(a, (x) => buildArray(initValue, ...dims.slice(1)));
      return b;
    }
  }
  function arrayElementsToString(a) {
    // like `a.join(", ")`, but calling _dafny.toString(x) on every element x instead of x.toString()
    let s = "";
    let sep = "";
    for (let x of a) {
      s += sep + _dafny.toString(x);
      sep = ", ";
    }
    return s;
  }
  function BigNumberGcd(a, b){  // gcd of two non-negative BigNumber's
    while (true) {
      if (a.isZero()) {
        return b;
      } else if (b.isZero()) {
        return a;
      }
      if (a.isLessThan(b)) {
        b = b.modulo(a);
      } else {
        a = a.modulo(b);
      }
    }
  }
})();
// Dafny program systemModulePopulator.dfy compiled into JavaScript
let _System = (function() {
  let $module = {};

  $module.nat = class nat {
    constructor () {
    }
    static get Default() {
      return _dafny.ZERO;
    }
    static _Is(__source) {
      let _0_x = (__source);
      return (_dafny.ZERO).isLessThanOrEqualTo(_0_x);
    }
  };

  return $module;
})(); // end of module _System
let WriterCore = (function() {
  let $module = {};

  $module.__default = class __default {
    constructor () {
      this._tname = "WriterCore._default";
    }
    _parentTraits() {
      return [];
    }
    static StoredCount(parts, k) {
      let _0___accumulator = _dafny.ZERO;
      TAIL_CALL_START: while (true) {
        if ((k).isEqualTo(_dafny.ZERO)) {
          return (_dafny.ZERO).plus(_0___accumulator);
        } else {
          _0___accumulator = (((_dafny.areEqual(((parts)[(k).minus(_dafny.ONE)]).dtor_kind, WriterCore.PartKind.create_Stored())) ? (_dafny.ONE) : (_dafny.ZERO))).plus(_0___accumulator);
          let _in0 = parts;
          let _in1 = (k).minus(_dafny.ONE);
          parts = _in0;
          k = _in1;
          continue TAIL_CALL_START;
        }
      }
    };
    static StrictlyIncreasingLineIndices(parts) {
      return _dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, new BigNumber((parts).length)), true, function (_forall_var_0) {
        let _0_i = _forall_var_0;
        return _dafny.Quantifier(_dafny.IntegerRange((_0_i).plus(_dafny.ONE), new BigNumber((parts).length)), true, function (_forall_var_1) {
          let _1_j = _forall_var_1;
          return !((((_dafny.ZERO).isLessThanOrEqualTo(_0_i)) && ((_0_i).isLessThan(_1_j))) && ((_1_j).isLessThan(new BigNumber((parts).length)))) || ((((parts)[_0_i]).dtor_lineIndex).isLessThan(((parts)[_1_j]).dtor_lineIndex));
        });
      });
    };
    static StrictlyIncreasingNats(xs) {
      return _dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, new BigNumber((xs).length)), true, function (_forall_var_0) {
        let _0_i = _forall_var_0;
        return _dafny.Quantifier(_dafny.IntegerRange((_0_i).plus(_dafny.ONE), new BigNumber((xs).length)), true, function (_forall_var_1) {
          let _1_j = _forall_var_1;
          return !((((_dafny.ZERO).isLessThanOrEqualTo(_0_i)) && ((_0_i).isLessThan(_1_j))) && ((_1_j).isLessThan(new BigNumber((xs).length)))) || (((xs)[_0_i]).isLessThan((xs)[_1_j]));
        });
      });
    };
    static IsFinalStatus(st) {
      return (((st).is_Resolved) || ((st).is_RejectedPublished)) || ((st).is_Unpublished);
    };
    static MakePending(n) {
      return _dafny.Seq.Create(n, function (_0___v0) {
        return WriterCore.PartStatus.create_Pending();
      });
    };
    static SettlementMask(settlement) {
      let _source0 = settlement;
      {
        if (_source0.is_CommitStored) {
          let _0_m = (_source0).receivedMask;
          return _0_m;
        }
      }
      {
        if (_source0.is_CommitRefused) {
          let _1_m = (_source0).receivedMask;
          return _1_m;
        }
      }
      {
        let _2_m = (_source0).receivedMask;
        return _2_m;
      }
    };
    static OwnLineIndices(parts, failing) {
      if ((new BigNumber((failing).length)).isEqualTo(_dafny.ZERO)) {
        return _dafny.Seq.of();
      } else {
        let _0_rest = WriterCore.__default.OwnLineIndices(parts, (failing).slice(0, (new BigNumber((failing).length)).minus(_dafny.ONE)));
        let _1_last = (failing)[(new BigNumber((failing).length)).minus(_dafny.ONE)];
        if (((_1_last).dtor_outcome).is_FailOwn) {
          return _dafny.Seq.Concat(_0_rest, _dafny.Seq.of(((parts)[(_1_last).dtor_pos]).dtor_lineIndex));
        } else {
          return _0_rest;
        }
      }
    };
    static FirstUnsettledPos(statuses, from) {
      TAIL_CALL_START: while (true) {
        if ((from).isEqualTo(new BigNumber((statuses).length))) {
          return _dafny.ZERO;
        } else if (!(WriterCore.__default.IsFinalStatus((statuses)[from]))) {
          return from;
        } else {
          let _in0 = statuses;
          let _in1 = (from).plus(_dafny.ONE);
          statuses = _in0;
          from = _in1;
          continue TAIL_CALL_START;
        }
      }
    };
    static UnpublishAllCmds(n, err, isSessionFailed) {
      return _dafny.Seq.Create(n, ((_0_err, _1_isSessionFailed, _2_n) => function (_3_i) {
        return WriterCore.Command.create_UnpublishPart(_3_i, _0_err, _1_isSessionFailed);
      })(err, isSessionFailed, n));
    };
    static AbandonCmds(statuses) {
      return _dafny.Seq.Create(new BigNumber((statuses).length), ((_0_statuses) => function (_1_i) {
        return ((!(WriterCore.__default.IsFinalStatus((_0_statuses)[_1_i]))) ? (WriterCore.Command.create_UnpublishPart(_1_i, WriterCore.ErrRef.create_UnexpectedErr(), true)) : (WriterCore.Command.create_ClearUnpublishedAndOpen(_1_i)));
      })(statuses));
    };
    static AbandonStatuses(statuses) {
      return _dafny.Seq.Create(new BigNumber((statuses).length), ((_0_statuses) => function (_1_i) {
        return ((!(WriterCore.__default.IsFinalStatus((_0_statuses)[_1_i]))) ? (WriterCore.PartStatus.create_Unpublished(WriterCore.ErrRef.create_UnexpectedErr(), true)) : ((_0_statuses)[_1_i]));
      })(statuses));
    };
    static SettleFailingCmds(failing, sessionCause) {
      return _dafny.Seq.Create(new BigNumber((failing).length), ((_0_failing, _1_sessionCause) => function (_2_k) {
        return function (_pat_let0_0) {
          return function (_3_f) {
            return function () {
              let _source0 = (_3_f).dtor_outcome;
              {
                if (_source0.is_FailOwn) {
                  let _4_e = (_source0).err;
                  if ((_3_f).dtor_published) {
                    return WriterCore.Command.create_RejectPublishedPart((_3_f).dtor_pos, _4_e, false);
                  } else {
                    return WriterCore.Command.create_UnpublishPart((_3_f).dtor_pos, _4_e, false);
                  }
                }
              }
              {
                if ((_3_f).dtor_published) {
                  return WriterCore.Command.create_RejectPublishedPart((_3_f).dtor_pos, _1_sessionCause, true);
                } else {
                  return WriterCore.Command.create_UnpublishPart((_3_f).dtor_pos, _1_sessionCause, true);
                }
              }
            }();
          }(_pat_let0_0);
        }((_0_failing)[_2_k]);
      })(failing, sessionCause));
    };
    static FinalizeStatuses(statuses, sessionCause) {
      return _dafny.Seq.Create(new BigNumber((statuses).length), ((_0_statuses, _1_sessionCause) => function (_2_i) {
        return function () {
          let _source0 = (_0_statuses)[_2_i];
          {
            if (_source0.is_QueuedFailure) {
              let _3_outcome = (_source0).outcome;
              let _4_pub = (_source0).published;
              let _source1 = _3_outcome;
              {
                if (_source1.is_FailOwn) {
                  let _5_e = (_source1).err;
                  if (_4_pub) {
                    return WriterCore.PartStatus.create_RejectedPublished(_5_e, false);
                  } else {
                    return WriterCore.PartStatus.create_Unpublished(_5_e, false);
                  }
                }
              }
              {
                if (_4_pub) {
                  return WriterCore.PartStatus.create_RejectedPublished(_1_sessionCause, true);
                } else {
                  return WriterCore.PartStatus.create_Unpublished(_1_sessionCause, true);
                }
              }
            }
          }
          {
            let _6_other = _source0;
            return _6_other;
          }
        }();
      })(statuses, sessionCause));
    };
    static Valid(s) {
      let _0_n = new BigNumber(((s).dtor_parts).length);
      return (((((((((((((((((((((_dafny.ONE).isLessThanOrEqualTo(_0_n)) && (WriterCore.__default.StrictlyIncreasingLineIndices((s).dtor_parts))) && ((new BigNumber(((s).dtor_statuses).length)).isEqualTo(_0_n))) && (((s).dtor_cursor).isLessThanOrEqualTo(_0_n))) && (WriterCore.__default.StrictlyIncreasingNats((s).dtor_publishedSeq))) && (_dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, new BigNumber(((s).dtor_publishedSeq).length)), true, function (_forall_var_0) {
        let _1_k = _forall_var_0;
        return !(((_dafny.ZERO).isLessThanOrEqualTo(_1_k)) && ((_1_k).isLessThan(new BigNumber(((s).dtor_publishedSeq).length)))) || ((((s).dtor_publishedSeq)[_1_k]).isLessThan((s).dtor_cursor));
      }))) && (!(((s).dtor_stop).is_Some) || (((((s).dtor_stop).dtor_value).dtor_atPos).isLessThan((s).dtor_cursor)))) && (!(((s).dtor_rejectedAtPos).is_Some) || ((((s).dtor_isRejected) && ((((s).dtor_rejectedAtPos).dtor_value).isLessThan((s).dtor_cursor))) && (_dafny.areEqual((((s).dtor_parts)[((s).dtor_rejectedAtPos).dtor_value]).dtor_kind, WriterCore.PartKind.create_Stored()))))) && (!((_dafny.Set.fromElements(WriterCore.Phase.create_Publishing(), WriterCore.Phase.create_AwaitingPublish(), WriterCore.Phase.create_FailingHost())).contains((s).dtor_phase)) || ((new BigNumber(((s).dtor_receivedMask).length)).isEqualTo(WriterCore.__default.StoredCount((s).dtor_parts, _0_n))))) && (_dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, new BigNumber(((s).dtor_failing).length)), true, function (_forall_var_1) {
        let _2_k = _forall_var_1;
        return !(((_dafny.ZERO).isLessThanOrEqualTo(_2_k)) && ((_2_k).isLessThan(new BigNumber(((s).dtor_failing).length)))) || ((((((s).dtor_failing)[_2_k]).dtor_pos).isLessThan((s).dtor_cursor)) && (!(!_dafny.areEqual((s).dtor_phase, WriterCore.Phase.create_Done())) || (_dafny.areEqual(((s).dtor_statuses)[(((s).dtor_failing)[_2_k]).dtor_pos], WriterCore.PartStatus.create_QueuedFailure((((s).dtor_failing)[_2_k]).dtor_outcome, (((s).dtor_failing)[_2_k]).dtor_published)))));
      }))) && (_dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, new BigNumber(((s).dtor_failing).length)), true, function (_forall_var_2) {
        let _3_a = _forall_var_2;
        return _dafny.Quantifier(_dafny.IntegerRange((_3_a).plus(_dafny.ONE), new BigNumber(((s).dtor_failing).length)), true, function (_forall_var_3) {
          let _4_b = _forall_var_3;
          return !((((_dafny.ZERO).isLessThanOrEqualTo(_3_a)) && ((_3_a).isLessThan(_4_b))) && ((_4_b).isLessThan(new BigNumber(((s).dtor_failing).length)))) || (((((s).dtor_failing)[_3_a]).dtor_pos).isLessThan((((s).dtor_failing)[_4_b]).dtor_pos));
        });
      }))) && (!((_dafny.ZERO).isLessThan(new BigNumber(((s).dtor_failing).length))) || ((((s).dtor_rejectedAtPos).is_Some) || (((s).dtor_stop).is_Some)))) && (_dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, _0_n), true, function (_forall_var_4) {
        let _5_i = _forall_var_4;
        return !((((_dafny.ZERO).isLessThanOrEqualTo(_5_i)) && ((_5_i).isLessThan(_0_n))) && ((((s).dtor_statuses)[_5_i]).is_QueuedFailure)) || (_dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, new BigNumber(((s).dtor_failing).length)), false, function (_exists_var_0) {
          let _6_k = _exists_var_0;
          return (((_dafny.ZERO).isLessThanOrEqualTo(_6_k)) && ((_6_k).isLessThan(new BigNumber(((s).dtor_failing).length)))) && (((((s).dtor_failing)[_6_k]).dtor_pos).isEqualTo(_5_i));
        }));
      }))) && (!((_dafny.Set.fromElements(WriterCore.Phase.create_PreCommit(), WriterCore.Phase.create_WaitingCommit())).contains((s).dtor_phase)) || ((((((((s).dtor_cursor).isEqualTo(_dafny.ZERO)) && (_dafny.areEqual((s).dtor_publishedSeq, _dafny.Seq.of()))) && (_dafny.areEqual((s).dtor_failing, _dafny.Seq.of()))) && (((s).dtor_stop).is_None)) && (((s).dtor_rejectedAtPos).is_None)) && (_dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, _0_n), true, function (_forall_var_5) {
        let _7_i = _forall_var_5;
        return !(((_dafny.ZERO).isLessThanOrEqualTo(_7_i)) && ((_7_i).isLessThan(_0_n))) || (_dafny.areEqual(((s).dtor_statuses)[_7_i], WriterCore.PartStatus.create_Pending()));
      }))))) && (!(_dafny.areEqual((s).dtor_phase, WriterCore.Phase.create_Publishing())) || ((_dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, (s).dtor_cursor), true, function (_forall_var_6) {
        let _8_i = _forall_var_6;
        return !(((_dafny.ZERO).isLessThanOrEqualTo(_8_i)) && ((_8_i).isLessThan((s).dtor_cursor))) || (!_dafny.areEqual(((s).dtor_statuses)[_8_i], WriterCore.PartStatus.create_Pending()));
      })) && (_dafny.Quantifier(_dafny.IntegerRange((s).dtor_cursor, _0_n), true, function (_forall_var_7) {
        let _9_i = _forall_var_7;
        return !((((s).dtor_cursor).isLessThanOrEqualTo(_9_i)) && ((_9_i).isLessThan(_0_n))) || (_dafny.areEqual(((s).dtor_statuses)[_9_i], WriterCore.PartStatus.create_Pending()));
      }))))) && (!(_dafny.areEqual((s).dtor_phase, WriterCore.Phase.create_AwaitingPublish())) || ((((((((s).dtor_cursor).isLessThan(_0_n)) && (((s).dtor_stop).is_None)) && (!((_dafny.areEqual((((s).dtor_parts)[(s).dtor_cursor]).dtor_kind, WriterCore.PartKind.create_Held())) && (((s).dtor_rejectedAtPos).is_Some)))) && (!(_dafny.areEqual((((s).dtor_parts)[(s).dtor_cursor]).dtor_kind, WriterCore.PartKind.create_Stored())) || (((WriterCore.__default.StoredCount((s).dtor_parts, (s).dtor_cursor)).isLessThan(new BigNumber(((s).dtor_receivedMask).length))) && (((s).dtor_receivedMask)[WriterCore.__default.StoredCount((s).dtor_parts, (s).dtor_cursor)])))) && (_dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, (s).dtor_cursor), true, function (_forall_var_8) {
        let _10_i = _forall_var_8;
        return !(((_dafny.ZERO).isLessThanOrEqualTo(_10_i)) && ((_10_i).isLessThan((s).dtor_cursor))) || (!_dafny.areEqual(((s).dtor_statuses)[_10_i], WriterCore.PartStatus.create_Pending()));
      }))) && (_dafny.Quantifier(_dafny.IntegerRange((s).dtor_cursor, _0_n), true, function (_forall_var_9) {
        let _11_i = _forall_var_9;
        return !((((s).dtor_cursor).isLessThanOrEqualTo(_11_i)) && ((_11_i).isLessThan(_0_n))) || (_dafny.areEqual(((s).dtor_statuses)[_11_i], WriterCore.PartStatus.create_Pending()));
      }))))) && (!(_dafny.areEqual((s).dtor_phase, WriterCore.Phase.create_FailingHost())) || (((((s).dtor_cursor).isEqualTo(_0_n)) && ((((s).dtor_rejectedAtPos).is_Some) || (((s).dtor_stop).is_Some))) && (_dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, _0_n), true, function (_forall_var_10) {
        let _12_i = _forall_var_10;
        return !(((_dafny.ZERO).isLessThanOrEqualTo(_12_i)) && ((_12_i).isLessThan(_0_n))) || (!_dafny.areEqual(((s).dtor_statuses)[_12_i], WriterCore.PartStatus.create_Pending()));
      }))))) && (!(_dafny.areEqual((s).dtor_phase, WriterCore.Phase.create_Done())) || (_dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, _0_n), true, function (_forall_var_11) {
        let _13_i = _forall_var_11;
        return !(((_dafny.ZERO).isLessThanOrEqualTo(_13_i)) && ((_13_i).isLessThan(_0_n))) || (WriterCore.__default.IsFinalStatus(((s).dtor_statuses)[_13_i]));
      })))) && (_dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, _0_n), true, function (_forall_var_12) {
        let _14_i = _forall_var_12;
        return !((((_dafny.ZERO).isLessThanOrEqualTo(_14_i)) && ((_14_i).isLessThan(_0_n))) && (_dafny.areEqual((((s).dtor_parts)[_14_i]).dtor_kind, WriterCore.PartKind.create_Held()))) || ((((!_dafny.areEqual(((s).dtor_statuses)[_14_i], WriterCore.PartStatus.create_QueuedFailure(WriterCore.FailingOutcome.create_FailOwn(WriterCore.ErrRef.create_StorageRejectErr()), true))) && (!_dafny.areEqual(((s).dtor_statuses)[_14_i], WriterCore.PartStatus.create_QueuedFailure(WriterCore.FailingOutcome.create_FailOwn(WriterCore.ErrRef.create_StorageRejectErr()), false)))) && (!_dafny.areEqual(((s).dtor_statuses)[_14_i], WriterCore.PartStatus.create_RejectedPublished(WriterCore.ErrRef.create_StorageRejectErr(), false)))) && (!_dafny.areEqual(((s).dtor_statuses)[_14_i], WriterCore.PartStatus.create_Unpublished(WriterCore.ErrRef.create_StorageRejectErr(), false))));
      }))) && (!(((s).dtor_rejectedAtPos).is_Some) || (_dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, new BigNumber(((s).dtor_publishedSeq).length)), true, function (_forall_var_13) {
        let _15_k = _forall_var_13;
        return !(((_dafny.ZERO).isLessThanOrEqualTo(_15_k)) && ((_15_k).isLessThan(new BigNumber(((s).dtor_publishedSeq).length)))) || (!((_dafny.areEqual((((s).dtor_parts)[((s).dtor_publishedSeq)[_15_k]]).dtor_kind, WriterCore.PartKind.create_Held())) && ((((s).dtor_rejectedAtPos).dtor_value).isLessThan(((s).dtor_publishedSeq)[_15_k]))));
      })))) && (!(((s).dtor_stop).is_Some) || (_dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, new BigNumber(((s).dtor_publishedSeq).length)), true, function (_forall_var_14) {
        let _16_k = _forall_var_14;
        return !(((_dafny.ZERO).isLessThanOrEqualTo(_16_k)) && ((_16_k).isLessThan(new BigNumber(((s).dtor_publishedSeq).length)))) || ((((s).dtor_publishedSeq)[_16_k]).isLessThanOrEqualTo((((s).dtor_stop).dtor_value).dtor_atPos));
      })));
    };
    static Rank(s) {
      let _0_n = new BigNumber(((s).dtor_parts).length);
      let _source0 = (s).dtor_phase;
      {
        if (_source0.is_PreCommit) {
          return ((new BigNumber(2)).multipliedBy(_0_n)).plus(new BigNumber(4));
        }
      }
      {
        if (_source0.is_WaitingCommit) {
          return ((new BigNumber(2)).multipliedBy(_0_n)).plus(new BigNumber(3));
        }
      }
      {
        if (_source0.is_Publishing) {
          return ((new BigNumber(2)).multipliedBy((_0_n).minus((s).dtor_cursor))).plus(new BigNumber(2));
        }
      }
      {
        if (_source0.is_AwaitingPublish) {
          return ((new BigNumber(2)).multipliedBy((_0_n).minus((s).dtor_cursor))).plus(_dafny.ONE);
        }
      }
      {
        if (_source0.is_FailingHost) {
          return _dafny.ONE;
        }
      }
      {
        return _dafny.ZERO;
      }
    };
    static CommandsHaveValidFailBoundaries(parts, cmds) {
      return _dafny.Quantifier((cmds).UniqueElements, true, function (_forall_var_0) {
        let _0_c = _forall_var_0;
        return !((_dafny.Seq.contains(cmds, _0_c)) && ((_0_c).is_CallHostFail)) || (_dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, new BigNumber((parts).length)), false, function (_exists_var_0) {
          let _1_i = _exists_var_0;
          return (((_dafny.ZERO).isLessThanOrEqualTo(_1_i)) && ((_1_i).isLessThan(new BigNumber((parts).length)))) && ((((parts)[_1_i]).dtor_lineIndex).isEqualTo((_0_c).dtor_atLineIndex));
        }));
      });
    };
    static HostFailPrecedesSettling(cmds) {
      return _dafny.Quantifier(_dafny.IntegerRange(_dafny.ZERO, new BigNumber((cmds).length)), true, function (_forall_var_0) {
        let _0_a = _forall_var_0;
        return _dafny.Quantifier(_dafny.IntegerRange((_0_a).plus(_dafny.ONE), new BigNumber((cmds).length)), true, function (_forall_var_1) {
          let _1_b = _forall_var_1;
          return !(((((_dafny.ZERO).isLessThanOrEqualTo(_0_a)) && ((_0_a).isLessThan(_1_b))) && ((_1_b).isLessThan(new BigNumber((cmds).length)))) && (((cmds)[_1_b]).is_CallHostFail)) || (!((((cmds)[_0_a]).is_RejectPublishedPart) || (((cmds)[_0_a]).is_UnpublishPart)));
        });
      });
    };
    static Init(parts) {
      return WriterCore.State.create_State(parts, WriterCore.Phase.create_PreCommit(), _dafny.ZERO, _dafny.Seq.of(), false, false, _dafny.ZERO, _dafny.ZERO, _dafny.Seq.of(), WriterCore.Option.create_None(), WriterCore.Option.create_None(), _dafny.Seq.of(), WriterCore.__default.MakePending(new BigNumber((parts).length)));
    };
    static StepStartFlush(s, extFailed) {
      let _0_n = new BigNumber(((s).dtor_parts).length);
      if (extFailed) {
        let _1_s_k = function (_pat_let1_0) {
          return function (_2_dt__update__tmp_h0) {
            return function (_pat_let2_0) {
              return function (_4_dt__update_hstatuses_h0) {
                return function (_pat_let3_0) {
                  return function (_5_dt__update_hphase_h0) {
                    return WriterCore.State.create_State((_2_dt__update__tmp_h0).dtor_parts, _5_dt__update_hphase_h0, (_2_dt__update__tmp_h0).dtor_cursor, (_2_dt__update__tmp_h0).dtor_receivedMask, (_2_dt__update__tmp_h0).dtor_isRejected, (_2_dt__update__tmp_h0).dtor_isRefused, (_2_dt__update__tmp_h0).dtor_refusedStored, (_2_dt__update__tmp_h0).dtor_publishedAttempts, (_2_dt__update__tmp_h0).dtor_publishedSeq, (_2_dt__update__tmp_h0).dtor_stop, (_2_dt__update__tmp_h0).dtor_rejectedAtPos, (_2_dt__update__tmp_h0).dtor_failing, _4_dt__update_hstatuses_h0);
                  }(_pat_let3_0);
                }(WriterCore.Phase.create_Done());
              }(_pat_let2_0);
            }(_dafny.Seq.Create(_0_n, function (_3___v3) {
              return WriterCore.PartStatus.create_Unpublished(WriterCore.ErrRef.create_ExternalErr(), true);
            }));
          }(_pat_let1_0);
        }(s);
        return _dafny.Tuple.of(_1_s_k, WriterCore.__default.UnpublishAllCmds(_0_n, WriterCore.ErrRef.create_ExternalErr(), true));
      } else if ((WriterCore.__default.StoredCount((s).dtor_parts, _0_n)).isEqualTo(_dafny.ZERO)) {
        let _6_s_k = function (_pat_let4_0) {
          return function (_7_dt__update__tmp_h1) {
            return function (_pat_let5_0) {
              return function (_8_dt__update_hreceivedMask_h0) {
                return function (_pat_let6_0) {
                  return function (_9_dt__update_hphase_h1) {
                    return WriterCore.State.create_State((_7_dt__update__tmp_h1).dtor_parts, _9_dt__update_hphase_h1, (_7_dt__update__tmp_h1).dtor_cursor, _8_dt__update_hreceivedMask_h0, (_7_dt__update__tmp_h1).dtor_isRejected, (_7_dt__update__tmp_h1).dtor_isRefused, (_7_dt__update__tmp_h1).dtor_refusedStored, (_7_dt__update__tmp_h1).dtor_publishedAttempts, (_7_dt__update__tmp_h1).dtor_publishedSeq, (_7_dt__update__tmp_h1).dtor_stop, (_7_dt__update__tmp_h1).dtor_rejectedAtPos, (_7_dt__update__tmp_h1).dtor_failing, (_7_dt__update__tmp_h1).dtor_statuses);
                  }(_pat_let6_0);
                }(WriterCore.Phase.create_Publishing());
              }(_pat_let5_0);
            }(_dafny.Seq.of());
          }(_pat_let4_0);
        }(s);
        return _dafny.Tuple.of(_6_s_k, _dafny.Seq.of());
      } else {
        let _10_s_k = function (_pat_let7_0) {
          return function (_11_dt__update__tmp_h2) {
            return function (_pat_let8_0) {
              return function (_12_dt__update_hphase_h2) {
                return WriterCore.State.create_State((_11_dt__update__tmp_h2).dtor_parts, _12_dt__update_hphase_h2, (_11_dt__update__tmp_h2).dtor_cursor, (_11_dt__update__tmp_h2).dtor_receivedMask, (_11_dt__update__tmp_h2).dtor_isRejected, (_11_dt__update__tmp_h2).dtor_isRefused, (_11_dt__update__tmp_h2).dtor_refusedStored, (_11_dt__update__tmp_h2).dtor_publishedAttempts, (_11_dt__update__tmp_h2).dtor_publishedSeq, (_11_dt__update__tmp_h2).dtor_stop, (_11_dt__update__tmp_h2).dtor_rejectedAtPos, (_11_dt__update__tmp_h2).dtor_failing, (_11_dt__update__tmp_h2).dtor_statuses);
              }(_pat_let8_0);
            }(WriterCore.Phase.create_WaitingCommit());
          }(_pat_let7_0);
        }(s);
        return _dafny.Tuple.of(_10_s_k, _dafny.Seq.of(WriterCore.Command.create_RunStorageCommit()));
      }
    };
    static StepCommitDone(s, settlement, extFailedAfter) {
      let _0_n = new BigNumber(((s).dtor_parts).length);
      if (extFailedAfter) {
        let _1_s_k = function (_pat_let9_0) {
          return function (_2_dt__update__tmp_h0) {
            return function (_pat_let10_0) {
              return function (_4_dt__update_hstatuses_h0) {
                return function (_pat_let11_0) {
                  return function (_5_dt__update_hphase_h0) {
                    return WriterCore.State.create_State((_2_dt__update__tmp_h0).dtor_parts, _5_dt__update_hphase_h0, (_2_dt__update__tmp_h0).dtor_cursor, (_2_dt__update__tmp_h0).dtor_receivedMask, (_2_dt__update__tmp_h0).dtor_isRejected, (_2_dt__update__tmp_h0).dtor_isRefused, (_2_dt__update__tmp_h0).dtor_refusedStored, (_2_dt__update__tmp_h0).dtor_publishedAttempts, (_2_dt__update__tmp_h0).dtor_publishedSeq, (_2_dt__update__tmp_h0).dtor_stop, (_2_dt__update__tmp_h0).dtor_rejectedAtPos, (_2_dt__update__tmp_h0).dtor_failing, _4_dt__update_hstatuses_h0);
                  }(_pat_let11_0);
                }(WriterCore.Phase.create_Done());
              }(_pat_let10_0);
            }(_dafny.Seq.Create(_0_n, function (_3___v4) {
              return WriterCore.PartStatus.create_Unpublished(WriterCore.ErrRef.create_ExternalErr(), true);
            }));
          }(_pat_let9_0);
        }(s);
        return _dafny.Tuple.of(_1_s_k, WriterCore.__default.UnpublishAllCmds(_0_n, WriterCore.ErrRef.create_ExternalErr(), true));
      } else {
        let _source0 = settlement;
        {
          if (_source0.is_CommitStored) {
            let _6_mask = (_source0).receivedMask;
            return _dafny.Tuple.of(function (_pat_let12_0) {
  return function (_7_dt__update__tmp_h1) {
    return function (_pat_let13_0) {
      return function (_8_dt__update_hrefusedStored_h0) {
        return function (_pat_let14_0) {
          return function (_9_dt__update_hisRefused_h0) {
            return function (_pat_let15_0) {
              return function (_10_dt__update_hisRejected_h0) {
                return function (_pat_let16_0) {
                  return function (_11_dt__update_hreceivedMask_h0) {
                    return function (_pat_let17_0) {
                      return function (_12_dt__update_hphase_h1) {
                        return WriterCore.State.create_State((_7_dt__update__tmp_h1).dtor_parts, _12_dt__update_hphase_h1, (_7_dt__update__tmp_h1).dtor_cursor, _11_dt__update_hreceivedMask_h0, _10_dt__update_hisRejected_h0, _9_dt__update_hisRefused_h0, _8_dt__update_hrefusedStored_h0, (_7_dt__update__tmp_h1).dtor_publishedAttempts, (_7_dt__update__tmp_h1).dtor_publishedSeq, (_7_dt__update__tmp_h1).dtor_stop, (_7_dt__update__tmp_h1).dtor_rejectedAtPos, (_7_dt__update__tmp_h1).dtor_failing, (_7_dt__update__tmp_h1).dtor_statuses);
                      }(_pat_let17_0);
                    }(WriterCore.Phase.create_Publishing());
                  }(_pat_let16_0);
                }(_6_mask);
              }(_pat_let15_0);
            }(false);
          }(_pat_let14_0);
        }(false);
      }(_pat_let13_0);
    }(_dafny.ZERO);
  }(_pat_let12_0);
}(s), _dafny.Seq.of());
          }
        }
        {
          if (_source0.is_CommitRefused) {
            let _13_mask = (_source0).receivedMask;
            let _14_k = (_source0).refusedStored;
            return _dafny.Tuple.of(function (_pat_let18_0) {
  return function (_15_dt__update__tmp_h2) {
    return function (_pat_let19_0) {
      return function (_16_dt__update_hrefusedStored_h1) {
        return function (_pat_let20_0) {
          return function (_17_dt__update_hisRefused_h1) {
            return function (_pat_let21_0) {
              return function (_18_dt__update_hisRejected_h1) {
                return function (_pat_let22_0) {
                  return function (_19_dt__update_hreceivedMask_h1) {
                    return function (_pat_let23_0) {
                      return function (_20_dt__update_hphase_h2) {
                        return WriterCore.State.create_State((_15_dt__update__tmp_h2).dtor_parts, _20_dt__update_hphase_h2, (_15_dt__update__tmp_h2).dtor_cursor, _19_dt__update_hreceivedMask_h1, _18_dt__update_hisRejected_h1, _17_dt__update_hisRefused_h1, _16_dt__update_hrefusedStored_h1, (_15_dt__update__tmp_h2).dtor_publishedAttempts, (_15_dt__update__tmp_h2).dtor_publishedSeq, (_15_dt__update__tmp_h2).dtor_stop, (_15_dt__update__tmp_h2).dtor_rejectedAtPos, (_15_dt__update__tmp_h2).dtor_failing, (_15_dt__update__tmp_h2).dtor_statuses);
                      }(_pat_let23_0);
                    }(WriterCore.Phase.create_Publishing());
                  }(_pat_let22_0);
                }(_13_mask);
              }(_pat_let21_0);
            }(false);
          }(_pat_let20_0);
        }(true);
      }(_pat_let19_0);
    }(_14_k);
  }(_pat_let18_0);
}(s), _dafny.Seq.of());
          }
        }
        {
          let _21_mask = (_source0).receivedMask;
          return _dafny.Tuple.of(function (_pat_let24_0) {
  return function (_22_dt__update__tmp_h3) {
    return function (_pat_let25_0) {
      return function (_23_dt__update_hrefusedStored_h2) {
        return function (_pat_let26_0) {
          return function (_24_dt__update_hisRefused_h2) {
            return function (_pat_let27_0) {
              return function (_25_dt__update_hisRejected_h2) {
                return function (_pat_let28_0) {
                  return function (_26_dt__update_hreceivedMask_h2) {
                    return function (_pat_let29_0) {
                      return function (_27_dt__update_hphase_h3) {
                        return WriterCore.State.create_State((_22_dt__update__tmp_h3).dtor_parts, _27_dt__update_hphase_h3, (_22_dt__update__tmp_h3).dtor_cursor, _26_dt__update_hreceivedMask_h2, _25_dt__update_hisRejected_h2, _24_dt__update_hisRefused_h2, _23_dt__update_hrefusedStored_h2, (_22_dt__update__tmp_h3).dtor_publishedAttempts, (_22_dt__update__tmp_h3).dtor_publishedSeq, (_22_dt__update__tmp_h3).dtor_stop, (_22_dt__update__tmp_h3).dtor_rejectedAtPos, (_22_dt__update__tmp_h3).dtor_failing, (_22_dt__update__tmp_h3).dtor_statuses);
                      }(_pat_let29_0);
                    }(WriterCore.Phase.create_Publishing());
                  }(_pat_let28_0);
                }(_21_mask);
              }(_pat_let27_0);
            }(true);
          }(_pat_let26_0);
        }(false);
      }(_pat_let25_0);
    }(_dafny.ZERO);
  }(_pat_let24_0);
}(s), _dafny.Seq.of());
        }
      }
    };
    static StepNextPart(s) {
      let _pat_let_tv0 = s;
      let _pat_let_tv1 = s;
      let _pat_let_tv2 = s;
      let _pat_let_tv3 = s;
      let _pat_let_tv4 = s;
      let _0_n = new BigNumber(((s).dtor_parts).length);
      if (((s).dtor_cursor).isEqualTo(_0_n)) {
        if ((((s).dtor_rejectedAtPos).is_Some) || (((s).dtor_stop).is_Some)) {
          return _dafny.Tuple.of(function (_pat_let30_0) {
  return function (_1_dt__update__tmp_h0) {
    return function (_pat_let31_0) {
      return function (_2_dt__update_hphase_h0) {
        return WriterCore.State.create_State((_1_dt__update__tmp_h0).dtor_parts, _2_dt__update_hphase_h0, (_1_dt__update__tmp_h0).dtor_cursor, (_1_dt__update__tmp_h0).dtor_receivedMask, (_1_dt__update__tmp_h0).dtor_isRejected, (_1_dt__update__tmp_h0).dtor_isRefused, (_1_dt__update__tmp_h0).dtor_refusedStored, (_1_dt__update__tmp_h0).dtor_publishedAttempts, (_1_dt__update__tmp_h0).dtor_publishedSeq, (_1_dt__update__tmp_h0).dtor_stop, (_1_dt__update__tmp_h0).dtor_rejectedAtPos, (_1_dt__update__tmp_h0).dtor_failing, (_1_dt__update__tmp_h0).dtor_statuses);
      }(_pat_let31_0);
    }(WriterCore.Phase.create_FailingHost());
  }(_pat_let30_0);
}(s), _dafny.Seq.of(WriterCore.Command.create_YieldMicrotask()));
        } else {
          return _dafny.Tuple.of(function (_pat_let32_0) {
  return function (_3_dt__update__tmp_h1) {
    return function (_pat_let33_0) {
      return function (_4_dt__update_hphase_h1) {
        return WriterCore.State.create_State((_3_dt__update__tmp_h1).dtor_parts, _4_dt__update_hphase_h1, (_3_dt__update__tmp_h1).dtor_cursor, (_3_dt__update__tmp_h1).dtor_receivedMask, (_3_dt__update__tmp_h1).dtor_isRejected, (_3_dt__update__tmp_h1).dtor_isRefused, (_3_dt__update__tmp_h1).dtor_refusedStored, (_3_dt__update__tmp_h1).dtor_publishedAttempts, (_3_dt__update__tmp_h1).dtor_publishedSeq, (_3_dt__update__tmp_h1).dtor_stop, (_3_dt__update__tmp_h1).dtor_rejectedAtPos, (_3_dt__update__tmp_h1).dtor_failing, (_3_dt__update__tmp_h1).dtor_statuses);
      }(_pat_let33_0);
    }(WriterCore.Phase.create_Done());
  }(_pat_let32_0);
}(s), _dafny.Seq.of());
        }
      } else {
        let _5_i = (s).dtor_cursor;
        let _6_isStored = _dafny.areEqual((((s).dtor_parts)[_5_i]).dtor_kind, WriterCore.PartKind.create_Stored());
        if (((s).dtor_stop).is_Some) {
          let _7_outcome = (((((s).dtor_isRejected) && (_6_isStored)) && (!((((s).dtor_stop).dtor_value).dtor_external))) ? (WriterCore.FailingOutcome.create_FailOwn(WriterCore.ErrRef.create_StorageRejectErr())) : (WriterCore.FailingOutcome.create_FailSession()));
          let _8_entry = WriterCore.FailingEntry.create_FailingEntry(_5_i, _7_outcome, false);
          let _9_newStatuses = _dafny.Seq.update((s).dtor_statuses, _5_i, WriterCore.PartStatus.create_QueuedFailure(_7_outcome, false));
          let _10_s_k = function (_pat_let34_0) {
            return function (_11_dt__update__tmp_h2) {
              return function (_pat_let35_0) {
                return function (_12_dt__update_hstatuses_h0) {
                  return function (_pat_let36_0) {
                    return function (_13_dt__update_hfailing_h0) {
                      return function (_pat_let37_0) {
                        return function (_14_dt__update_hcursor_h0) {
                          return WriterCore.State.create_State((_11_dt__update__tmp_h2).dtor_parts, (_11_dt__update__tmp_h2).dtor_phase, _14_dt__update_hcursor_h0, (_11_dt__update__tmp_h2).dtor_receivedMask, (_11_dt__update__tmp_h2).dtor_isRejected, (_11_dt__update__tmp_h2).dtor_isRefused, (_11_dt__update__tmp_h2).dtor_refusedStored, (_11_dt__update__tmp_h2).dtor_publishedAttempts, (_11_dt__update__tmp_h2).dtor_publishedSeq, (_11_dt__update__tmp_h2).dtor_stop, (_11_dt__update__tmp_h2).dtor_rejectedAtPos, _13_dt__update_hfailing_h0, _12_dt__update_hstatuses_h0);
                        }(_pat_let37_0);
                      }((_5_i).plus(_dafny.ONE));
                    }(_pat_let36_0);
                  }(_dafny.Seq.Concat((_pat_let_tv0).dtor_failing, _dafny.Seq.of(_8_entry)));
                }(_pat_let35_0);
              }(_9_newStatuses);
            }(_pat_let34_0);
          }(s);
          return _dafny.Tuple.of(_10_s_k, _dafny.Seq.of());
        } else if ((!(_6_isStored)) && (((s).dtor_rejectedAtPos).is_Some)) {
          let _15_entry = WriterCore.FailingEntry.create_FailingEntry(_5_i, WriterCore.FailingOutcome.create_FailSession(), false);
          let _16_newStatuses = _dafny.Seq.update((s).dtor_statuses, _5_i, WriterCore.PartStatus.create_QueuedFailure(WriterCore.FailingOutcome.create_FailSession(), false));
          let _17_s_k = function (_pat_let38_0) {
            return function (_18_dt__update__tmp_h3) {
              return function (_pat_let39_0) {
                return function (_19_dt__update_hstatuses_h1) {
                  return function (_pat_let40_0) {
                    return function (_20_dt__update_hfailing_h1) {
                      return function (_pat_let41_0) {
                        return function (_21_dt__update_hstop_h0) {
                          return function (_pat_let42_0) {
                            return function (_22_dt__update_hcursor_h1) {
                              return WriterCore.State.create_State((_18_dt__update__tmp_h3).dtor_parts, (_18_dt__update__tmp_h3).dtor_phase, _22_dt__update_hcursor_h1, (_18_dt__update__tmp_h3).dtor_receivedMask, (_18_dt__update__tmp_h3).dtor_isRejected, (_18_dt__update__tmp_h3).dtor_isRefused, (_18_dt__update__tmp_h3).dtor_refusedStored, (_18_dt__update__tmp_h3).dtor_publishedAttempts, (_18_dt__update__tmp_h3).dtor_publishedSeq, _21_dt__update_hstop_h0, (_18_dt__update__tmp_h3).dtor_rejectedAtPos, _20_dt__update_hfailing_h1, _19_dt__update_hstatuses_h1);
                            }(_pat_let42_0);
                          }((_5_i).plus(_dafny.ONE));
                        }(_pat_let41_0);
                      }(WriterCore.Option.create_Some(WriterCore.StopInfo.create_StopInfo(WriterCore.ErrRef.create_StorageRejectErr(), _5_i, false)));
                    }(_pat_let40_0);
                  }(_dafny.Seq.Concat((_pat_let_tv1).dtor_failing, _dafny.Seq.of(_15_entry)));
                }(_pat_let39_0);
              }(_16_newStatuses);
            }(_pat_let38_0);
          }(s);
          return _dafny.Tuple.of(_17_s_k, _dafny.Seq.of());
        } else if (_6_isStored) {
          let _23_sIdx = WriterCore.__default.StoredCount((s).dtor_parts, _5_i);
          if (!(((s).dtor_receivedMask)[_23_sIdx])) {
            let _24_err = (((s).dtor_isRejected) ? (WriterCore.ErrRef.create_StorageRejectErr()) : (((((s).dtor_isRefused) && ((_23_sIdx).isEqualTo((s).dtor_refusedStored))) ? (WriterCore.ErrRef.create_RefusalErr()) : (WriterCore.ErrRef.create_MissingReceiptErr()))));
            let _25_newRejAt = ((((s).dtor_isRejected) && (((s).dtor_rejectedAtPos).is_None)) ? (WriterCore.Option.create_Some(_5_i)) : ((s).dtor_rejectedAtPos));
            let _26_entry = WriterCore.FailingEntry.create_FailingEntry(_5_i, WriterCore.FailingOutcome.create_FailOwn(_24_err), false);
            let _27_newStatuses = _dafny.Seq.update((s).dtor_statuses, _5_i, WriterCore.PartStatus.create_QueuedFailure(WriterCore.FailingOutcome.create_FailOwn(_24_err), false));
            let _28_s_k = function (_pat_let43_0) {
              return function (_29_dt__update__tmp_h4) {
                return function (_pat_let44_0) {
                  return function (_30_dt__update_hstatuses_h2) {
                    return function (_pat_let45_0) {
                      return function (_31_dt__update_hfailing_h2) {
                        return function (_pat_let46_0) {
                          return function (_32_dt__update_hrejectedAtPos_h0) {
                            return function (_pat_let47_0) {
                              return function (_33_dt__update_hstop_h1) {
                                return function (_pat_let48_0) {
                                  return function (_34_dt__update_hcursor_h2) {
                                    return WriterCore.State.create_State((_29_dt__update__tmp_h4).dtor_parts, (_29_dt__update__tmp_h4).dtor_phase, _34_dt__update_hcursor_h2, (_29_dt__update__tmp_h4).dtor_receivedMask, (_29_dt__update__tmp_h4).dtor_isRejected, (_29_dt__update__tmp_h4).dtor_isRefused, (_29_dt__update__tmp_h4).dtor_refusedStored, (_29_dt__update__tmp_h4).dtor_publishedAttempts, (_29_dt__update__tmp_h4).dtor_publishedSeq, _33_dt__update_hstop_h1, _32_dt__update_hrejectedAtPos_h0, _31_dt__update_hfailing_h2, _30_dt__update_hstatuses_h2);
                                  }(_pat_let48_0);
                                }((_5_i).plus(_dafny.ONE));
                              }(_pat_let47_0);
                            }(WriterCore.Option.create_Some(WriterCore.StopInfo.create_StopInfo(_24_err, _5_i, false)));
                          }(_pat_let46_0);
                        }(_25_newRejAt);
                      }(_pat_let45_0);
                    }(_dafny.Seq.Concat((_pat_let_tv2).dtor_failing, _dafny.Seq.of(_26_entry)));
                  }(_pat_let44_0);
                }(_27_newStatuses);
              }(_pat_let43_0);
            }(s);
            return _dafny.Tuple.of(_28_s_k, _dafny.Seq.of());
          } else {
            let _35_hopCmd = (((_dafny.ZERO).isLessThan((s).dtor_publishedAttempts)) ? (_dafny.Seq.of(WriterCore.Command.create_Hop())) : (_dafny.Seq.of()));
            let _36_s_k = function (_pat_let49_0) {
              return function (_37_dt__update__tmp_h5) {
                return function (_pat_let50_0) {
                  return function (_38_dt__update_hpublishedAttempts_h0) {
                    return function (_pat_let51_0) {
                      return function (_39_dt__update_hphase_h2) {
                        return WriterCore.State.create_State((_37_dt__update__tmp_h5).dtor_parts, _39_dt__update_hphase_h2, (_37_dt__update__tmp_h5).dtor_cursor, (_37_dt__update__tmp_h5).dtor_receivedMask, (_37_dt__update__tmp_h5).dtor_isRejected, (_37_dt__update__tmp_h5).dtor_isRefused, (_37_dt__update__tmp_h5).dtor_refusedStored, _38_dt__update_hpublishedAttempts_h0, (_37_dt__update__tmp_h5).dtor_publishedSeq, (_37_dt__update__tmp_h5).dtor_stop, (_37_dt__update__tmp_h5).dtor_rejectedAtPos, (_37_dt__update__tmp_h5).dtor_failing, (_37_dt__update__tmp_h5).dtor_statuses);
                      }(_pat_let51_0);
                    }(WriterCore.Phase.create_AwaitingPublish());
                  }(_pat_let50_0);
                }(((_pat_let_tv3).dtor_publishedAttempts).plus(_dafny.ONE));
              }(_pat_let49_0);
            }(s);
            return _dafny.Tuple.of(_36_s_k, _dafny.Seq.Concat(_35_hopCmd, _dafny.Seq.of(WriterCore.Command.create_ExecPublish(_5_i, true, _23_sIdx))));
          }
        } else {
          let _40_hopCmd = (((_dafny.ZERO).isLessThan((s).dtor_publishedAttempts)) ? (_dafny.Seq.of(WriterCore.Command.create_Hop())) : (_dafny.Seq.of()));
          let _41_s_k = function (_pat_let52_0) {
            return function (_42_dt__update__tmp_h6) {
              return function (_pat_let53_0) {
                return function (_43_dt__update_hpublishedAttempts_h1) {
                  return function (_pat_let54_0) {
                    return function (_44_dt__update_hphase_h3) {
                      return WriterCore.State.create_State((_42_dt__update__tmp_h6).dtor_parts, _44_dt__update_hphase_h3, (_42_dt__update__tmp_h6).dtor_cursor, (_42_dt__update__tmp_h6).dtor_receivedMask, (_42_dt__update__tmp_h6).dtor_isRejected, (_42_dt__update__tmp_h6).dtor_isRefused, (_42_dt__update__tmp_h6).dtor_refusedStored, _43_dt__update_hpublishedAttempts_h1, (_42_dt__update__tmp_h6).dtor_publishedSeq, (_42_dt__update__tmp_h6).dtor_stop, (_42_dt__update__tmp_h6).dtor_rejectedAtPos, (_42_dt__update__tmp_h6).dtor_failing, (_42_dt__update__tmp_h6).dtor_statuses);
                    }(_pat_let54_0);
                  }(WriterCore.Phase.create_AwaitingPublish());
                }(_pat_let53_0);
              }(((_pat_let_tv4).dtor_publishedAttempts).plus(_dafny.ONE));
            }(_pat_let52_0);
          }(s);
          return _dafny.Tuple.of(_41_s_k, _dafny.Seq.Concat(_40_hopCmd, _dafny.Seq.of(WriterCore.Command.create_ExecPublish(_5_i, false, _dafny.ZERO))));
        }
      }
    };
    static StepPublishCompleted(s, result, extFailedMeanwhile) {
      let _pat_let_tv0 = s;
      let _pat_let_tv1 = s;
      let _pat_let_tv2 = s;
      let _pat_let_tv3 = s;
      let _pat_let_tv4 = s;
      let _pat_let_tv5 = s;
      let _pat_let_tv6 = s;
      let _pat_let_tv7 = s;
      let _pat_let_tv8 = s;
      let _0_i = (s).dtor_cursor;
      let _1_isStored = _dafny.areEqual((((s).dtor_parts)[_0_i]).dtor_kind, WriterCore.PartKind.create_Stored());
      if (_dafny.areEqual(result, WriterCore.PublishOutcome.create_PubExternalFailed())) {
        let _2_entry = WriterCore.FailingEntry.create_FailingEntry(_0_i, WriterCore.FailingOutcome.create_FailSession(), false);
        let _3_newStatuses = _dafny.Seq.update((s).dtor_statuses, _0_i, WriterCore.PartStatus.create_QueuedFailure(WriterCore.FailingOutcome.create_FailSession(), false));
        let _4_s_k = function (_pat_let55_0) {
          return function (_5_dt__update__tmp_h0) {
            return function (_pat_let56_0) {
              return function (_6_dt__update_hstatuses_h0) {
                return function (_pat_let57_0) {
                  return function (_7_dt__update_hfailing_h0) {
                    return function (_pat_let58_0) {
                      return function (_8_dt__update_hstop_h0) {
                        return function (_pat_let59_0) {
                          return function (_9_dt__update_hcursor_h0) {
                            return function (_pat_let60_0) {
                              return function (_10_dt__update_hphase_h0) {
                                return WriterCore.State.create_State((_5_dt__update__tmp_h0).dtor_parts, _10_dt__update_hphase_h0, _9_dt__update_hcursor_h0, (_5_dt__update__tmp_h0).dtor_receivedMask, (_5_dt__update__tmp_h0).dtor_isRejected, (_5_dt__update__tmp_h0).dtor_isRefused, (_5_dt__update__tmp_h0).dtor_refusedStored, (_5_dt__update__tmp_h0).dtor_publishedAttempts, (_5_dt__update__tmp_h0).dtor_publishedSeq, _8_dt__update_hstop_h0, (_5_dt__update__tmp_h0).dtor_rejectedAtPos, _7_dt__update_hfailing_h0, _6_dt__update_hstatuses_h0);
                              }(_pat_let60_0);
                            }(WriterCore.Phase.create_Publishing());
                          }(_pat_let59_0);
                        }((_0_i).plus(_dafny.ONE));
                      }(_pat_let58_0);
                    }(WriterCore.Option.create_Some(WriterCore.StopInfo.create_StopInfo(WriterCore.ErrRef.create_ExternalErr(), _0_i, true)));
                  }(_pat_let57_0);
                }(_dafny.Seq.Concat((_pat_let_tv0).dtor_failing, _dafny.Seq.of(_2_entry)));
              }(_pat_let56_0);
            }(_3_newStatuses);
          }(_pat_let55_0);
        }(s);
        return _dafny.Tuple.of(_4_s_k, _dafny.Seq.of());
      } else if (_dafny.areEqual(result, WriterCore.PublishOutcome.create_PubAdoptionThrow())) {
        let _11_entry = WriterCore.FailingEntry.create_FailingEntry(_0_i, WriterCore.FailingOutcome.create_FailOwn(WriterCore.ErrRef.create_AdoptErr(_0_i)), true);
        let _12_newStatuses = _dafny.Seq.update((s).dtor_statuses, _0_i, WriterCore.PartStatus.create_QueuedFailure(WriterCore.FailingOutcome.create_FailOwn(WriterCore.ErrRef.create_AdoptErr(_0_i)), true));
        let _13_s_k = function (_pat_let61_0) {
          return function (_14_dt__update__tmp_h1) {
            return function (_pat_let62_0) {
              return function (_15_dt__update_hstatuses_h1) {
                return function (_pat_let63_0) {
                  return function (_16_dt__update_hfailing_h1) {
                    return function (_pat_let64_0) {
                      return function (_17_dt__update_hstop_h1) {
                        return function (_pat_let65_0) {
                          return function (_18_dt__update_hpublishedSeq_h0) {
                            return function (_pat_let66_0) {
                              return function (_19_dt__update_hcursor_h1) {
                                return function (_pat_let67_0) {
                                  return function (_20_dt__update_hphase_h1) {
                                    return WriterCore.State.create_State((_14_dt__update__tmp_h1).dtor_parts, _20_dt__update_hphase_h1, _19_dt__update_hcursor_h1, (_14_dt__update__tmp_h1).dtor_receivedMask, (_14_dt__update__tmp_h1).dtor_isRejected, (_14_dt__update__tmp_h1).dtor_isRefused, (_14_dt__update__tmp_h1).dtor_refusedStored, (_14_dt__update__tmp_h1).dtor_publishedAttempts, _18_dt__update_hpublishedSeq_h0, _17_dt__update_hstop_h1, (_14_dt__update__tmp_h1).dtor_rejectedAtPos, _16_dt__update_hfailing_h1, _15_dt__update_hstatuses_h1);
                                  }(_pat_let67_0);
                                }(WriterCore.Phase.create_Publishing());
                              }(_pat_let66_0);
                            }((_0_i).plus(_dafny.ONE));
                          }(_pat_let65_0);
                        }(_dafny.Seq.Concat((_pat_let_tv2).dtor_publishedSeq, _dafny.Seq.of(_0_i)));
                      }(_pat_let64_0);
                    }(WriterCore.Option.create_Some(WriterCore.StopInfo.create_StopInfo(WriterCore.ErrRef.create_AdoptErr(_0_i), _0_i, false)));
                  }(_pat_let63_0);
                }(_dafny.Seq.Concat((_pat_let_tv1).dtor_failing, _dafny.Seq.of(_11_entry)));
              }(_pat_let62_0);
            }(_12_newStatuses);
          }(_pat_let61_0);
        }(s);
        return _dafny.Tuple.of(_13_s_k, _dafny.Seq.of());
      } else if (((s).dtor_isRejected) && (_1_isStored)) {
        let _21_newRejAt = ((((s).dtor_rejectedAtPos).is_None) ? (WriterCore.Option.create_Some(_0_i)) : ((s).dtor_rejectedAtPos));
        let _22_repCmd = ((_dafny.areEqual(result, WriterCore.PublishOutcome.create_PubListenerThrow())) ? (_dafny.Seq.of(WriterCore.Command.create_ReportListenerErr(_0_i))) : (_dafny.Seq.of()));
        let _23_entry = WriterCore.FailingEntry.create_FailingEntry(_0_i, WriterCore.FailingOutcome.create_FailOwn(WriterCore.ErrRef.create_StorageRejectErr()), true);
        let _24_newStatuses = _dafny.Seq.update((s).dtor_statuses, _0_i, WriterCore.PartStatus.create_QueuedFailure(WriterCore.FailingOutcome.create_FailOwn(WriterCore.ErrRef.create_StorageRejectErr()), true));
        let _25_s_k = function (_pat_let68_0) {
          return function (_26_dt__update__tmp_h2) {
            return function (_pat_let69_0) {
              return function (_27_dt__update_hstatuses_h2) {
                return function (_pat_let70_0) {
                  return function (_28_dt__update_hfailing_h2) {
                    return function (_pat_let71_0) {
                      return function (_29_dt__update_hrejectedAtPos_h0) {
                        return function (_pat_let72_0) {
                          return function (_30_dt__update_hpublishedSeq_h1) {
                            return function (_pat_let73_0) {
                              return function (_31_dt__update_hcursor_h2) {
                                return function (_pat_let74_0) {
                                  return function (_32_dt__update_hphase_h2) {
                                    return WriterCore.State.create_State((_26_dt__update__tmp_h2).dtor_parts, _32_dt__update_hphase_h2, _31_dt__update_hcursor_h2, (_26_dt__update__tmp_h2).dtor_receivedMask, (_26_dt__update__tmp_h2).dtor_isRejected, (_26_dt__update__tmp_h2).dtor_isRefused, (_26_dt__update__tmp_h2).dtor_refusedStored, (_26_dt__update__tmp_h2).dtor_publishedAttempts, _30_dt__update_hpublishedSeq_h1, (_26_dt__update__tmp_h2).dtor_stop, _29_dt__update_hrejectedAtPos_h0, _28_dt__update_hfailing_h2, _27_dt__update_hstatuses_h2);
                                  }(_pat_let74_0);
                                }(WriterCore.Phase.create_Publishing());
                              }(_pat_let73_0);
                            }((_0_i).plus(_dafny.ONE));
                          }(_pat_let72_0);
                        }(_dafny.Seq.Concat((_pat_let_tv4).dtor_publishedSeq, _dafny.Seq.of(_0_i)));
                      }(_pat_let71_0);
                    }(_21_newRejAt);
                  }(_pat_let70_0);
                }(_dafny.Seq.Concat((_pat_let_tv3).dtor_failing, _dafny.Seq.of(_23_entry)));
              }(_pat_let69_0);
            }(_24_newStatuses);
          }(_pat_let68_0);
        }(s);
        return _dafny.Tuple.of(_25_s_k, _22_repCmd);
      } else {
        let _33_newStop = ((_dafny.areEqual(result, WriterCore.PublishOutcome.create_PubListenerThrow())) ? (WriterCore.Option.create_Some(WriterCore.StopInfo.create_StopInfo(WriterCore.ErrRef.create_ListenerErr(_0_i), _0_i, false))) : ((s).dtor_stop));
        if ((extFailedMeanwhile) && (!_dafny.areEqual(result, WriterCore.PublishOutcome.create_PubListenerThrow()))) {
          let _34_s_k = function (_pat_let75_0) {
            return function (_35_dt__update__tmp_h3) {
              return function (_pat_let76_0) {
                return function (_36_dt__update_hstatuses_h3) {
                  return function (_pat_let77_0) {
                    return function (_37_dt__update_hstop_h2) {
                      return function (_pat_let78_0) {
                        return function (_38_dt__update_hpublishedSeq_h2) {
                          return function (_pat_let79_0) {
                            return function (_39_dt__update_hcursor_h3) {
                              return function (_pat_let80_0) {
                                return function (_40_dt__update_hphase_h3) {
                                  return WriterCore.State.create_State((_35_dt__update__tmp_h3).dtor_parts, _40_dt__update_hphase_h3, _39_dt__update_hcursor_h3, (_35_dt__update__tmp_h3).dtor_receivedMask, (_35_dt__update__tmp_h3).dtor_isRejected, (_35_dt__update__tmp_h3).dtor_isRefused, (_35_dt__update__tmp_h3).dtor_refusedStored, (_35_dt__update__tmp_h3).dtor_publishedAttempts, _38_dt__update_hpublishedSeq_h2, _37_dt__update_hstop_h2, (_35_dt__update__tmp_h3).dtor_rejectedAtPos, (_35_dt__update__tmp_h3).dtor_failing, _36_dt__update_hstatuses_h3);
                                }(_pat_let80_0);
                              }(WriterCore.Phase.create_Publishing());
                            }(_pat_let79_0);
                          }((_0_i).plus(_dafny.ONE));
                        }(_pat_let78_0);
                      }(_dafny.Seq.Concat((_pat_let_tv6).dtor_publishedSeq, _dafny.Seq.of(_0_i)));
                    }(_pat_let77_0);
                  }(_33_newStop);
                }(_pat_let76_0);
              }(_dafny.Seq.update((_pat_let_tv5).dtor_statuses, _0_i, WriterCore.PartStatus.create_RejectedPublished(WriterCore.ErrRef.create_ExternalErr(), true)));
            }(_pat_let75_0);
          }(s);
          return _dafny.Tuple.of(_34_s_k, _dafny.Seq.of(WriterCore.Command.create_RejectPublishedPart(_0_i, WriterCore.ErrRef.create_ExternalErr(), true)));
        } else {
          let _41_s_k = function (_pat_let81_0) {
            return function (_42_dt__update__tmp_h4) {
              return function (_pat_let82_0) {
                return function (_43_dt__update_hstatuses_h4) {
                  return function (_pat_let83_0) {
                    return function (_44_dt__update_hstop_h3) {
                      return function (_pat_let84_0) {
                        return function (_45_dt__update_hpublishedSeq_h3) {
                          return function (_pat_let85_0) {
                            return function (_46_dt__update_hcursor_h4) {
                              return function (_pat_let86_0) {
                                return function (_47_dt__update_hphase_h4) {
                                  return WriterCore.State.create_State((_42_dt__update__tmp_h4).dtor_parts, _47_dt__update_hphase_h4, _46_dt__update_hcursor_h4, (_42_dt__update__tmp_h4).dtor_receivedMask, (_42_dt__update__tmp_h4).dtor_isRejected, (_42_dt__update__tmp_h4).dtor_isRefused, (_42_dt__update__tmp_h4).dtor_refusedStored, (_42_dt__update__tmp_h4).dtor_publishedAttempts, _45_dt__update_hpublishedSeq_h3, _44_dt__update_hstop_h3, (_42_dt__update__tmp_h4).dtor_rejectedAtPos, (_42_dt__update__tmp_h4).dtor_failing, _43_dt__update_hstatuses_h4);
                                }(_pat_let86_0);
                              }(WriterCore.Phase.create_Publishing());
                            }(_pat_let85_0);
                          }((_0_i).plus(_dafny.ONE));
                        }(_pat_let84_0);
                      }(_dafny.Seq.Concat((_pat_let_tv8).dtor_publishedSeq, _dafny.Seq.of(_0_i)));
                    }(_pat_let83_0);
                  }(_33_newStop);
                }(_pat_let82_0);
              }(_dafny.Seq.update((_pat_let_tv7).dtor_statuses, _0_i, WriterCore.PartStatus.create_Resolved()));
            }(_pat_let81_0);
          }(s);
          return _dafny.Tuple.of(_41_s_k, _dafny.Seq.of(WriterCore.Command.create_ResolvePart(_0_i)));
        }
      }
    };
    static StepFinalizeFailure(s) {
      let _pat_let_tv0 = s;
      let _0_own = WriterCore.__default.OwnLineIndices((s).dtor_parts, (s).dtor_failing);
      let _1_failCmd = ((((s).dtor_rejectedAtPos).is_Some) ? (_dafny.Seq.of(WriterCore.Command.create_CallHostFail(WriterCore.ErrRef.create_StorageRejectErr(), (((s).dtor_parts)[((s).dtor_rejectedAtPos).dtor_value]).dtor_lineIndex, _0_own))) : ((((((s).dtor_stop).is_Some) && (!((((s).dtor_stop).dtor_value).dtor_external))) ? (_dafny.Seq.of(WriterCore.Command.create_CallHostFail((((s).dtor_stop).dtor_value).dtor_err, (((s).dtor_parts)[(((s).dtor_stop).dtor_value).dtor_atPos]).dtor_lineIndex, _0_own))) : (_dafny.Seq.of()))));
      let _2_sessionCause = ((((s).dtor_rejectedAtPos).is_Some) ? (WriterCore.ErrRef.create_StorageRejectErr()) : ((((s).dtor_stop).dtor_value).dtor_err));
      let _3_settleCmds = WriterCore.__default.SettleFailingCmds((s).dtor_failing, _2_sessionCause);
      let _4_s_k = function (_pat_let87_0) {
        return function (_5_dt__update__tmp_h0) {
          return function (_pat_let88_0) {
            return function (_6_dt__update_hstatuses_h0) {
              return function (_pat_let89_0) {
                return function (_7_dt__update_hphase_h0) {
                  return WriterCore.State.create_State((_5_dt__update__tmp_h0).dtor_parts, _7_dt__update_hphase_h0, (_5_dt__update__tmp_h0).dtor_cursor, (_5_dt__update__tmp_h0).dtor_receivedMask, (_5_dt__update__tmp_h0).dtor_isRejected, (_5_dt__update__tmp_h0).dtor_isRefused, (_5_dt__update__tmp_h0).dtor_refusedStored, (_5_dt__update__tmp_h0).dtor_publishedAttempts, (_5_dt__update__tmp_h0).dtor_publishedSeq, (_5_dt__update__tmp_h0).dtor_stop, (_5_dt__update__tmp_h0).dtor_rejectedAtPos, (_5_dt__update__tmp_h0).dtor_failing, _6_dt__update_hstatuses_h0);
                }(_pat_let89_0);
              }(WriterCore.Phase.create_Done());
            }(_pat_let88_0);
          }(WriterCore.__default.FinalizeStatuses((_pat_let_tv0).dtor_statuses, _2_sessionCause));
        }(_pat_let87_0);
      }(s);
      return _dafny.Tuple.of(_4_s_k, _dafny.Seq.Concat(_1_failCmd, _3_settleCmds));
    };
    static StepAbandon(s) {
      let _pat_let_tv0 = s;
      let _0_firstUnsettled = WriterCore.__default.FirstUnsettledPos((s).dtor_statuses, _dafny.ZERO);
      let _1_failCmd = _dafny.Seq.of(WriterCore.Command.create_CallHostFail(WriterCore.ErrRef.create_UnexpectedErr(), (((s).dtor_parts)[_0_firstUnsettled]).dtor_lineIndex, _dafny.Seq.of()));
      let _2_settleCmds = WriterCore.__default.AbandonCmds((s).dtor_statuses);
      let _3_s_k = function (_pat_let90_0) {
        return function (_4_dt__update__tmp_h0) {
          return function (_pat_let91_0) {
            return function (_5_dt__update_hstatuses_h0) {
              return function (_pat_let92_0) {
                return function (_6_dt__update_hphase_h0) {
                  return WriterCore.State.create_State((_4_dt__update__tmp_h0).dtor_parts, _6_dt__update_hphase_h0, (_4_dt__update__tmp_h0).dtor_cursor, (_4_dt__update__tmp_h0).dtor_receivedMask, (_4_dt__update__tmp_h0).dtor_isRejected, (_4_dt__update__tmp_h0).dtor_isRefused, (_4_dt__update__tmp_h0).dtor_refusedStored, (_4_dt__update__tmp_h0).dtor_publishedAttempts, (_4_dt__update__tmp_h0).dtor_publishedSeq, (_4_dt__update__tmp_h0).dtor_stop, (_4_dt__update__tmp_h0).dtor_rejectedAtPos, (_4_dt__update__tmp_h0).dtor_failing, _5_dt__update_hstatuses_h0);
                }(_pat_let92_0);
              }(WriterCore.Phase.create_Done());
            }(_pat_let91_0);
          }(WriterCore.__default.AbandonStatuses((_pat_let_tv0).dtor_statuses));
        }(_pat_let90_0);
      }(s);
      return _dafny.Tuple.of(_3_s_k, _dafny.Seq.Concat(_1_failCmd, _2_settleCmds));
    };
  };

  $module.Option = class Option {
    constructor(tag) {
      this.$tag = tag;
    }
    static create_None() {
      let $dt = new Option(0);
      return $dt;
    }
    static create_Some(value) {
      let $dt = new Option(1);
      $dt.value = value;
      return $dt;
    }
    get is_None() { return this.$tag === 0; }
    get is_Some() { return this.$tag === 1; }
    get dtor_value() { return this.value; }
    toString() {
      if (this.$tag === 0) {
        return "WriterCore.Option.None";
      } else if (this.$tag === 1) {
        return "WriterCore.Option.Some" + "(" + _dafny.toString(this.value) + ")";
      } else  {
        return "<unexpected>";
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.$tag === 0) {
        return other.$tag === 0;
      } else if (this.$tag === 1) {
        return other.$tag === 1 && _dafny.areEqual(this.value, other.value);
      } else  {
        return false; // unexpected
      }
    }
    static Default() {
      return WriterCore.Option.create_None();
    }
    static Rtd() {
      return class {
        static get Default() {
          return Option.Default();
        }
      };
    }
  }

  $module.PartKind = class PartKind {
    constructor(tag) {
      this.$tag = tag;
    }
    static create_Stored() {
      let $dt = new PartKind(0);
      return $dt;
    }
    static create_Held() {
      let $dt = new PartKind(1);
      return $dt;
    }
    get is_Stored() { return this.$tag === 0; }
    get is_Held() { return this.$tag === 1; }
    static get AllSingletonConstructors() {
      return this.AllSingletonConstructors_();
    }
    static *AllSingletonConstructors_() {
      yield PartKind.create_Stored();
      yield PartKind.create_Held();
    }
    toString() {
      if (this.$tag === 0) {
        return "WriterCore.PartKind.Stored";
      } else if (this.$tag === 1) {
        return "WriterCore.PartKind.Held";
      } else  {
        return "<unexpected>";
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.$tag === 0) {
        return other.$tag === 0;
      } else if (this.$tag === 1) {
        return other.$tag === 1;
      } else  {
        return false; // unexpected
      }
    }
    static Default() {
      return WriterCore.PartKind.create_Stored();
    }
    static Rtd() {
      return class {
        static get Default() {
          return PartKind.Default();
        }
      };
    }
  }

  $module.PartDesc = class PartDesc {
    constructor(tag) {
      this.$tag = tag;
    }
    static create_PartDesc(kind, lineIndex) {
      let $dt = new PartDesc(0);
      $dt.kind = kind;
      $dt.lineIndex = lineIndex;
      return $dt;
    }
    get is_PartDesc() { return this.$tag === 0; }
    get dtor_kind() { return this.kind; }
    get dtor_lineIndex() { return this.lineIndex; }
    toString() {
      if (this.$tag === 0) {
        return "WriterCore.PartDesc.PartDesc" + "(" + _dafny.toString(this.kind) + ", " + _dafny.toString(this.lineIndex) + ")";
      } else  {
        return "<unexpected>";
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.$tag === 0) {
        return other.$tag === 0 && _dafny.areEqual(this.kind, other.kind) && _dafny.areEqual(this.lineIndex, other.lineIndex);
      } else  {
        return false; // unexpected
      }
    }
    static Default() {
      return WriterCore.PartDesc.create_PartDesc(WriterCore.PartKind.Default(), _dafny.ZERO);
    }
    static Rtd() {
      return class {
        static get Default() {
          return PartDesc.Default();
        }
      };
    }
  }

  $module.ErrRef = class ErrRef {
    constructor(tag) {
      this.$tag = tag;
    }
    static create_NoErr() {
      let $dt = new ErrRef(0);
      return $dt;
    }
    static create_ExternalErr() {
      let $dt = new ErrRef(1);
      return $dt;
    }
    static create_StorageRejectErr() {
      let $dt = new ErrRef(2);
      return $dt;
    }
    static create_RefusalErr() {
      let $dt = new ErrRef(3);
      return $dt;
    }
    static create_MissingReceiptErr() {
      let $dt = new ErrRef(4);
      return $dt;
    }
    static create_AdoptErr(pos) {
      let $dt = new ErrRef(5);
      $dt.pos = pos;
      return $dt;
    }
    static create_ListenerErr(pos) {
      let $dt = new ErrRef(6);
      $dt.pos = pos;
      return $dt;
    }
    static create_UnexpectedErr() {
      let $dt = new ErrRef(7);
      return $dt;
    }
    get is_NoErr() { return this.$tag === 0; }
    get is_ExternalErr() { return this.$tag === 1; }
    get is_StorageRejectErr() { return this.$tag === 2; }
    get is_RefusalErr() { return this.$tag === 3; }
    get is_MissingReceiptErr() { return this.$tag === 4; }
    get is_AdoptErr() { return this.$tag === 5; }
    get is_ListenerErr() { return this.$tag === 6; }
    get is_UnexpectedErr() { return this.$tag === 7; }
    get dtor_pos() { return this.pos; }
    toString() {
      if (this.$tag === 0) {
        return "WriterCore.ErrRef.NoErr";
      } else if (this.$tag === 1) {
        return "WriterCore.ErrRef.ExternalErr";
      } else if (this.$tag === 2) {
        return "WriterCore.ErrRef.StorageRejectErr";
      } else if (this.$tag === 3) {
        return "WriterCore.ErrRef.RefusalErr";
      } else if (this.$tag === 4) {
        return "WriterCore.ErrRef.MissingReceiptErr";
      } else if (this.$tag === 5) {
        return "WriterCore.ErrRef.AdoptErr" + "(" + _dafny.toString(this.pos) + ")";
      } else if (this.$tag === 6) {
        return "WriterCore.ErrRef.ListenerErr" + "(" + _dafny.toString(this.pos) + ")";
      } else if (this.$tag === 7) {
        return "WriterCore.ErrRef.UnexpectedErr";
      } else  {
        return "<unexpected>";
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.$tag === 0) {
        return other.$tag === 0;
      } else if (this.$tag === 1) {
        return other.$tag === 1;
      } else if (this.$tag === 2) {
        return other.$tag === 2;
      } else if (this.$tag === 3) {
        return other.$tag === 3;
      } else if (this.$tag === 4) {
        return other.$tag === 4;
      } else if (this.$tag === 5) {
        return other.$tag === 5 && _dafny.areEqual(this.pos, other.pos);
      } else if (this.$tag === 6) {
        return other.$tag === 6 && _dafny.areEqual(this.pos, other.pos);
      } else if (this.$tag === 7) {
        return other.$tag === 7;
      } else  {
        return false; // unexpected
      }
    }
    static Default() {
      return WriterCore.ErrRef.create_NoErr();
    }
    static Rtd() {
      return class {
        static get Default() {
          return ErrRef.Default();
        }
      };
    }
  }

  $module.CommitSettlement = class CommitSettlement {
    constructor(tag) {
      this.$tag = tag;
    }
    static create_CommitStored(receivedMask, reportedStored) {
      let $dt = new CommitSettlement(0);
      $dt.receivedMask = receivedMask;
      $dt.reportedStored = reportedStored;
      return $dt;
    }
    static create_CommitRefused(receivedMask, refusedStored) {
      let $dt = new CommitSettlement(1);
      $dt.receivedMask = receivedMask;
      $dt.refusedStored = refusedStored;
      return $dt;
    }
    static create_CommitRejected(receivedMask) {
      let $dt = new CommitSettlement(2);
      $dt.receivedMask = receivedMask;
      return $dt;
    }
    get is_CommitStored() { return this.$tag === 0; }
    get is_CommitRefused() { return this.$tag === 1; }
    get is_CommitRejected() { return this.$tag === 2; }
    get dtor_receivedMask() { return this.receivedMask; }
    get dtor_reportedStored() { return this.reportedStored; }
    get dtor_refusedStored() { return this.refusedStored; }
    toString() {
      if (this.$tag === 0) {
        return "WriterCore.CommitSettlement.CommitStored" + "(" + _dafny.toString(this.receivedMask) + ", " + _dafny.toString(this.reportedStored) + ")";
      } else if (this.$tag === 1) {
        return "WriterCore.CommitSettlement.CommitRefused" + "(" + _dafny.toString(this.receivedMask) + ", " + _dafny.toString(this.refusedStored) + ")";
      } else if (this.$tag === 2) {
        return "WriterCore.CommitSettlement.CommitRejected" + "(" + _dafny.toString(this.receivedMask) + ")";
      } else  {
        return "<unexpected>";
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.$tag === 0) {
        return other.$tag === 0 && _dafny.areEqual(this.receivedMask, other.receivedMask) && _dafny.areEqual(this.reportedStored, other.reportedStored);
      } else if (this.$tag === 1) {
        return other.$tag === 1 && _dafny.areEqual(this.receivedMask, other.receivedMask) && _dafny.areEqual(this.refusedStored, other.refusedStored);
      } else if (this.$tag === 2) {
        return other.$tag === 2 && _dafny.areEqual(this.receivedMask, other.receivedMask);
      } else  {
        return false; // unexpected
      }
    }
    static Default() {
      return WriterCore.CommitSettlement.create_CommitStored(_dafny.Seq.of(), _dafny.ZERO);
    }
    static Rtd() {
      return class {
        static get Default() {
          return CommitSettlement.Default();
        }
      };
    }
  }

  $module.PublishOutcome = class PublishOutcome {
    constructor(tag) {
      this.$tag = tag;
    }
    static create_PubOk() {
      let $dt = new PublishOutcome(0);
      return $dt;
    }
    static create_PubAdoptionThrow() {
      let $dt = new PublishOutcome(1);
      return $dt;
    }
    static create_PubListenerThrow() {
      let $dt = new PublishOutcome(2);
      return $dt;
    }
    static create_PubExternalFailed() {
      let $dt = new PublishOutcome(3);
      return $dt;
    }
    get is_PubOk() { return this.$tag === 0; }
    get is_PubAdoptionThrow() { return this.$tag === 1; }
    get is_PubListenerThrow() { return this.$tag === 2; }
    get is_PubExternalFailed() { return this.$tag === 3; }
    static get AllSingletonConstructors() {
      return this.AllSingletonConstructors_();
    }
    static *AllSingletonConstructors_() {
      yield PublishOutcome.create_PubOk();
      yield PublishOutcome.create_PubAdoptionThrow();
      yield PublishOutcome.create_PubListenerThrow();
      yield PublishOutcome.create_PubExternalFailed();
    }
    toString() {
      if (this.$tag === 0) {
        return "WriterCore.PublishOutcome.PubOk";
      } else if (this.$tag === 1) {
        return "WriterCore.PublishOutcome.PubAdoptionThrow";
      } else if (this.$tag === 2) {
        return "WriterCore.PublishOutcome.PubListenerThrow";
      } else if (this.$tag === 3) {
        return "WriterCore.PublishOutcome.PubExternalFailed";
      } else  {
        return "<unexpected>";
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.$tag === 0) {
        return other.$tag === 0;
      } else if (this.$tag === 1) {
        return other.$tag === 1;
      } else if (this.$tag === 2) {
        return other.$tag === 2;
      } else if (this.$tag === 3) {
        return other.$tag === 3;
      } else  {
        return false; // unexpected
      }
    }
    static Default() {
      return WriterCore.PublishOutcome.create_PubOk();
    }
    static Rtd() {
      return class {
        static get Default() {
          return PublishOutcome.Default();
        }
      };
    }
  }

  $module.Phase = class Phase {
    constructor(tag) {
      this.$tag = tag;
    }
    static create_PreCommit() {
      let $dt = new Phase(0);
      return $dt;
    }
    static create_WaitingCommit() {
      let $dt = new Phase(1);
      return $dt;
    }
    static create_Publishing() {
      let $dt = new Phase(2);
      return $dt;
    }
    static create_AwaitingPublish() {
      let $dt = new Phase(3);
      return $dt;
    }
    static create_FailingHost() {
      let $dt = new Phase(4);
      return $dt;
    }
    static create_Done() {
      let $dt = new Phase(5);
      return $dt;
    }
    get is_PreCommit() { return this.$tag === 0; }
    get is_WaitingCommit() { return this.$tag === 1; }
    get is_Publishing() { return this.$tag === 2; }
    get is_AwaitingPublish() { return this.$tag === 3; }
    get is_FailingHost() { return this.$tag === 4; }
    get is_Done() { return this.$tag === 5; }
    static get AllSingletonConstructors() {
      return this.AllSingletonConstructors_();
    }
    static *AllSingletonConstructors_() {
      yield Phase.create_PreCommit();
      yield Phase.create_WaitingCommit();
      yield Phase.create_Publishing();
      yield Phase.create_AwaitingPublish();
      yield Phase.create_FailingHost();
      yield Phase.create_Done();
    }
    toString() {
      if (this.$tag === 0) {
        return "WriterCore.Phase.PreCommit";
      } else if (this.$tag === 1) {
        return "WriterCore.Phase.WaitingCommit";
      } else if (this.$tag === 2) {
        return "WriterCore.Phase.Publishing";
      } else if (this.$tag === 3) {
        return "WriterCore.Phase.AwaitingPublish";
      } else if (this.$tag === 4) {
        return "WriterCore.Phase.FailingHost";
      } else if (this.$tag === 5) {
        return "WriterCore.Phase.Done";
      } else  {
        return "<unexpected>";
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.$tag === 0) {
        return other.$tag === 0;
      } else if (this.$tag === 1) {
        return other.$tag === 1;
      } else if (this.$tag === 2) {
        return other.$tag === 2;
      } else if (this.$tag === 3) {
        return other.$tag === 3;
      } else if (this.$tag === 4) {
        return other.$tag === 4;
      } else if (this.$tag === 5) {
        return other.$tag === 5;
      } else  {
        return false; // unexpected
      }
    }
    static Default() {
      return WriterCore.Phase.create_PreCommit();
    }
    static Rtd() {
      return class {
        static get Default() {
          return Phase.Default();
        }
      };
    }
  }

  $module.FailingOutcome = class FailingOutcome {
    constructor(tag) {
      this.$tag = tag;
    }
    static create_FailOwn(err) {
      let $dt = new FailingOutcome(0);
      $dt.err = err;
      return $dt;
    }
    static create_FailSession() {
      let $dt = new FailingOutcome(1);
      return $dt;
    }
    get is_FailOwn() { return this.$tag === 0; }
    get is_FailSession() { return this.$tag === 1; }
    get dtor_err() { return this.err; }
    toString() {
      if (this.$tag === 0) {
        return "WriterCore.FailingOutcome.FailOwn" + "(" + _dafny.toString(this.err) + ")";
      } else if (this.$tag === 1) {
        return "WriterCore.FailingOutcome.FailSession";
      } else  {
        return "<unexpected>";
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.$tag === 0) {
        return other.$tag === 0 && _dafny.areEqual(this.err, other.err);
      } else if (this.$tag === 1) {
        return other.$tag === 1;
      } else  {
        return false; // unexpected
      }
    }
    static Default() {
      return WriterCore.FailingOutcome.create_FailOwn(WriterCore.ErrRef.Default());
    }
    static Rtd() {
      return class {
        static get Default() {
          return FailingOutcome.Default();
        }
      };
    }
  }

  $module.FailingEntry = class FailingEntry {
    constructor(tag) {
      this.$tag = tag;
    }
    static create_FailingEntry(pos, outcome, published) {
      let $dt = new FailingEntry(0);
      $dt.pos = pos;
      $dt.outcome = outcome;
      $dt.published = published;
      return $dt;
    }
    get is_FailingEntry() { return this.$tag === 0; }
    get dtor_pos() { return this.pos; }
    get dtor_outcome() { return this.outcome; }
    get dtor_published() { return this.published; }
    toString() {
      if (this.$tag === 0) {
        return "WriterCore.FailingEntry.FailingEntry" + "(" + _dafny.toString(this.pos) + ", " + _dafny.toString(this.outcome) + ", " + _dafny.toString(this.published) + ")";
      } else  {
        return "<unexpected>";
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.$tag === 0) {
        return other.$tag === 0 && _dafny.areEqual(this.pos, other.pos) && _dafny.areEqual(this.outcome, other.outcome) && this.published === other.published;
      } else  {
        return false; // unexpected
      }
    }
    static Default() {
      return WriterCore.FailingEntry.create_FailingEntry(_dafny.ZERO, WriterCore.FailingOutcome.Default(), false);
    }
    static Rtd() {
      return class {
        static get Default() {
          return FailingEntry.Default();
        }
      };
    }
  }

  $module.StopInfo = class StopInfo {
    constructor(tag) {
      this.$tag = tag;
    }
    static create_StopInfo(err, atPos, external) {
      let $dt = new StopInfo(0);
      $dt.err = err;
      $dt.atPos = atPos;
      $dt.external = external;
      return $dt;
    }
    get is_StopInfo() { return this.$tag === 0; }
    get dtor_err() { return this.err; }
    get dtor_atPos() { return this.atPos; }
    get dtor_external() { return this.external; }
    toString() {
      if (this.$tag === 0) {
        return "WriterCore.StopInfo.StopInfo" + "(" + _dafny.toString(this.err) + ", " + _dafny.toString(this.atPos) + ", " + _dafny.toString(this.external) + ")";
      } else  {
        return "<unexpected>";
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.$tag === 0) {
        return other.$tag === 0 && _dafny.areEqual(this.err, other.err) && _dafny.areEqual(this.atPos, other.atPos) && this.external === other.external;
      } else  {
        return false; // unexpected
      }
    }
    static Default() {
      return WriterCore.StopInfo.create_StopInfo(WriterCore.ErrRef.Default(), _dafny.ZERO, false);
    }
    static Rtd() {
      return class {
        static get Default() {
          return StopInfo.Default();
        }
      };
    }
  }

  $module.PartStatus = class PartStatus {
    constructor(tag) {
      this.$tag = tag;
    }
    static create_Pending() {
      let $dt = new PartStatus(0);
      return $dt;
    }
    static create_QueuedFailure(outcome, published) {
      let $dt = new PartStatus(1);
      $dt.outcome = outcome;
      $dt.published = published;
      return $dt;
    }
    static create_Resolved() {
      let $dt = new PartStatus(2);
      return $dt;
    }
    static create_RejectedPublished(err, isSessionFailed) {
      let $dt = new PartStatus(3);
      $dt.err = err;
      $dt.isSessionFailed = isSessionFailed;
      return $dt;
    }
    static create_Unpublished(err, isSessionFailed) {
      let $dt = new PartStatus(4);
      $dt.err = err;
      $dt.isSessionFailed = isSessionFailed;
      return $dt;
    }
    get is_Pending() { return this.$tag === 0; }
    get is_QueuedFailure() { return this.$tag === 1; }
    get is_Resolved() { return this.$tag === 2; }
    get is_RejectedPublished() { return this.$tag === 3; }
    get is_Unpublished() { return this.$tag === 4; }
    get dtor_outcome() { return this.outcome; }
    get dtor_published() { return this.published; }
    get dtor_err() { return this.err; }
    get dtor_isSessionFailed() { return this.isSessionFailed; }
    toString() {
      if (this.$tag === 0) {
        return "WriterCore.PartStatus.Pending";
      } else if (this.$tag === 1) {
        return "WriterCore.PartStatus.QueuedFailure" + "(" + _dafny.toString(this.outcome) + ", " + _dafny.toString(this.published) + ")";
      } else if (this.$tag === 2) {
        return "WriterCore.PartStatus.Resolved";
      } else if (this.$tag === 3) {
        return "WriterCore.PartStatus.RejectedPublished" + "(" + _dafny.toString(this.err) + ", " + _dafny.toString(this.isSessionFailed) + ")";
      } else if (this.$tag === 4) {
        return "WriterCore.PartStatus.Unpublished" + "(" + _dafny.toString(this.err) + ", " + _dafny.toString(this.isSessionFailed) + ")";
      } else  {
        return "<unexpected>";
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.$tag === 0) {
        return other.$tag === 0;
      } else if (this.$tag === 1) {
        return other.$tag === 1 && _dafny.areEqual(this.outcome, other.outcome) && this.published === other.published;
      } else if (this.$tag === 2) {
        return other.$tag === 2;
      } else if (this.$tag === 3) {
        return other.$tag === 3 && _dafny.areEqual(this.err, other.err) && this.isSessionFailed === other.isSessionFailed;
      } else if (this.$tag === 4) {
        return other.$tag === 4 && _dafny.areEqual(this.err, other.err) && this.isSessionFailed === other.isSessionFailed;
      } else  {
        return false; // unexpected
      }
    }
    static Default() {
      return WriterCore.PartStatus.create_Pending();
    }
    static Rtd() {
      return class {
        static get Default() {
          return PartStatus.Default();
        }
      };
    }
  }

  $module.Command = class Command {
    constructor(tag) {
      this.$tag = tag;
    }
    static create_RunStorageCommit() {
      let $dt = new Command(0);
      return $dt;
    }
    static create_Hop() {
      let $dt = new Command(1);
      return $dt;
    }
    static create_ExecPublish(pos, hasSeq, seqIdx) {
      let $dt = new Command(2);
      $dt.pos = pos;
      $dt.hasSeq = hasSeq;
      $dt.seqIdx = seqIdx;
      return $dt;
    }
    static create_ResolvePart(pos) {
      let $dt = new Command(3);
      $dt.pos = pos;
      return $dt;
    }
    static create_RejectPublishedPart(pos, err, isSessionFailed) {
      let $dt = new Command(4);
      $dt.pos = pos;
      $dt.err = err;
      $dt.isSessionFailed = isSessionFailed;
      return $dt;
    }
    static create_UnpublishPart(pos, err, isSessionFailed) {
      let $dt = new Command(5);
      $dt.pos = pos;
      $dt.err = err;
      $dt.isSessionFailed = isSessionFailed;
      return $dt;
    }
    static create_ReportListenerErr(pos) {
      let $dt = new Command(6);
      $dt.pos = pos;
      return $dt;
    }
    static create_YieldMicrotask() {
      let $dt = new Command(7);
      return $dt;
    }
    static create_CallHostFail(err, atLineIndex, ownLineIndices) {
      let $dt = new Command(8);
      $dt.err = err;
      $dt.atLineIndex = atLineIndex;
      $dt.ownLineIndices = ownLineIndices;
      return $dt;
    }
    static create_ClearUnpublishedAndOpen(pos) {
      let $dt = new Command(9);
      $dt.pos = pos;
      return $dt;
    }
    get is_RunStorageCommit() { return this.$tag === 0; }
    get is_Hop() { return this.$tag === 1; }
    get is_ExecPublish() { return this.$tag === 2; }
    get is_ResolvePart() { return this.$tag === 3; }
    get is_RejectPublishedPart() { return this.$tag === 4; }
    get is_UnpublishPart() { return this.$tag === 5; }
    get is_ReportListenerErr() { return this.$tag === 6; }
    get is_YieldMicrotask() { return this.$tag === 7; }
    get is_CallHostFail() { return this.$tag === 8; }
    get is_ClearUnpublishedAndOpen() { return this.$tag === 9; }
    get dtor_pos() { return this.pos; }
    get dtor_hasSeq() { return this.hasSeq; }
    get dtor_seqIdx() { return this.seqIdx; }
    get dtor_err() { return this.err; }
    get dtor_isSessionFailed() { return this.isSessionFailed; }
    get dtor_atLineIndex() { return this.atLineIndex; }
    get dtor_ownLineIndices() { return this.ownLineIndices; }
    toString() {
      if (this.$tag === 0) {
        return "WriterCore.Command.RunStorageCommit";
      } else if (this.$tag === 1) {
        return "WriterCore.Command.Hop";
      } else if (this.$tag === 2) {
        return "WriterCore.Command.ExecPublish" + "(" + _dafny.toString(this.pos) + ", " + _dafny.toString(this.hasSeq) + ", " + _dafny.toString(this.seqIdx) + ")";
      } else if (this.$tag === 3) {
        return "WriterCore.Command.ResolvePart" + "(" + _dafny.toString(this.pos) + ")";
      } else if (this.$tag === 4) {
        return "WriterCore.Command.RejectPublishedPart" + "(" + _dafny.toString(this.pos) + ", " + _dafny.toString(this.err) + ", " + _dafny.toString(this.isSessionFailed) + ")";
      } else if (this.$tag === 5) {
        return "WriterCore.Command.UnpublishPart" + "(" + _dafny.toString(this.pos) + ", " + _dafny.toString(this.err) + ", " + _dafny.toString(this.isSessionFailed) + ")";
      } else if (this.$tag === 6) {
        return "WriterCore.Command.ReportListenerErr" + "(" + _dafny.toString(this.pos) + ")";
      } else if (this.$tag === 7) {
        return "WriterCore.Command.YieldMicrotask";
      } else if (this.$tag === 8) {
        return "WriterCore.Command.CallHostFail" + "(" + _dafny.toString(this.err) + ", " + _dafny.toString(this.atLineIndex) + ", " + _dafny.toString(this.ownLineIndices) + ")";
      } else if (this.$tag === 9) {
        return "WriterCore.Command.ClearUnpublishedAndOpen" + "(" + _dafny.toString(this.pos) + ")";
      } else  {
        return "<unexpected>";
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.$tag === 0) {
        return other.$tag === 0;
      } else if (this.$tag === 1) {
        return other.$tag === 1;
      } else if (this.$tag === 2) {
        return other.$tag === 2 && _dafny.areEqual(this.pos, other.pos) && this.hasSeq === other.hasSeq && _dafny.areEqual(this.seqIdx, other.seqIdx);
      } else if (this.$tag === 3) {
        return other.$tag === 3 && _dafny.areEqual(this.pos, other.pos);
      } else if (this.$tag === 4) {
        return other.$tag === 4 && _dafny.areEqual(this.pos, other.pos) && _dafny.areEqual(this.err, other.err) && this.isSessionFailed === other.isSessionFailed;
      } else if (this.$tag === 5) {
        return other.$tag === 5 && _dafny.areEqual(this.pos, other.pos) && _dafny.areEqual(this.err, other.err) && this.isSessionFailed === other.isSessionFailed;
      } else if (this.$tag === 6) {
        return other.$tag === 6 && _dafny.areEqual(this.pos, other.pos);
      } else if (this.$tag === 7) {
        return other.$tag === 7;
      } else if (this.$tag === 8) {
        return other.$tag === 8 && _dafny.areEqual(this.err, other.err) && _dafny.areEqual(this.atLineIndex, other.atLineIndex) && _dafny.areEqual(this.ownLineIndices, other.ownLineIndices);
      } else if (this.$tag === 9) {
        return other.$tag === 9 && _dafny.areEqual(this.pos, other.pos);
      } else  {
        return false; // unexpected
      }
    }
    static Default() {
      return WriterCore.Command.create_RunStorageCommit();
    }
    static Rtd() {
      return class {
        static get Default() {
          return Command.Default();
        }
      };
    }
  }

  $module.State = class State {
    constructor(tag) {
      this.$tag = tag;
    }
    static create_State(parts, phase, cursor, receivedMask, isRejected, isRefused, refusedStored, publishedAttempts, publishedSeq, stop, rejectedAtPos, failing, statuses) {
      let $dt = new State(0);
      $dt.parts = parts;
      $dt.phase = phase;
      $dt.cursor = cursor;
      $dt.receivedMask = receivedMask;
      $dt.isRejected = isRejected;
      $dt.isRefused = isRefused;
      $dt.refusedStored = refusedStored;
      $dt.publishedAttempts = publishedAttempts;
      $dt.publishedSeq = publishedSeq;
      $dt.stop = stop;
      $dt.rejectedAtPos = rejectedAtPos;
      $dt.failing = failing;
      $dt.statuses = statuses;
      return $dt;
    }
    get is_State() { return this.$tag === 0; }
    get dtor_parts() { return this.parts; }
    get dtor_phase() { return this.phase; }
    get dtor_cursor() { return this.cursor; }
    get dtor_receivedMask() { return this.receivedMask; }
    get dtor_isRejected() { return this.isRejected; }
    get dtor_isRefused() { return this.isRefused; }
    get dtor_refusedStored() { return this.refusedStored; }
    get dtor_publishedAttempts() { return this.publishedAttempts; }
    get dtor_publishedSeq() { return this.publishedSeq; }
    get dtor_stop() { return this.stop; }
    get dtor_rejectedAtPos() { return this.rejectedAtPos; }
    get dtor_failing() { return this.failing; }
    get dtor_statuses() { return this.statuses; }
    toString() {
      if (this.$tag === 0) {
        return "WriterCore.State.State" + "(" + _dafny.toString(this.parts) + ", " + _dafny.toString(this.phase) + ", " + _dafny.toString(this.cursor) + ", " + _dafny.toString(this.receivedMask) + ", " + _dafny.toString(this.isRejected) + ", " + _dafny.toString(this.isRefused) + ", " + _dafny.toString(this.refusedStored) + ", " + _dafny.toString(this.publishedAttempts) + ", " + _dafny.toString(this.publishedSeq) + ", " + _dafny.toString(this.stop) + ", " + _dafny.toString(this.rejectedAtPos) + ", " + _dafny.toString(this.failing) + ", " + _dafny.toString(this.statuses) + ")";
      } else  {
        return "<unexpected>";
      }
    }
    equals(other) {
      if (this === other) {
        return true;
      } else if (this.$tag === 0) {
        return other.$tag === 0 && _dafny.areEqual(this.parts, other.parts) && _dafny.areEqual(this.phase, other.phase) && _dafny.areEqual(this.cursor, other.cursor) && _dafny.areEqual(this.receivedMask, other.receivedMask) && this.isRejected === other.isRejected && this.isRefused === other.isRefused && _dafny.areEqual(this.refusedStored, other.refusedStored) && _dafny.areEqual(this.publishedAttempts, other.publishedAttempts) && _dafny.areEqual(this.publishedSeq, other.publishedSeq) && _dafny.areEqual(this.stop, other.stop) && _dafny.areEqual(this.rejectedAtPos, other.rejectedAtPos) && _dafny.areEqual(this.failing, other.failing) && _dafny.areEqual(this.statuses, other.statuses);
      } else  {
        return false; // unexpected
      }
    }
    static Default() {
      return WriterCore.State.create_State(_dafny.Seq.of(), WriterCore.Phase.Default(), _dafny.ZERO, _dafny.Seq.of(), false, false, _dafny.ZERO, _dafny.ZERO, _dafny.Seq.of(), WriterCore.Option.Default(), WriterCore.Option.Default(), _dafny.Seq.of(), _dafny.Seq.of());
    }
    static Rtd() {
      return class {
        static get Default() {
          return State.Default();
        }
      };
    }
  }
  return $module;
})(); // end of module WriterCore
let _module = (function() {
  let $module = {};

  return $module;
})(); // end of module _module
