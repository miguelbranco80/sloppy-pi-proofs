// Read-only Node 24 ESM loader resolving ALL @earendil-works/* workspace packages directly to TS source
// under PI_ROOT/packages/ without touching the upstream checkout.
// Also supports process.env.OVERRIDE_SCHEDULER to swap in a mutated temporary copy of scheduler.ts.
import fs from "node:fs";
import path from "node:path";
import { registerHooks } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";

const DEFAULT_PI_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../pi");
export const PI_ROOT = process.env.PI_ROOT || DEFAULT_PI_ROOT;

let installed = false;

export function installFullPiLoader() {
	if (installed) return;
	installed = true;
	const pkgsDir = path.join(PI_ROOT, "packages");
	const exactMap = new Map();
	const prefixMaps = []; // [{ prefix, baseDir }]

	for (const entry of fs.readdirSync(pkgsDir)) {
		const pkgDir = path.join(pkgsDir, entry);
		const pkgJsonPath = path.join(pkgDir, "package.json");
		if (!fs.existsSync(pkgJsonPath)) continue;
		const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
		if (!pkg.name || !pkg.exports) continue;
		for (const [sub, target] of Object.entries(pkg.exports)) {
			const raw = typeof target === "string" ? target : target?.source ?? target?.import ?? target?.default;
			if (!raw) continue;
			// Map ./dist/foo.js -> ./src/foo.ts when src exists
			const toSrc = (rel) => {
				const cand = rel.replace(/^\.\/dist\//, "./src/").replace(/\.js$/, ".ts");
				const abs = path.resolve(pkgDir, cand);
				return fs.existsSync(abs) ? abs : path.resolve(pkgDir, rel);
			};
			if (sub.includes("*")) {
				const specPrefix = pkg.name + sub.slice(1).split("*")[0];
				const relPrefix = raw.replace(/^\.\/dist\//, "./src/").split("*")[0];
				prefixMaps.push({ prefix: specPrefix, baseDir: path.resolve(pkgDir, relPrefix) });
			} else {
				const spec = sub === "." ? pkg.name : pkg.name + sub.slice(1);
				exactMap.set(spec, toSrc(raw));
			}
		}
	}

	const realScheduler = path.resolve(PI_ROOT, "packages/durable/src/harness/scheduler.ts");
	const overrideScheduler = process.env.OVERRIDE_SCHEDULER ? path.resolve(process.env.OVERRIDE_SCHEDULER) : null;

	registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier === "partial-json") {
				return {
					url: "data:text/javascript,export function parse(s){return JSON.parse(s);}",
					shortCircuit: true,
				};
			}
			if (overrideScheduler && context.parentURL && specifier.endsWith("scheduler.ts")) {
				const parentDir = path.dirname(fileURLToPath(context.parentURL));
				const target = path.resolve(parentDir, specifier);
				if (target === realScheduler) {
					return { url: pathToFileURL(overrideScheduler).href, shortCircuit: true };
				}
			}
			// If a temp mutant scheduler.ts imports relative files, rewrite relative to realScheduler's dir
			if (
				overrideScheduler &&
				context.parentURL &&
				fileURLToPath(context.parentURL) === overrideScheduler &&
				specifier.startsWith(".")
			) {
				const target = path.resolve(path.dirname(realScheduler), specifier);
				return { url: pathToFileURL(target).href, shortCircuit: true };
			}
			const hit = exactMap.get(specifier);
			if (hit) return { url: pathToFileURL(hit).href, shortCircuit: true };
			for (const { prefix, baseDir } of prefixMaps) {
				if (specifier.startsWith(prefix)) {
					const rest = specifier.slice(prefix.length);
					const tsCand = path.resolve(baseDir, rest.endsWith(".js") ? rest.replace(/\.js$/, ".ts") : `${rest}.ts`);
					if (fs.existsSync(tsCand)) return { url: pathToFileURL(tsCand).href, shortCircuit: true };
				}
			}
			// Inside PI_ROOT TS sources, some packages import ./foo.js referring to ./foo.ts
			if (specifier.startsWith(".") && specifier.endsWith(".js") && context.parentURL?.startsWith("file://")) {
				const parentPath = fileURLToPath(context.parentURL);
				if (parentPath.startsWith(PI_ROOT)) {
					const tsCand = path.resolve(path.dirname(parentPath), specifier.replace(/\.js$/, ".ts"));
					if (fs.existsSync(tsCand)) return { url: pathToFileURL(tsCand).href, shortCircuit: true };
				}
			}
			return nextResolve(specifier, context);
		},
	});
}
