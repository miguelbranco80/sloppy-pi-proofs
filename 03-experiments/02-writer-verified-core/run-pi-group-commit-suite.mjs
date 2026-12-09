// Lightweight Node 24 Vitest runner for packages/durable/test/session-group-commit.test.ts
// Runs without installing npm packages; resolves workspace packages via pi-loader.mjs.
import assert from "node:assert/strict";
import path from "node:path";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { installPiLoader, PI_ROOT } from "../01-writer-group-commit/pi-loader.mjs";

const suites = [];
const activeSuite = { name: "root", tests: [], afterEach: [] };
suites.push(activeSuite);
const suiteStack = [activeSuite];
const activeSpies = [];

function deepEqual(a, b) {
	try {
		assert.deepStrictEqual(a, b);
		return true;
	} catch {
		return false;
	}
}

function makeMatchers(actual, negated = false, msg) {
	const check = (cond, detail) => {
		const ok = negated ? !cond : cond;
		if (!ok) throw new assert.AssertionError({ message: `${msg ? msg + ": " : ""}${detail}`, actual });
	};
	return {
		get not() {
			return makeMatchers(actual, !negated, msg);
		},
		toBe(exp) {
			check(Object.is(actual, exp), `expected ${String(actual)} toBe ${String(exp)}`);
		},
		toMatchObject(exp) {
			const matches = (a, e) => {
				if (e === null || typeof e !== "object") return Object.is(a, e);
				if (a === null || typeof a !== "object") return false;
				if (Array.isArray(e)) return Array.isArray(a) && a.length === e.length && e.every((v, i) => matches(a[i], v));
				return Object.entries(e).every(([k, v]) => k in a && matches(a[k], v));
			};
			check(matches(actual, exp), `expected ${JSON.stringify(actual)} toMatchObject ${JSON.stringify(exp)}`);
		},
		toEqual(exp) {
			check(deepEqual(actual, exp), `expected ${JSON.stringify(actual)} toEqual ${JSON.stringify(exp)}`);
		},
		toBeInstanceOf(ctor) {
			check(actual instanceof ctor, `expected instance of ${ctor.name}, got ${actual}`);
		},
		toHaveLength(n) {
			check(actual?.length === n, `expected length ${n}, got ${actual?.length}`);
		},
		toBeGreaterThan(n) {
			check(actual > n, `expected ${actual} > ${n}`);
		},
		toBeGreaterThanOrEqual(n) {
			check(actual >= n, `expected ${actual} >= ${n}`);
		},
		toBeLessThan(n) {
			check(actual < n, `expected ${actual} < ${n}`);
		},
		toBeLessThanOrEqual(n) {
			check(actual <= n, `expected ${actual} <= ${n}`);
		},
		toBeUndefined() {
			check(actual === undefined, `expected undefined, got ${actual}`);
		},
		toBeDefined() {
			check(actual !== undefined, `expected defined`);
		},
		toBeTruthy() {
			check(Boolean(actual), `expected truthy, got ${actual}`);
		},
		toBeFalsy() {
			check(!actual, `expected falsy, got ${actual}`);
		},
		toContain(x) {
			check(Array.isArray(actual) || typeof actual === "string" ? actual.includes(x) : false, `expected toContain ${x}`);
		},
		toMatch(re) {
			check(typeof re === "string" ? String(actual).includes(re) : re.test(String(actual)), `expected ${actual} toMatch ${re}`);
		},
		toThrow(pat) {
			let threw = false;
			let err;
			try {
				if (typeof actual === "function") actual();
				else {
					threw = true;
					err = actual;
				}
			} catch (e) {
				threw = true;
				err = e;
			}
			if (!threw) check(false, "expected function to throw");
			else if (pat !== undefined) {
				const s = err instanceof Error ? err.message : String(err);
				const m = typeof pat === "string" ? s.includes(pat) : pat instanceof RegExp ? pat.test(s) : err === pat;
				check(m, `expected error "${s}" to match ${pat}`);
			}
		},
		get resolves() {
			return new Proxy(
				{},
				{
					get(_t, prop) {
						return async (...args) => {
							const val = await actual;
							return makeMatchers(val, negated, msg)[prop](...args);
						};
					},
				},
			);
		},
		get rejects() {
			return new Proxy(
				{},
				{
					get(_t, prop) {
						return async (...args) => {
							let rejected = false;
							let err;
							try {
								await actual;
							} catch (e) {
								rejected = true;
								err = e;
							}
							if (!rejected) throw new Error(`${msg ? msg + ": " : ""}expected promise to reject`);
							if (prop === "toThrow") {
								const pat = args[0];
								if (pat !== undefined) {
									const s = err instanceof Error ? err.message : String(err);
									const m = typeof pat === "string" ? s.includes(pat) : pat instanceof RegExp ? pat.test(s) : err === pat;
									if (!m) throw new Error(`expected rejection "${s}" to match ${pat}`);
								}
								return;
							}
							return makeMatchers(err, negated, msg)[prop](...args);
						};
					},
				},
			);
		},
	};
}

globalThis.__VITEST_SHIM__ = {
	describe(name, fn) {
		const s = { name, tests: [], afterEach: [] };
		suites.push(s);
		suiteStack.push(s);
		fn();
		suiteStack.pop();
	},
	it(name, fn) {
		suiteStack.at(-1).tests.push({ name, fn });
	},
	afterEach(fn) {
		suiteStack.at(-1).afterEach.push(fn);
	},
	expect(actual, msg) {
		return makeMatchers(actual, false, msg);
	},
	vi: {
		spyOn(obj, key) {
			const orig = obj[key];
			const desc = Object.getOwnPropertyDescriptor(obj, key);
			let impl = orig;
			const once = [];
			const spy = function (...args) {
				const fn = once.length > 0 ? once.shift() : impl;
				return fn.apply(this, args);
			};
			spy.mockImplementation = (fn) => {
				impl = fn;
				return spy;
			};
			spy.mockImplementationOnce = (fn) => {
				once.push(fn);
				return spy;
			};
			spy.mockRejectedValue = (err) => {
				impl = () => Promise.reject(err);
				return spy;
			};
			spy.mockRejectedValueOnce = (err) => {
				once.push(() => Promise.reject(err));
				return spy;
			};
			spy.mockRestore = () => {
				if (desc) Object.defineProperty(obj, key, desc);
				else delete obj[key];
			};
			obj[key] = spy;
			activeSpies.push(spy);
			return spy;
		},
		restoreAllMocks() {
			while (activeSpies.length > 0) activeSpies.pop().mockRestore();
		},
	},
};

const vitestUrl = "data:text/javascript," + encodeURIComponent("export const { describe, it, afterEach, expect, vi } = globalThis.__VITEST_SHIM__;");
const piAiStubUrl = "data:text/javascript," + encodeURIComponent("export function createModels() { return {}; } export function completeSimple() {} export function streamSimple() {}");
const diffStubUrl = "data:text/javascript," + encodeURIComponent("export function diffLines() { return []; }");
const partialJsonStubUrl = "data:text/javascript," + encodeURIComponent("export function parse(s) { return JSON.parse(s); }");

installPiLoader();
registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === "vitest") return { url: vitestUrl, shortCircuit: true };
		if (specifier === "@earendil-works/pi-ai") return { url: piAiStubUrl, shortCircuit: true };
		if (specifier.startsWith("@earendil-works/pi-ai/")) {
			const sub = specifier.slice("@earendil-works/pi-ai/".length);
			const p = path.join(PI_ROOT, "packages/ai/src", sub + ".ts");
			return { url: pathToFileURL(p).href, shortCircuit: true };
		}
		if (specifier === "diff") return { url: diffStubUrl, shortCircuit: true };
		if (specifier === "partial-json") return { url: partialJsonStubUrl, shortCircuit: true };
		if (process.env.OVERRIDE_WRITER && specifier.endsWith("/writer.ts")) {
			return { url: pathToFileURL(process.env.OVERRIDE_WRITER).href, shortCircuit: true };
		}
		if (process.env.OVERRIDE_WRITER && specifier === "../errors.ts" && context.parentURL?.endsWith("/writer.ts")) {
			return { url: pathToFileURL(path.join(PI_ROOT, "packages/durable/src/errors.ts")).href, shortCircuit: true };
		}
		return nextResolve(specifier, context);
	},
});

const testPath = path.join(PI_ROOT, "packages/durable/test/session-group-commit.test.ts");
await import(pathToFileURL(testPath).href);

let passed = 0;
let failed = 0;
for (const s of suites) {
	for (const t of s.tests) {
		try {
			await t.fn();
			passed++;
		} catch (err) {
			failed++;
			console.error(`FAIL [${s.name}] ${t.name}:\n  `, err?.stack ?? err);
		} finally {
			for (const hook of s.afterEach) await hook();
			globalThis.__VITEST_SHIM__.vi.restoreAllMocks();
		}
	}
}
console.log(`\nsession-group-commit.test.ts (${PI_ROOT}): ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
