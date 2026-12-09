// Loads Dafny's unmodified compiled gen/WriterCore.js with an exact BigInt-backed BigNumber
// implementation (zero npm installs, exact mathematical integer semantics matching Dafny `int`).
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

class ExactBigNumber {
	constructor(v) {
		if (v instanceof ExactBigNumber) this._v = v._v;
		else if (typeof v === "bigint") this._v = v;
		else if (typeof v === "number") this._v = BigInt(Math.trunc(v));
		else if (typeof v === "string") this._v = BigInt(v);
		else throw new TypeError(`Unsupported BigNumber input: ${typeof v}`);
	}
	static config() {}
	static EUCLID = 9;
	static isBigNumber(x) {
		return x instanceof ExactBigNumber;
	}
	static _b(x) {
		return x instanceof ExactBigNumber ? x._v : new ExactBigNumber(x)._v;
	}
	plus(o) {
		return new ExactBigNumber(this._v + ExactBigNumber._b(o));
	}
	minus(o) {
		return new ExactBigNumber(this._v - ExactBigNumber._b(o));
	}
	multipliedBy(o) {
		return new ExactBigNumber(this._v * ExactBigNumber._b(o));
	}
	dividedToIntegerBy(o) {
		return new ExactBigNumber(this._v / ExactBigNumber._b(o));
	}
	modulo(o) {
		const b = ExactBigNumber._b(o);
		const r = this._v % b;
		return new ExactBigNumber(r < 0n ? r + (b < 0n ? -b : b) : r);
	}
	mod(o) {
		return this.modulo(o);
	}
	negated() {
		return new ExactBigNumber(-this._v);
	}
	abs() {
		return new ExactBigNumber(this._v < 0n ? -this._v : this._v);
	}
	isZero() {
		return this._v === 0n;
	}
	isEqualTo(o) {
		return this._v === ExactBigNumber._b(o);
	}
	isLessThan(o) {
		return this._v < ExactBigNumber._b(o);
	}
	isLessThanOrEqualTo(o) {
		return this._v <= ExactBigNumber._b(o);
	}
	isGreaterThan(o) {
		return this._v > ExactBigNumber._b(o);
	}
	isGreaterThanOrEqualTo(o) {
		return this._v >= ExactBigNumber._b(o);
	}
	toNumber() {
		return Number(this._v);
	}
	toFixed() {
		return this._v.toString();
	}
	toString() {
		return this._v.toString();
	}
}

function BigNumber(v) {
	return new ExactBigNumber(v);
}
BigNumber.config = ExactBigNumber.config;
BigNumber.EUCLID = ExactBigNumber.EUCLID;
BigNumber.isBigNumber = ExactBigNumber.isBigNumber;

const DIR = path.dirname(new URL(import.meta.url).pathname);
const compiledSrc = fs.readFileSync(path.join(DIR, "gen/WriterCore.js"), "utf8");

const sandbox = {
	require(id) {
		if (id === "bignumber.js") return BigNumber;
		throw new Error(`Unexpected require in compiled Dafny module: ${id}`);
	},
	console,
	BigInt,
	Math,
	Number,
	String,
	Boolean,
	Array,
	Object,
	Map,
	Set,
	Error,
	TypeError,
	RangeError,
};

vm.runInNewContext(`${compiledSrc}\nglobalThis.__EXPORTS__ = { _dafny, WriterCore };`, sandbox, {
	filename: "gen/WriterCore.js",
});

export const { _dafny, WriterCore } = sandbox.__EXPORTS__;
export { BigNumber };
